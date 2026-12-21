import {
  WS_METHODS,
  type LspDocumentSymbol,
  type LspLocation,
  type LspPosition,
  type LspSymbolKind,
} from "@t3tools/contracts";
import { scoreQueryMatch } from "@t3tools/shared/searchRanking";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

const LSP_STATUS_IDLE_TTL_MS = 30_000;
const LSP_STATUS_STALE_MS = 15_000;
const LSP_SYMBOLS_IDLE_TTL_MS = 30_000;
const LSP_SYMBOLS_STALE_MS = 10_000;
const LSP_LIST_ACTIVE_IDLE_TTL_MS = 5_000;

export function createLspEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    status: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lsp:status",
      tag: WS_METHODS.lspStatus,
      idleTtlMs: LSP_STATUS_IDLE_TTL_MS,
      staleTimeMs: LSP_STATUS_STALE_MS,
    }),
    documentSymbols: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lsp:document-symbols",
      tag: WS_METHODS.lspDocumentSymbols,
      idleTtlMs: LSP_SYMBOLS_IDLE_TTL_MS,
      staleTimeMs: LSP_SYMBOLS_STALE_MS,
    }),
    listActive: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:lsp:list-active",
      tag: WS_METHODS.lspListActive,
      idleTtlMs: LSP_LIST_ACTIVE_IDLE_TTL_MS,
      staleTimeMs: 0,
    }),
    hover: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lsp:hover",
      tag: WS_METHODS.lspHover,
    }),
    navigate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lsp:navigate",
      tag: WS_METHODS.lspNavigate,
    }),
    workspaceSymbols: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lsp:workspace-symbols",
      tag: WS_METHODS.lspWorkspaceSymbols,
    }),
    restart: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:lsp:restart",
      tag: WS_METHODS.lspRestart,
    }),
  };
}

export function lspPositionToOneBasedLine(position: LspPosition): number {
  return position.line + 1;
}

export function formatLspLocationLabel(location: Pick<LspLocation, "path" | "range">): string {
  return `${location.path}:${location.range.start.line + 1}`;
}

export function filterLspDocumentSymbols(
  symbols: ReadonlyArray<LspDocumentSymbol>,
  query: string,
): ReadonlyArray<LspDocumentSymbol> {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return symbols;
  return symbols
    .map((symbol) => {
      const score = scoreQueryMatch({
        value: symbol.name.toLowerCase(),
        query: trimmed,
        exactBase: 0,
        prefixBase: 1000,
        boundaryBase: 2000,
        includesBase: 3000,
        fuzzyBase: 4000,
        boundaryMarkers: [" ", "_", "-", ".", ":"],
      });
      return { symbol, score };
    })
    .filter(
      (match): match is { readonly symbol: LspDocumentSymbol; readonly score: number } =>
        match.score !== null,
    )
    .sort((left, right) => left.score - right.score)
    .map((match) => match.symbol);
}

const IDENTIFIER_CHAR = /[\p{L}\p{N}_$]/u;

function isLspIdentifierChar(ch: string): boolean {
  return ch.length > 0 && IDENTIFIER_CHAR.test(ch);
}

/** Returns the identifier word bounds around `character` in `lineText`, or null when on punctuation/whitespace. */
export function identifierBoundsAtCharacter(
  lineText: string,
  character: number,
): { readonly start: number; readonly end: number; readonly word: string } | null {
  if (lineText.length === 0 || character < 0) return null;
  let index = Math.min(character, lineText.length - 1);
  if (!isLspIdentifierChar(lineText[index] ?? "")) {
    if (index > 0 && isLspIdentifierChar(lineText[index - 1] ?? "")) {
      index -= 1;
    } else {
      return null;
    }
  }
  let start = index;
  while (start > 0 && isLspIdentifierChar(lineText[start - 1] ?? "")) {
    start -= 1;
  }
  let end = index + 1;
  while (end < lineText.length && isLspIdentifierChar(lineText[end] ?? "")) {
    end += 1;
  }
  return {
    start,
    end,
    word: lineText.slice(start, end),
  };
}

const SYMBOL_KIND_BADGES: Readonly<Record<LspSymbolKind, string>> = {
  file: "F",
  module: "M",
  namespace: "N",
  package: "P",
  class: "C",
  method: "m",
  property: "p",
  field: "f",
  constructor: "c",
  enum: "E",
  interface: "I",
  function: "fn",
  variable: "v",
  constant: "K",
  string: "s",
  number: "#",
  boolean: "b",
  array: "[]",
  object: "{}",
  key: "k",
  null: "∅",
  enumMember: "e",
  struct: "S",
  event: "ev",
  operator: "op",
  typeParameter: "T",
  unknown: "•",
};

export function lspSymbolKindBadge(kind: LspSymbolKind): string {
  return SYMBOL_KIND_BADGES[kind] ?? "•";
}
