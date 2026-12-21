import * as NodeURL from "node:url";

import {
  EMPTY_LSP_CAPABILITIES,
  LSP_DOCUMENT_SYMBOLS_MAX,
  LSP_HOVER_MAX_BYTES,
  LSP_PREVIEW_LINE_MAX_LENGTH,
  LSP_WORKSPACE_SYMBOLS_MAX,
  type LspCapabilities,
  type LspDocumentSymbol,
  type LspPosition,
  type LspRange,
  type LspSymbolKind,
} from "@t3tools/contracts";

const MAX_LSP_MESSAGE_BYTES = 16 * 1024 * 1024;
const HEADER_SEPARATOR = new Uint8Array([13, 10, 13, 10]); // \r\n\r\n
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function encodeLspMessage(payload: unknown): Uint8Array {
  const body = textEncoder.encode(JSON.stringify(payload));
  const header = textEncoder.encode(`Content-Length: ${body.byteLength}\r\n\r\n`);
  const frame = new Uint8Array(header.byteLength + body.byteLength);
  frame.set(header, 0);
  frame.set(body, header.byteLength);
  return frame;
}

function findHeaderSeparator(buffer: Uint8Array): number {
  const limit = buffer.byteLength - HEADER_SEPARATOR.byteLength;
  for (let i = 0; i <= limit; i += 1) {
    if (
      buffer[i] === HEADER_SEPARATOR[0] &&
      buffer[i + 1] === HEADER_SEPARATOR[1] &&
      buffer[i + 2] === HEADER_SEPARATOR[2] &&
      buffer[i + 3] === HEADER_SEPARATOR[3]
    ) {
      return i;
    }
  }
  return -1;
}

function parseContentLength(headerText: string): number | null {
  for (const line of headerText.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (key !== "content-length") continue;
    const parsed = Number.parseInt(line.slice(colon + 1).trim(), 10);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= MAX_LSP_MESSAGE_BYTES) {
      return parsed;
    }
    return null;
  }
  return null;
}

export class LspMessageFramer {
  #buffer: Uint8Array = new Uint8Array(0);
  #expectedLength: number | null = null;

  push(chunk: Uint8Array): ReadonlyArray<unknown> {
    if (chunk.byteLength > 0) {
      const merged = new Uint8Array(this.#buffer.byteLength + chunk.byteLength);
      merged.set(this.#buffer, 0);
      merged.set(chunk, this.#buffer.byteLength);
      this.#buffer = merged;
    }

    const messages: Array<unknown> = [];
    while (true) {
      if (this.#expectedLength === null) {
        const separatorIndex = findHeaderSeparator(this.#buffer);
        if (separatorIndex < 0) {
          if (this.#buffer.byteLength > 64 * 1024) {
            this.#buffer = new Uint8Array(0);
          }
          break;
        }
        const headerBytes = this.#buffer.subarray(0, separatorIndex);
        const headerText = textDecoder.decode(headerBytes);
        const contentLength = parseContentLength(headerText);
        this.#buffer = this.#buffer.subarray(separatorIndex + HEADER_SEPARATOR.byteLength);
        if (contentLength === null) {
          continue;
        }
        this.#expectedLength = contentLength;
      }

      if (this.#buffer.byteLength < this.#expectedLength) {
        break;
      }

      const bodyBytes = this.#buffer.subarray(0, this.#expectedLength);
      this.#buffer = this.#buffer.subarray(this.#expectedLength);
      this.#expectedLength = null;

      try {
        messages.push(JSON.parse(textDecoder.decode(bodyBytes)));
      } catch {
        // Ignore malformed JSON frames from misbehaving language servers.
      }
    }

    return messages;
  }
}

export function filePathToUri(filePath: string): string {
  return NodeURL.pathToFileURL(filePath).href;
}

export function uriToFilePath(uri: string): string | null {
  if (!uri.startsWith("file:")) return null;
  try {
    return NodeURL.fileURLToPath(uri);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePosition(raw: unknown): LspPosition | null {
  if (!isRecord(raw)) return null;
  const line = raw["line"];
  const character = raw["character"];
  if (
    typeof line !== "number" ||
    typeof character !== "number" ||
    !Number.isInteger(line) ||
    !Number.isInteger(character) ||
    line < 0 ||
    character < 0
  ) {
    return null;
  }
  return { line, character };
}

function parseRange(raw: unknown): LspRange | null {
  if (!isRecord(raw)) return null;
  const start = parsePosition(raw["start"]);
  const end = parsePosition(raw["end"]);
  if (!start || !end) return null;
  return { start, end };
}

function isTruthyCapability(value: unknown): boolean {
  return value === true || isRecord(value);
}

export function parseServerCapabilities(raw: unknown): LspCapabilities {
  if (!isRecord(raw)) return EMPTY_LSP_CAPABILITIES;
  return {
    hover: isTruthyCapability(raw["hoverProvider"]),
    definition: isTruthyCapability(raw["definitionProvider"]),
    typeDefinition: isTruthyCapability(raw["typeDefinitionProvider"]),
    implementation: isTruthyCapability(raw["implementationProvider"]),
    references: isTruthyCapability(raw["referencesProvider"]),
    documentSymbol: isTruthyCapability(raw["documentSymbolProvider"]),
    workspaceSymbol: isTruthyCapability(raw["workspaceSymbolProvider"]),
  };
}

function formatMarkedString(raw: unknown): string | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (!isRecord(raw)) return null;
  const value = raw["value"];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const language = raw["language"];
  if (typeof language === "string" && language.trim().length > 0) {
    return `\`\`\`${language.trim()}\n${trimmed}\n\`\`\``;
  }
  return trimmed;
}

function truncateUtf8(input: string, maxBytes: number): { value: string; truncated: boolean } {
  const bytes = textEncoder.encode(input);
  if (bytes.byteLength <= maxBytes) {
    return { value: input, truncated: false };
  }
  let end = Math.min(input.length, maxBytes);
  while (end > 0 && textEncoder.encode(input.slice(0, end)).byteLength > maxBytes) {
    end = Math.floor(end * 0.9);
  }
  return { value: input.slice(0, end).trimEnd(), truncated: true };
}

export function normalizeHoverResult(raw: unknown): {
  readonly markdown: string | null;
  readonly range?: LspRange;
  readonly truncated?: boolean;
} {
  if (!isRecord(raw)) return { markdown: null };
  const contents = raw["contents"];
  const range = parseRange(raw["range"]) ?? undefined;

  let markdown: string | null = null;
  if (Array.isArray(contents)) {
    const parts = contents.map(formatMarkedString).filter((part): part is string => part !== null);
    markdown = parts.length > 0 ? parts.join("\n\n---\n\n") : null;
  } else {
    markdown = formatMarkedString(contents);
  }

  if (markdown === null) {
    return range ? { markdown: null, range } : { markdown: null };
  }

  const bounded = truncateUtf8(markdown, LSP_HOVER_MAX_BYTES);
  return {
    markdown: bounded.value,
    ...(range ? { range } : {}),
    ...(bounded.truncated ? { truncated: true } : {}),
  };
}

export interface RawLspLocation {
  readonly uri: string;
  readonly range: LspRange;
}

export function normalizeRawLocations(raw: unknown): ReadonlyArray<RawLspLocation> {
  if (raw === null || raw === undefined) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  const results: Array<RawLspLocation> = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    // LocationLink uses targetUri + targetSelectionRange/targetRange
    const targetUri = item["targetUri"];
    if (typeof targetUri === "string") {
      const range = parseRange(item["targetSelectionRange"]) ?? parseRange(item["targetRange"]);
      if (range) {
        results.push({ uri: targetUri, range });
      }
      continue;
    }
    const uri = item["uri"];
    const range = parseRange(item["range"]);
    if (typeof uri === "string" && range) {
      results.push({ uri, range });
    }
  }
  return results;
}

const LSP_SYMBOL_KIND_MAP: Readonly<Record<number, LspSymbolKind>> = {
  1: "file",
  2: "module",
  3: "namespace",
  4: "package",
  5: "class",
  6: "method",
  7: "property",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  15: "string",
  16: "number",
  17: "boolean",
  18: "array",
  19: "object",
  20: "key",
  21: "null",
  22: "enumMember",
  23: "struct",
  24: "event",
  25: "operator",
  26: "typeParameter",
};

function mapLspSymbolKind(kind: unknown): LspSymbolKind {
  if (typeof kind === "number") {
    return LSP_SYMBOL_KIND_MAP[kind] ?? "unknown";
  }
  return "unknown";
}

export function normalizeDocumentSymbols(raw: unknown): {
  readonly symbols: ReadonlyArray<LspDocumentSymbol>;
  readonly truncated: boolean;
} {
  if (!Array.isArray(raw)) return { symbols: [], truncated: false };
  const symbols: Array<LspDocumentSymbol> = [];
  let truncated = false;

  const visit = (items: ReadonlyArray<unknown>, depth: number): void => {
    for (const item of items) {
      if (symbols.length >= LSP_DOCUMENT_SYMBOLS_MAX) {
        truncated = true;
        return;
      }
      if (!isRecord(item)) continue;
      const rawName = item["name"];
      if (typeof rawName !== "string") continue;
      const name = rawName.trim();
      if (name.length === 0) continue;

      const location = isRecord(item["location"]) ? item["location"] : null;
      const range = parseRange(item["range"]) ?? parseRange(location?.["range"]);
      if (!range) continue;
      const selectionRange = parseRange(item["selectionRange"]) ?? range;
      const rawDetail =
        typeof item["detail"] === "string"
          ? item["detail"].trim()
          : typeof item["containerName"] === "string"
            ? item["containerName"].trim()
            : "";

      symbols.push({
        name,
        ...(rawDetail.length > 0 ? { detail: rawDetail.slice(0, 200) } : {}),
        kind: mapLspSymbolKind(item["kind"]),
        range,
        selectionRange,
        depth,
      });

      const children = item["children"];
      if (Array.isArray(children) && children.length > 0) {
        visit(children, depth + 1);
      }
    }
  };

  visit(raw, 0);
  return { symbols, truncated };
}

export interface RawWorkspaceSymbol {
  readonly name: string;
  readonly containerName?: string;
  readonly kind: LspSymbolKind;
  readonly uri: string;
  readonly range: LspRange;
}

const ZERO_RANGE: LspRange = {
  start: { line: 0, character: 0 },
  end: { line: 0, character: 0 },
};

export function normalizeRawWorkspaceSymbols(
  raw: unknown,
  limit: number = LSP_WORKSPACE_SYMBOLS_MAX,
): {
  readonly symbols: ReadonlyArray<RawWorkspaceSymbol>;
  readonly truncated: boolean;
} {
  if (!Array.isArray(raw)) return { symbols: [], truncated: false };
  const cap = Math.max(1, Math.min(limit, LSP_WORKSPACE_SYMBOLS_MAX));
  const symbols: Array<RawWorkspaceSymbol> = [];
  let truncated = false;

  for (const item of raw) {
    if (symbols.length >= cap) {
      truncated = true;
      break;
    }
    if (!isRecord(item)) continue;
    const rawName = item["name"];
    if (typeof rawName !== "string") continue;
    const name = rawName.trim();
    if (name.length === 0) continue;

    const location = isRecord(item["location"]) ? item["location"] : null;
    const uri = location?.["uri"];
    if (typeof uri !== "string") continue;
    const range = parseRange(location?.["range"]) ?? ZERO_RANGE;
    const rawContainer = item["containerName"];
    const containerName =
      typeof rawContainer === "string" && rawContainer.trim().length > 0
        ? rawContainer.trim().slice(0, 200)
        : undefined;

    symbols.push({
      name,
      ...(containerName !== undefined ? { containerName } : {}),
      kind: mapLspSymbolKind(item["kind"]),
      uri,
      range,
    });
  }

  return { symbols, truncated };
}

export function extractPreviewLine(text: string, zeroBasedLine: number): string | undefined {
  if (zeroBasedLine < 0) return undefined;
  let currentLine = 0;
  let lineStart = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i === text.length || text.charCodeAt(i) === 10) {
      if (currentLine === zeroBasedLine) {
        const lineEnd = i > lineStart && text.charCodeAt(i - 1) === 13 ? i - 1 : i;
        const line = text.slice(lineStart, lineEnd).trim();
        if (line.length === 0) return undefined;
        return line.length <= LSP_PREVIEW_LINE_MAX_LENGTH
          ? line
          : `${line.slice(0, LSP_PREVIEW_LINE_MAX_LENGTH - 1)}…`;
      }
      currentLine += 1;
      lineStart = i + 1;
    }
  }
  return undefined;
}

const EXTENSION_LANGUAGE_IDS: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescriptreact",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascriptreact",
  ".py": "python",
  ".pyi": "python",
  ".go": "go",
  ".rs": "rust",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hh": "cpp",
  ".hpp": "cpp",
  ".hxx": "cpp",
  ".swift": "swift",
  ".rb": "ruby",
  ".lua": "lua",
  ".zig": "zig",
  ".java": "java",
  ".kt": "kotlin",
  ".cs": "csharp",
  ".php": "php",
  ".sh": "shellscript",
  ".bash": "shellscript",
  ".zsh": "shellscript",
  ".json": "json",
  ".jsonc": "jsonc",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "toml",
  ".css": "css",
  ".scss": "scss",
  ".html": "html",
  ".md": "markdown",
};

export function extensionOfPath(filePath: string): string {
  const slash = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  const base = slash >= 0 ? filePath.slice(slash + 1) : filePath;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

export function languageIdForPath(filePath: string): string {
  return EXTENSION_LANGUAGE_IDS[extensionOfPath(filePath)] ?? "plaintext";
}
