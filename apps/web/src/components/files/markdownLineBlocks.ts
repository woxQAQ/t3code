import { stripMarkdownLineSyntax } from "./markdownSelectionRange";

export type MarkdownBlockKind = "heading" | "paragraph" | "list-item" | "code" | "table-row" | "hr";

export interface MarkdownSourceBlock {
  readonly kind: MarkdownBlockKind;
  /** 1-based inclusive file line number where this block starts. */
  readonly startLine: number;
  /** 1-based inclusive file line number where this block ends. */
  readonly endLine: number;
  /** Normalized text used to align source blocks with rendered DOM blocks. */
  readonly normalizedText: string;
}

export interface MarkdownDomBlock {
  readonly element: HTMLElement;
  readonly kind: MarkdownBlockKind | "blockquote" | "details";
  readonly normalizedText: string;
  /** Exact 1-based line range from parser `data-speech-start`/`data-speech-end`, when available. */
  readonly speechRange?: { readonly startLine: number; readonly endLine: number } | undefined;
  /** True for a `<p>` inside an `<li>`, which can match a `list-item` source block. */
  readonly insideListItem?: boolean | undefined;
  /** DOM nesting depth relative to the markdown root. */
  readonly depth: number;
}

export interface MappedMarkdownDomBlock {
  readonly element: HTMLElement;
  readonly kind: MarkdownBlockKind | "blockquote" | "details";
  readonly startLine: number;
  readonly endLine: number;
  /**
   * Narrower line range of the element's own text when it wraps nested child blocks
   * (for example an outer `<li>` whose `data-speech-end` includes a nested `<ul>`).
   */
  readonly ownEndLine: number;
  readonly depth: number;
}

const FRONTMATTER_OPEN = /^\uFEFF?---[ \t]*$/;
const FRONTMATTER_CLOSE = /^(?:---|\.\.\.)[ \t]*$/;
const FRONTMATTER_MAX_LINES = 1000;
const FENCE_OPEN = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/;
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const HORIZONTAL_RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const LIST_ITEM_MARKER = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+(.*)|[ \t]*)$/;
const TABLE_DELIMITER =
  /^[ \t]*\|?(?:[ \t]*:?-{1,}:?[ \t]*\|)+[ \t]*:?-{1,}:?[ \t]*\|?[ \t]*$|^[ \t]*\|[ \t]*:?-{1,}:?[ \t]*\|[ \t]*$/;
const LINK_REF_DEF = /^ {0,3}\[(?!\^)[^\]]+\]:[ \t]*\S/;
const FOOTNOTE_DEF = /^ {0,3}\[\^[^\]]+\]:/;
const GITHUB_ALERT_ONLY = /^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i;
const DISPLAY_MATH_FENCE = /^ {0,3}\$\$[ \t]*$/;
const HTML_CONTAINER_TAG_ONLY =
  /^[ \t]*<\/?(?:details|div|section|article|aside|header|footer|main|nav)\b[^>]*>[ \t]*$/i;

function normalizeWhitespaceLower(value: string): string {
  return value.replace(/\s+/gu, " ").trim().toLowerCase();
}

function stripBlockquotePrefixes(line: string): {
  readonly depth: number;
  readonly content: string;
} {
  let rest = line;
  let depth = 0;
  for (;;) {
    const match = /^ {0,3}> ?/.exec(rest);
    if (!match) break;
    depth += 1;
    rest = rest.slice(match[0].length);
  }
  return { depth, content: rest };
}

function fenceCloser(line: string): ((next: string) => boolean) | null {
  const fence = FENCE_OPEN.exec(line)?.[1];
  if (!fence) return null;
  return (next) => {
    const closer = FENCE_OPEN.exec(next)?.[1];
    return (
      closer !== undefined &&
      closer[0] === fence[0] &&
      closer.length >= fence.length &&
      !next.trim().slice(closer.length)
    );
  };
}

function skipLeadingFrontmatter(lines: readonly string[]): number {
  if (!lines[0] || !FRONTMATTER_OPEN.test(lines[0])) return 0;
  const maxIndex = Math.min(lines.length - 1, FRONTMATTER_MAX_LINES);
  for (let index = 1; index <= maxIndex; index += 1) {
    if (FRONTMATTER_CLOSE.test(lines[index] ?? "")) {
      return index + 1;
    }
  }
  return 0;
}

function isBlockStarter(content: string, nextContent: string | undefined): boolean {
  if (content.trim().length === 0) return true;
  if (FENCE_OPEN.test(content)) return true;
  if (ATX_HEADING.test(content)) return true;
  if (HORIZONTAL_RULE.test(content)) return true;
  if (LIST_ITEM_MARKER.test(content)) return true;
  if (DISPLAY_MATH_FENCE.test(content)) return true;
  if (LINK_REF_DEF.test(content) || FOOTNOTE_DEF.test(content)) return true;
  if (HTML_CONTAINER_TAG_ONLY.test(content)) return true;
  if (content.includes("|") && nextContent !== undefined && TABLE_DELIMITER.test(nextContent)) {
    return true;
  }
  return false;
}

/**
 * Extracts ordered Markdown source blocks with 1-based line ranges from a chunk's source text.
 */
export function extractMarkdownSourceBlocks(
  chunkText: string,
  startLine: number,
  options?: { readonly skipFrontmatter?: boolean },
): MarkdownSourceBlock[] {
  const rawLines = chunkText
    .split("\n")
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const blocks: MarkdownSourceBlock[] = [];
  const firstIndex = options?.skipFrontmatter ? skipLeadingFrontmatter(rawLines) : 0;

  let paragraph: {
    startLine: number;
    endLine: number;
    quoteDepth: number;
    lines: string[];
  } | null = null;

  const flushParagraph = () => {
    if (!paragraph) return;
    const normalizedText = normalizeWhitespaceLower(
      paragraph.lines.map(stripMarkdownLineSyntax).filter(Boolean).join(" "),
    );
    blocks.push({
      kind: "paragraph",
      startLine: paragraph.startLine,
      endLine: paragraph.endLine,
      normalizedText,
    });
    paragraph = null;
  };

  let index = firstIndex;
  while (index < rawLines.length) {
    const lineNo = startLine + index;
    const { depth: quoteDepth, content } = stripBlockquotePrefixes(rawLines[index] ?? "");
    const trimmed = content.trim();

    if (trimmed.length === 0) {
      flushParagraph();
      index += 1;
      continue;
    }

    // HTML comments are not rendered in the DOM.
    if (trimmed.startsWith("<!--")) {
      flushParagraph();
      while (index < rawLines.length && !(rawLines[index] ?? "").includes("-->")) {
        index += 1;
      }
      index += 1;
      continue;
    }

    // GitHub alert markers like `> [!NOTE]` are stripped into an alert title chrome.
    if (quoteDepth > 0 && GITHUB_ALERT_ONLY.test(trimmed)) {
      flushParagraph();
      index += 1;
      continue;
    }

    // Footnote definitions are omitted from body chunks and rendered in the trailing section.
    if (quoteDepth === 0 && FOOTNOTE_DEF.test(content)) {
      flushParagraph();
      index += 1;
      while (index < rawLines.length) {
        const nextLine = rawLines[index] ?? "";
        if (nextLine.trim() === "" || /^(?: {2,}|\t)/.test(nextLine)) {
          index += 1;
          continue;
        }
        break;
      }
      continue;
    }

    // Link reference definitions are invisible in rendered output.
    if (quoteDepth === 0 && LINK_REF_DEF.test(content)) {
      flushParagraph();
      index += 1;
      continue;
    }

    // Bare HTML wrapper tags like `<details>` / `</details>` do not emit prose blocks.
    if (HTML_CONTAINER_TAG_ONLY.test(content)) {
      flushParagraph();
      index += 1;
      continue;
    }

    // Setext heading underline turns an open paragraph into a heading.
    if (paragraph && paragraph.quoteDepth === quoteDepth && SETEXT_UNDERLINE.test(content)) {
      const normalizedText = normalizeWhitespaceLower(
        paragraph.lines.map(stripMarkdownLineSyntax).filter(Boolean).join(" "),
      );
      blocks.push({
        kind: "heading",
        startLine: paragraph.startLine,
        endLine: lineNo,
        normalizedText,
      });
      paragraph = null;
      index += 1;
      continue;
    }

    // Fenced code blocks.
    const closesFence = fenceCloser(content);
    if (closesFence) {
      flushParagraph();
      const openLine = lineNo;
      const codeLines: string[] = [];
      index += 1;
      while (index < rawLines.length) {
        const inner = stripBlockquotePrefixes(rawLines[index] ?? "").content;
        if (closesFence(inner)) {
          index += 1;
          break;
        }
        codeLines.push(inner);
        index += 1;
      }
      const closeLine = startLine + Math.min(index - 1, rawLines.length - 1);
      blocks.push({
        kind: "code",
        startLine: openLine,
        endLine: Math.max(openLine, closeLine),
        normalizedText: normalizeWhitespaceLower(codeLines.join(" ")),
      });
      continue;
    }

    // Multi-line display math blocks (`$$ ... $$`).
    if (DISPLAY_MATH_FENCE.test(content)) {
      flushParagraph();
      const openLine = lineNo;
      index += 1;
      while (index < rawLines.length) {
        const inner = stripBlockquotePrefixes(rawLines[index] ?? "").content;
        if (DISPLAY_MATH_FENCE.test(inner)) {
          index += 1;
          break;
        }
        index += 1;
      }
      const closeLine = startLine + Math.min(index - 1, rawLines.length - 1);
      blocks.push({
        kind: "paragraph",
        startLine: openLine,
        endLine: Math.max(openLine, closeLine),
        normalizedText: "",
      });
      continue;
    }

    // ATX headings.
    const atx = ATX_HEADING.exec(content);
    if (atx) {
      flushParagraph();
      blocks.push({
        kind: "heading",
        startLine: lineNo,
        endLine: lineNo,
        normalizedText: stripMarkdownLineSyntax(atx[2] ?? ""),
      });
      index += 1;
      continue;
    }

    // Horizontal rules.
    if (HORIZONTAL_RULE.test(content)) {
      flushParagraph();
      blocks.push({
        kind: "hr",
        startLine: lineNo,
        endLine: lineNo,
        normalizedText: "",
      });
      index += 1;
      continue;
    }

    // GFM tables: header row + delimiter row + body rows.
    const nextContent =
      index + 1 < rawLines.length
        ? stripBlockquotePrefixes(rawLines[index + 1] ?? "").content
        : undefined;
    if (content.includes("|") && nextContent !== undefined && TABLE_DELIMITER.test(nextContent)) {
      flushParagraph();
      blocks.push({
        kind: "table-row",
        startLine: lineNo,
        endLine: lineNo + 1,
        normalizedText: stripMarkdownLineSyntax(content),
      });
      index += 2;
      while (index < rawLines.length) {
        const rowStripped = stripBlockquotePrefixes(rawLines[index] ?? "");
        const rowContent = rowStripped.content;
        const rowNext =
          index + 1 < rawLines.length
            ? stripBlockquotePrefixes(rawLines[index + 1] ?? "").content
            : undefined;
        if (
          rowStripped.depth !== quoteDepth ||
          rowContent.trim().length === 0 ||
          !rowContent.includes("|") ||
          FENCE_OPEN.test(rowContent) ||
          ATX_HEADING.test(rowContent) ||
          HORIZONTAL_RULE.test(rowContent) ||
          LIST_ITEM_MARKER.test(rowContent) ||
          (rowNext !== undefined && TABLE_DELIMITER.test(rowNext))
        ) {
          break;
        }
        blocks.push({
          kind: "table-row",
          startLine: startLine + index,
          endLine: startLine + index,
          normalizedText: stripMarkdownLineSyntax(rowContent),
        });
        index += 1;
      }
      continue;
    }

    // List items (bullet, ordered, task list), absorbing immediate wrapped continuation lines.
    if (LIST_ITEM_MARKER.test(content)) {
      flushParagraph();
      const itemStartLine = lineNo;
      const itemLines = [content];
      index += 1;
      while (index < rawLines.length) {
        const cont = stripBlockquotePrefixes(rawLines[index] ?? "");
        const contNext =
          index + 1 < rawLines.length
            ? stripBlockquotePrefixes(rawLines[index + 1] ?? "").content
            : undefined;
        if (cont.depth !== quoteDepth || isBlockStarter(cont.content, contNext)) {
          break;
        }
        itemLines.push(cont.content);
        index += 1;
      }
      const itemEndLine = startLine + index - 1;
      blocks.push({
        kind: "list-item",
        startLine: itemStartLine,
        endLine: itemEndLine,
        normalizedText: normalizeWhitespaceLower(
          itemLines.map(stripMarkdownLineSyntax).filter(Boolean).join(" "),
        ),
      });
      continue;
    }

    // Regular paragraph line.
    if (paragraph && paragraph.quoteDepth !== quoteDepth) {
      flushParagraph();
    }
    if (!paragraph) {
      paragraph = {
        startLine: lineNo,
        endLine: lineNo,
        quoteDepth,
        lines: [content],
      };
    } else {
      paragraph.endLine = lineNo;
      paragraph.lines.push(content);
    }
    index += 1;
  }

  flushParagraph();
  return blocks;
}

/** Builds 0-based UTF-16 start offsets for each line of `text`. */
function buildLineStartOffsets(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) {
      starts.push(index + 1);
    }
  }
  return starts;
}

function lineNumberAtOffset(
  lineStarts: readonly number[],
  offset: number,
  startLine: number,
): number {
  const clamped = Math.max(0, offset);
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if ((lineStarts[mid] ?? 0) <= clamped) low = mid;
    else high = mid - 1;
  }
  return startLine + low;
}

function readSpeechLineRange(
  element: HTMLElement,
  lineStarts: readonly number[],
  chunkLength: number,
  chunkStartLine: number,
  offsetShift: number,
): { readonly startLine: number; readonly endLine: number } | undefined {
  const rawStart = element.dataset.speechStart;
  const rawEnd = element.dataset.speechEnd;
  if (rawStart === undefined || rawEnd === undefined) return undefined;
  const startOffset = Number(rawStart) - offsetShift;
  const endOffset = Number(rawEnd) - offsetShift;
  if (!Number.isFinite(startOffset) || !Number.isFinite(endOffset) || endOffset < 0) {
    return undefined;
  }
  const clampedStart = Math.max(0, Math.min(chunkLength, startOffset));
  // `endOffset` is exclusive; step back by 1 char (skipping trailing newline) to land on the block's last line.
  const inclusiveEnd = Math.max(clampedStart, Math.min(chunkLength, endOffset) - 1);
  return {
    startLine: lineNumberAtOffset(lineStarts, clampedStart, chunkStartLine),
    endLine: lineNumberAtOffset(lineStarts, inclusiveEnd, chunkStartLine),
  };
}

const NESTED_BLOCK_SELECTOR =
  "ul, ol, pre, .chat-markdown-codeblock, .chat-markdown-table-container, blockquote, [data-markdown-details], [data-markdown-comment-slot], [data-diff-comment-annotation], [data-thread-find-ignore]";

function ownNormalizedText(element: HTMLElement, kind: MarkdownDomBlock["kind"]): string {
  if (kind === "hr") return "";
  if (kind === "code") {
    const codeEl = element.querySelector("pre code") ?? element.querySelector("pre") ?? element;
    return normalizeWhitespaceLower(codeEl.textContent ?? "");
  }
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? "");
      return;
    }
    if (!(node instanceof Element)) return;
    if (
      node.hasAttribute("data-markdown-comment-slot") ||
      node.hasAttribute("data-markdown-comment-row") ||
      node.hasAttribute("data-diff-comment-annotation") ||
      node.hasAttribute("data-thread-find-ignore") ||
      node.classList.contains("sr-only")
    ) {
      return;
    }
    if (kind === "list-item" && node !== element && node.matches(NESTED_BLOCK_SELECTOR)) {
      return;
    }
    if (node.tagName === "BR") {
      parts.push(" ");
      return;
    }
    for (const child of node.childNodes) {
      walk(child);
    }
    if (node.tagName === "TD" || node.tagName === "TH") {
      parts.push(" ");
    }
  };
  walk(element);
  return normalizeWhitespaceLower(parts.join(""));
}

function hasDirectParagraphChild(li: HTMLElement): boolean {
  for (const child of li.children) {
    if (child.tagName === "P") return true;
  }
  return false;
}

function isCodeBlockRoot(element: HTMLElement): boolean {
  if (element.classList.contains("chat-markdown-codeblock")) return true;
  if (element.dataset.language !== undefined && element.tagName === "DIV") return true;
  if (
    element.tagName === "PRE" &&
    !element.closest(".chat-markdown-codeblock") &&
    !element.closest("[data-language]")
  ) {
    return true;
  }
  return false;
}

/**
 * Collects anchorable rendered Markdown DOM blocks in document order from a `.chat-markdown` root.
 */
export function collectMarkdownDomBlocks(
  markdownRoot: HTMLElement,
  options: {
    readonly chunkText: string;
    readonly chunkStartLine: number;
    readonly offsetShift: number;
  },
): MarkdownDomBlock[] {
  const lineStarts = buildLineStartOffsets(options.chunkText);
  const chunkLength = options.chunkText.length;
  const blocks: MarkdownDomBlock[] = [];

  const visit = (parent: Element, depth: number, insideListItem: boolean) => {
    for (const child of parent.children) {
      if (!(child instanceof HTMLElement)) continue;
      if (
        child.hasAttribute("data-markdown-comment-slot") ||
        child.hasAttribute("data-markdown-comment-row") ||
        child.hasAttribute("data-diff-comment-annotation") ||
        child.hasAttribute("data-thread-find-ignore") ||
        child.classList.contains("sr-only") ||
        (child.tagName === "SECTION" && child.hasAttribute("data-footnotes"))
      ) {
        continue;
      }

      if (isCodeBlockRoot(child)) {
        const speechSource = child.querySelector<HTMLElement>("pre[data-speech-start]") ?? child;
        blocks.push({
          element: child,
          kind: "code",
          normalizedText: ownNormalizedText(child, "code"),
          speechRange: readSpeechLineRange(
            speechSource,
            lineStarts,
            chunkLength,
            options.chunkStartLine,
            options.offsetShift,
          ),
          depth,
        });
        continue;
      }

      const tag = child.tagName;
      if (/^H[1-6]$/.test(tag)) {
        blocks.push({
          element: child,
          kind: "heading",
          normalizedText: ownNormalizedText(child, "heading"),
          speechRange: readSpeechLineRange(
            child,
            lineStarts,
            chunkLength,
            options.chunkStartLine,
            options.offsetShift,
          ),
          depth,
        });
        continue;
      }

      if (tag === "P") {
        blocks.push({
          element: child,
          kind: "paragraph",
          normalizedText: ownNormalizedText(child, "paragraph"),
          speechRange: readSpeechLineRange(
            child,
            lineStarts,
            chunkLength,
            options.chunkStartLine,
            options.offsetShift,
          ),
          insideListItem,
          depth,
        });
        continue;
      }

      if (tag === "HR") {
        blocks.push({
          element: child,
          kind: "hr",
          normalizedText: "",
          depth,
        });
        continue;
      }

      if (tag === "TR") {
        blocks.push({
          element: child,
          kind: "table-row",
          normalizedText: ownNormalizedText(child, "table-row"),
          speechRange: readSpeechLineRange(
            child,
            lineStarts,
            chunkLength,
            options.chunkStartLine,
            options.offsetShift,
          ),
          depth,
        });
        continue;
      }

      if (tag === "LI") {
        const directParagraph = hasDirectParagraphChild(child);
        if (!directParagraph) {
          blocks.push({
            element: child,
            kind: "list-item",
            normalizedText: ownNormalizedText(child, "list-item"),
            speechRange: readSpeechLineRange(
              child,
              lineStarts,
              chunkLength,
              options.chunkStartLine,
              options.offsetShift,
            ),
            depth,
          });
        }
        visit(child, depth + 1, true);
        continue;
      }

      if (child.hasAttribute("data-markdown-details")) {
        const beforeCount = blocks.length;
        visit(child, depth + 1, false);
        if (blocks.length === beforeCount) {
          blocks.push({
            element: child,
            kind: "details",
            normalizedText: ownNormalizedText(child, "details"),
            depth,
          });
        }
        continue;
      }

      if (tag === "BLOCKQUOTE") {
        const beforeCount = blocks.length;
        visit(child, depth + 1, false);
        if (blocks.length === beforeCount) {
          blocks.push({
            element: child,
            kind: "blockquote",
            normalizedText: ownNormalizedText(child, "blockquote"),
            depth,
          });
        }
        continue;
      }

      visit(child, depth + 1, insideListItem);
    }
  };

  visit(markdownRoot, 0, false);
  return blocks;
}

function kindsCompatible(
  domKind: MarkdownDomBlock["kind"],
  insideListItem: boolean | undefined,
  sourceKind: MarkdownBlockKind,
): boolean {
  if (domKind === sourceKind) return true;
  // Loose list items wrap their first block in `<p>`, which corresponds to a `list-item` source block.
  if (domKind === "paragraph" && insideListItem && sourceKind === "list-item") return true;
  if (domKind === "blockquote" && sourceKind === "paragraph") return true;
  if (domKind === "details") return true;
  return false;
}

function textMatchScore(domText: string, sourceText: string): number {
  if (!domText || !sourceText) return 0;
  if (domText === sourceText) return 3;
  if (domText.includes(sourceText) || sourceText.includes(domText)) return 2;
  const domProbe = domText.slice(0, 32);
  const srcProbe = sourceText.slice(0, 32);
  if (domProbe.length >= 8 && (sourceText.includes(domProbe) || domText.includes(srcProbe))) {
    return 1;
  }
  return 0;
}

/**
 * Aligns rendered DOM blocks monotonically to source blocks so every rendered block has a 1-based
 * file line range `[startLine, endLine]`.
 */
export function mapMarkdownDomBlocksToLines(
  domBlocks: readonly MarkdownDomBlock[],
  sourceBlocks: readonly MarkdownSourceBlock[],
): MappedMarkdownDomBlock[] {
  if (domBlocks.length === 0) return [];
  const mapped: MappedMarkdownDomBlock[] = [];
  let sourceCursor = 0;

  for (const dom of domBlocks) {
    // 1. If `@pierre/words` supplied an exact source position range (e.g. every `<li>`), trust it
    //    and advance `sourceCursor` past its matching source block so subsequent blocks stay aligned.
    if (dom.speechRange) {
      let ownEndLine = dom.speechRange.endLine;
      let matchedIndex = -1;
      for (
        let idx = sourceCursor;
        idx < Math.min(sourceBlocks.length, sourceCursor + 12);
        idx += 1
      ) {
        const candidate = sourceBlocks[idx]!;
        if (candidate.startLine === dom.speechRange.startLine) {
          matchedIndex = idx;
          ownEndLine = Math.min(dom.speechRange.endLine, candidate.endLine);
          break;
        }
        if (candidate.startLine > dom.speechRange.startLine) break;
      }
      if (matchedIndex >= 0) {
        sourceCursor = matchedIndex + 1;
      }
      mapped.push({
        element: dom.element,
        kind: dom.kind,
        startLine: dom.speechRange.startLine,
        endLine: dom.speechRange.endLine,
        ownEndLine,
        depth: dom.depth,
      });
      continue;
    }

    // 2. Otherwise align monotonically against upcoming compatible source blocks.
    let bestIdx = -1;
    let bestScore = -1;
    const lookaheadEnd = Math.min(sourceBlocks.length, sourceCursor + 12);
    for (let idx = sourceCursor; idx < lookaheadEnd; idx += 1) {
      const candidate = sourceBlocks[idx]!;
      if (!kindsCompatible(dom.kind, dom.insideListItem, candidate.kind)) continue;
      const score = textMatchScore(dom.normalizedText, candidate.normalizedText);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
        if (score >= 2 && idx === sourceCursor) break;
      }
      // For empty-text blocks (e.g. `<hr>`, image-only `<p>`, display math, mermaid), take the first compatible block.
      if (score === 0 && bestIdx < 0) {
        bestIdx = idx;
        bestScore = 0;
      }
    }

    if (bestIdx >= 0) {
      const matched = sourceBlocks[bestIdx]!;
      sourceCursor = bestIdx + 1;
      mapped.push({
        element: dom.element,
        kind: dom.kind,
        startLine: matched.startLine,
        endLine: matched.endLine,
        ownEndLine: matched.endLine,
        depth: dom.depth,
      });
    } else if (sourceBlocks.length > 0) {
      const fallback = sourceBlocks[Math.min(sourceCursor, sourceBlocks.length - 1)]!;
      mapped.push({
        element: dom.element,
        kind: dom.kind,
        startLine: fallback.startLine,
        endLine: fallback.endLine,
        ownEndLine: fallback.endLine,
        depth: dom.depth,
      });
    }
  }

  return mapped;
}

/**
 * Resolves the best DOM block to anchor a comment at `anchorLine` (1-based).
 * Prefers the narrowest/deepest block covering `anchorLine`; falls back to the nearest preceding
 * block (for comments on blank lines) or the first block in the chunk.
 */
export function findMarkdownCommentAnchor(
  mappedBlocks: readonly MappedMarkdownDomBlock[],
  anchorLine: number,
): MappedMarkdownDomBlock | null {
  if (mappedBlocks.length === 0) return null;

  let bestContaining: MappedMarkdownDomBlock | null = null;
  for (const block of mappedBlocks) {
    if (anchorLine < block.startLine || anchorLine > block.endLine) continue;
    if (!bestContaining) {
      bestContaining = block;
      continue;
    }
    const bestSpan = bestContaining.endLine - bestContaining.startLine;
    const candidateSpan = block.endLine - block.startLine;
    if (
      candidateSpan < bestSpan ||
      (candidateSpan === bestSpan && block.depth >= bestContaining.depth)
    ) {
      bestContaining = block;
    }
  }
  if (bestContaining) return bestContaining;

  let preceding: MappedMarkdownDomBlock | null = null;
  for (const block of mappedBlocks) {
    if (block.startLine <= anchorLine) {
      preceding = block;
    } else {
      break;
    }
  }
  return preceding ?? mappedBlocks[0] ?? null;
}

/**
 * Finds the mapped DOM block containing `node` (used to pin text selections to the exact block).
 */
export function findDomBlockForSelectionNode(
  node: Node,
  mappedBlocks: readonly MappedMarkdownDomBlock[],
): MappedMarkdownDomBlock | null {
  if (mappedBlocks.length === 0) return null;
  const byElement = new Map<HTMLElement, MappedMarkdownDomBlock>();
  for (const block of mappedBlocks) {
    byElement.set(block.element, block);
  }
  let current: HTMLElement | null = node instanceof HTMLElement ? node : node.parentElement;
  while (current) {
    const found = byElement.get(current);
    if (found) return found;
    current = current.parentElement;
  }
  return null;
}

const LIST_ITEM_CHILD_BLOCK_SELECTOR =
  "ul, ol, pre, .chat-markdown-codeblock, .chat-markdown-table-container, blockquote, [data-markdown-details]";

/**
 * Inserts a comment host slot element immediately below `anchorElement` and returns a cleanup
 * function that removes it cleanly from the DOM.
 */
export function mountCommentSlotAfterAnchor(anchorElement: HTMLElement): {
  readonly slot: HTMLElement;
  readonly cleanup: () => void;
} {
  const doc = anchorElement.ownerDocument;

  if (anchorElement.tagName === "TR") {
    const table = anchorElement.closest("table");
    const colCount = Math.max(
      1,
      (anchorElement as HTMLTableRowElement).cells.length,
      table?.rows[0]?.cells.length ?? 1,
    );
    const row = doc.createElement("tr");
    row.setAttribute("data-markdown-comment-row", "");
    row.setAttribute("data-thread-find-ignore", "");
    row.setAttribute("data-markdown-copy", "");
    const cell = doc.createElement("td");
    cell.colSpan = colCount;
    cell.setAttribute("data-markdown-comment-slot", "");
    cell.setAttribute("data-thread-find-ignore", "");
    cell.setAttribute("data-markdown-copy", "");
    row.append(cell);
    anchorElement.after(row);
    return {
      slot: cell,
      cleanup: () => row.remove(),
    };
  }

  const slot = doc.createElement("div");
  slot.setAttribute("data-markdown-comment-slot", "");
  slot.setAttribute("data-thread-find-ignore", "");
  slot.setAttribute("data-markdown-copy", "");
  slot.className = "my-2 space-y-1.5";

  if (anchorElement.tagName === "LI") {
    const firstNestedBlock = Array.from(anchorElement.children).find((child) =>
      child.matches(LIST_ITEM_CHILD_BLOCK_SELECTOR),
    );
    if (firstNestedBlock) {
      firstNestedBlock.before(slot);
    } else {
      anchorElement.append(slot);
    }
    return {
      slot,
      cleanup: () => slot.remove(),
    };
  }

  const insertionTarget =
    anchorElement.hasAttribute("data-markdown-details") && anchorElement.parentElement
      ? anchorElement.parentElement
      : anchorElement;
  insertionTarget.after(slot);
  return {
    slot,
    cleanup: () => slot.remove(),
  };
}
