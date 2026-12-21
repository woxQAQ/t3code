export type HoverInlineNode =
  | { readonly id: string; readonly kind: "text"; readonly value: string }
  | { readonly id: string; readonly kind: "code"; readonly value: string }
  | {
      readonly id: string;
      readonly kind: "strong";
      readonly children: ReadonlyArray<HoverInlineNode>;
    }
  | {
      readonly id: string;
      readonly kind: "em";
      readonly children: ReadonlyArray<HoverInlineNode>;
    }
  | {
      readonly id: string;
      readonly kind: "del";
      readonly children: ReadonlyArray<HoverInlineNode>;
    }
  | {
      readonly id: string;
      readonly kind: "link";
      readonly href: string;
      readonly children: ReadonlyArray<HoverInlineNode>;
    };

export type HoverBlockNode =
  | {
      readonly id: string;
      readonly kind: "code";
      readonly language: string | null;
      readonly content: string;
    }
  | {
      readonly id: string;
      readonly kind: "paragraph";
      readonly children: ReadonlyArray<HoverInlineNode>;
    }
  | {
      readonly id: string;
      readonly kind: "heading";
      readonly level: number;
      readonly children: ReadonlyArray<HoverInlineNode>;
    }
  | {
      readonly id: string;
      readonly kind: "list";
      readonly ordered: boolean;
      readonly items: ReadonlyArray<{
        readonly id: string;
        readonly children: ReadonlyArray<HoverInlineNode>;
      }>;
    }
  | { readonly id: string; readonly kind: "divider" };

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  ts: "typescript",
  typescriptreact: "tsx",
  js: "javascript",
  javascriptreact: "jsx",
  py: "python",
  rs: "rust",
  golang: "go",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  sh: "bash",
  shell: "bash",
  shellscript: "bash",
  yml: "yaml",
  md: "markdown",
  plaintext: "text",
  txt: "text",
};

function normalizeHoverLanguage(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const token = raw.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (token.length === 0) return null;
  return LANGUAGE_ALIASES[token] ?? token;
}

function sanitizeHoverHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (trimmed.length === 0) return null;
  if (/^(?:https?:|mailto:)/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function unescapeMarkdown(text: string): string {
  return text.replace(/\\([\\`*_{}[\]()#+\-.!<>|])/g, "$1");
}

/** Finds matching `]` accounting for nested brackets and backtick code spans. */
function findClosingBracket(source: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "`") {
      const endTick = source.indexOf("`", i + 1);
      if (endTick > i) {
        i = endTick;
        continue;
      }
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Finds matching `)` for a markdown link destination, handling balanced parentheses inside URLs. */
function findClosingParen(source: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseHoverInlines(source: string, keyPrefix: string): ReadonlyArray<HoverInlineNode> {
  const nodes: Array<HoverInlineNode> = [];
  let textBuffer = "";
  let i = 0;

  const flushText = (pos: number) => {
    if (textBuffer.length > 0) {
      nodes.push({
        id: `${keyPrefix}:t:${pos}`,
        kind: "text",
        value: unescapeMarkdown(textBuffer),
      });
      textBuffer = "";
    }
  };

  while (i < source.length) {
    const ch = source[i]!;

    // Backslash escape
    if (ch === "\\" && i + 1 < source.length) {
      textBuffer += source.slice(i, i + 2);
      i += 2;
      continue;
    }

    // Inline code span (`...` or ``...``)
    if (ch === "`") {
      let tickCount = 1;
      while (i + tickCount < source.length && source[i + tickCount] === "`") {
        tickCount += 1;
      }
      const delimiter = "`".repeat(tickCount);
      const closeIndex = source.indexOf(delimiter, i + tickCount);
      if (closeIndex > i) {
        flushText(i);
        const rawCode = source.slice(i + tickCount, closeIndex);
        const value =
          rawCode.length >= 2 &&
          rawCode.startsWith(" ") &&
          rawCode.endsWith(" ") &&
          rawCode.trim().length > 0
            ? rawCode.slice(1, -1)
            : rawCode;
        nodes.push({ id: `${keyPrefix}:c:${i}`, kind: "code", value });
        i = closeIndex + tickCount;
        continue;
      }
    }

    // Markdown link [label](url)
    if (ch === "[") {
      const closeBracket = findClosingBracket(source, i);
      if (closeBracket > i && source[closeBracket + 1] === "(") {
        const closeParen = findClosingParen(source, closeBracket + 1);
        if (closeParen > closeBracket + 1) {
          const rawDest = source.slice(closeBracket + 2, closeParen).trim();
          const urlToken =
            rawDest.startsWith("<") && rawDest.includes(">")
              ? rawDest.slice(1, rawDest.indexOf(">"))
              : (rawDest.split(/\s+/)[0] ?? "");
          const safeHref = sanitizeHoverHref(urlToken);
          const labelSource = source.slice(i + 1, closeBracket);
          flushText(i);
          const children = parseHoverInlines(labelSource, `${keyPrefix}:l:${i}`);
          if (safeHref) {
            nodes.push({
              id: `${keyPrefix}:a:${i}`,
              kind: "link",
              href: safeHref,
              children,
            });
          } else {
            nodes.push(...children);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold **...** or __...__
    if ((ch === "*" && source[i + 1] === "*") || (ch === "_" && source[i + 1] === "_")) {
      const marker = ch + ch;
      const closeIndex = source.indexOf(marker, i + 2);
      if (closeIndex > i + 2) {
        flushText(i);
        nodes.push({
          id: `${keyPrefix}:b:${i}`,
          kind: "strong",
          children: parseHoverInlines(source.slice(i + 2, closeIndex), `${keyPrefix}:b:${i}`),
        });
        i = closeIndex + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (ch === "~" && source[i + 1] === "~") {
      const closeIndex = source.indexOf("~~", i + 2);
      if (closeIndex > i + 2) {
        flushText(i);
        nodes.push({
          id: `${keyPrefix}:d:${i}`,
          kind: "del",
          children: parseHoverInlines(source.slice(i + 2, closeIndex), `${keyPrefix}:d:${i}`),
        });
        i = closeIndex + 2;
        continue;
      }
    }

    // Italic *...* (avoid matching mid-identifier underscores)
    if (ch === "*" && source[i + 1] !== " ") {
      const closeIndex = source.indexOf("*", i + 1);
      if (closeIndex > i + 1 && source[closeIndex - 1] !== " ") {
        flushText(i);
        nodes.push({
          id: `${keyPrefix}:i:${i}`,
          kind: "em",
          children: parseHoverInlines(source.slice(i + 1, closeIndex), `${keyPrefix}:i:${i}`),
        });
        i = closeIndex + 1;
        continue;
      }
    }

    textBuffer += ch;
    i += 1;
  }

  flushText(source.length);
  return nodes;
}

const DIVIDER_RE = /^(?:---+|\*\*\*+|___+)$/;
const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const UNORDERED_LIST_RE = /^[-*+]\s+(.+)$/;
const ORDERED_LIST_RE = /^\d+[.)]\s+(.+)$/;

export function parseHoverMarkdown(markdown: string): ReadonlyArray<HoverBlockNode> {
  const blocks: Array<HoverBlockNode> = [];
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      index += 1;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1]![0]!;
      const fenceLen = fenceMatch[1]!.length;
      const language = normalizeHoverLanguage(fenceMatch[2]);
      const startLine = index;
      index += 1;
      const codeLines: Array<string> = [];
      while (index < lines.length) {
        const candidate = lines[index]!.trim();
        if (
          candidate.startsWith(fenceChar.repeat(fenceLen)) &&
          candidate.slice(fenceLen).trim().length === 0
        ) {
          index += 1;
          break;
        }
        codeLines.push(lines[index]!);
        index += 1;
      }
      const content = codeLines.join("\n").replace(/^\n+|\n+$/g, "");
      if (content.length > 0) {
        blocks.push({
          id: `code:${startLine}:${index}`,
          kind: "code",
          language,
          content,
        });
      }
      continue;
    }

    // Horizontal divider
    if (DIVIDER_RE.test(trimmed)) {
      if (blocks.length > 0 && blocks[blocks.length - 1]?.kind !== "divider") {
        blocks.push({ id: `divider:${index}`, kind: "divider" });
      }
      index += 1;
      continue;
    }

    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        id: `heading:${index}`,
        kind: "heading",
        level: headingMatch[1]!.length,
        children: parseHoverInlines(headingMatch[2]!.trim(), `h:${index}`),
      });
      index += 1;
      continue;
    }

    // List (unordered or ordered)
    const unorderedMatch = UNORDERED_LIST_RE.exec(trimmed);
    const orderedMatch = !unorderedMatch ? ORDERED_LIST_RE.exec(trimmed) : null;
    if (unorderedMatch || orderedMatch) {
      const ordered = orderedMatch !== null;
      const startLine = index;
      const items: Array<{
        readonly id: string;
        readonly children: ReadonlyArray<HoverInlineNode>;
      }> = [];
      while (index < lines.length) {
        const candidate = lines[index]!.trim();
        const match = ordered ? ORDERED_LIST_RE.exec(candidate) : UNORDERED_LIST_RE.exec(candidate);
        if (!match) break;
        items.push({
          id: `li:${index}`,
          children: parseHoverInlines(match[1]!.trim(), `li:${index}`),
        });
        index += 1;
      }
      blocks.push({
        id: `list:${startLine}:${index}`,
        kind: "list",
        ordered,
        items,
      });
      continue;
    }

    // Paragraph: collect consecutive prose lines until blank line or next block construct
    const startLine = index;
    const paragraphLines: Array<string> = [];
    while (index < lines.length) {
      const current = lines[index]!;
      const currentTrimmed = current.trim();
      if (
        currentTrimmed.length === 0 ||
        /^(`{3,}|~{3,})/.test(currentTrimmed) ||
        DIVIDER_RE.test(currentTrimmed) ||
        HEADING_RE.test(currentTrimmed) ||
        UNORDERED_LIST_RE.test(currentTrimmed) ||
        ORDERED_LIST_RE.test(currentTrimmed)
      ) {
        break;
      }
      paragraphLines.push(currentTrimmed);
      index += 1;
    }
    const paragraphText = paragraphLines.join(" ");
    if (paragraphText.length > 0) {
      blocks.push({
        id: `p:${startLine}:${index}`,
        kind: "paragraph",
        children: parseHoverInlines(paragraphText, `p:${startLine}`),
      });
    }
  }

  // Drop trailing divider if any.
  while (blocks.length > 0 && blocks[blocks.length - 1]?.kind === "divider") {
    blocks.pop();
  }

  return blocks;
}
