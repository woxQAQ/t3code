export interface MarkdownSelectionChunk {
  readonly text: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface ResolvedMarkdownSelectionRange {
  readonly startLine: number;
  readonly endLine: number;
  readonly excerpt: string;
  readonly exact: boolean;
}

function normalizeComparableText(value: string): string {
  return value.replace(/\s+/gu, " ").trim().toLowerCase();
}

/** Strips common Markdown structural and inline markers so source lines match rendered selection text. */
export function stripMarkdownLineSyntax(line: string): string {
  const trimmed = line.trim();
  if (/^```|^~~~/u.test(trimmed)) return "";
  if (/^\|?[\s:|-]+\|?$/u.test(trimmed) && trimmed.includes("-")) return "";
  let text = line;
  // Blockquotes, ATX headings, task lists, bullet lists, ordered lists
  text = text.replace(/^\s*(?:>\s*)+/u, "");
  text = text.replace(/^\s*#{1,6}\s+/u, "");
  text = text.replace(/^\s*[-*+]\s+\[[ xX]\]\s+/u, "");
  text = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/u, "");
  // Trailing ATX heading hashes
  text = text.replace(/\s+#+\s*$/u, "");
  // Images and links: ![alt](url) -> alt, [label](url) -> label, [label][ref] -> label
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1");
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/gu, "$1");
  // Inline code spans, emphasis, strikethrough, HTML tags
  text = text.replace(/`+([^`]+)`+/gu, "$1");
  text = text.replace(/(\*\*|__|~~|\*|_)/gu, "");
  text = text.replace(/<\/?[a-zA-Z][^>]*>/gu, "");
  // Table cell separators
  if (text.includes("|")) {
    text = text
      .replace(/^\s*\|/u, "")
      .replace(/\|\s*$/u, "")
      .replaceAll("|", " ");
  }
  return normalizeComparableText(text);
}

function splitNonEmptyLines(text: string): string[] {
  return text
    .split(/\r\n|\r|\n/u)
    .map(normalizeComparableText)
    .filter((line) => line.length > 0);
}

function lineMatchesFragment(normalizedSourceLine: string, normalizedFragment: string): boolean {
  if (!normalizedSourceLine || !normalizedFragment) return false;
  return (
    normalizedSourceLine.includes(normalizedFragment) ||
    normalizedFragment.includes(normalizedSourceLine)
  );
}

function findMatchingLineIndex(
  lines: ReadonlyArray<{ readonly lineNumber: number; readonly normalized: string }>,
  fragment: string,
  fromIndex: number,
  direction: "forward" | "backward",
): number {
  if (!fragment) return -1;
  // Try exact substring match first; for long wrapped lines, fall back to a prefix/suffix probe.
  const probes =
    fragment.length > 40 ? [fragment, fragment.slice(0, 40), fragment.slice(-40)] : [fragment];
  for (const probe of probes) {
    if (direction === "forward") {
      for (let index = fromIndex; index < lines.length; index += 1) {
        if (lineMatchesFragment(lines[index]!.normalized, probe)) return index;
      }
    } else {
      for (let index = lines.length - 1; index >= fromIndex; index -= 1) {
        if (lineMatchesFragment(lines[index]!.normalized, probe)) return index;
      }
    }
  }
  return -1;
}

export interface MarkdownSelectionLineHint {
  readonly startLine: number;
  readonly endLine: number;
  /** When true, match raw code lines without stripping Markdown markers like `#` or `-`. */
  readonly isCodeBlock?: boolean | undefined;
}

/**
 * Maps a rendered Markdown text selection spanning `[startChunkIndex..endChunkIndex]` back to
 * 1-based source line numbers and source lines when possible, falling back to the chunk span
 * (or narrowed `lineRangeHint` when available) if formatting prevents an exact match.
 */
export function resolveMarkdownSelectionRange(input: {
  readonly chunks: ReadonlyArray<MarkdownSelectionChunk>;
  readonly startChunkIndex: number;
  readonly endChunkIndex: number;
  readonly selectedText: string;
  readonly lineRangeHint?: MarkdownSelectionLineHint | undefined;
}): ResolvedMarkdownSelectionRange | null {
  const trimmedSelection = input.selectedText.trim();
  if (trimmedSelection.length === 0 || input.chunks.length === 0) return null;

  const firstChunkIndex = Math.max(
    0,
    Math.min(input.chunks.length - 1, Math.min(input.startChunkIndex, input.endChunkIndex)),
  );
  const lastChunkIndex = Math.max(
    firstChunkIndex,
    Math.min(input.chunks.length - 1, Math.max(input.startChunkIndex, input.endChunkIndex)),
  );

  const hint = input.lineRangeHint;
  const isCodeBlock = hint?.isCodeBlock === true;
  const sourceLines: Array<{
    readonly lineNumber: number;
    readonly raw: string;
    readonly normalized: string;
  }> = [];
  for (let chunkIndex = firstChunkIndex; chunkIndex <= lastChunkIndex; chunkIndex += 1) {
    const chunk = input.chunks[chunkIndex];
    if (!chunk) continue;
    const rawLines = chunk.text.split("\n");
    for (let offset = 0; offset < rawLines.length; offset += 1) {
      const lineNumber = chunk.startLine + offset;
      if (hint && (lineNumber < hint.startLine || lineNumber > hint.endLine)) continue;
      const raw = rawLines[offset] ?? "";
      const trimmed = raw.trim();
      const isFence = isCodeBlock && /^ {0,3}(?:`{3,}|~{3,})/u.test(trimmed);
      sourceLines.push({
        lineNumber,
        raw,
        normalized: isFence
          ? ""
          : isCodeBlock
            ? normalizeComparableText(raw)
            : stripMarkdownLineSyntax(raw),
      });
    }
  }

  const fallbackStart = sourceLines[0]?.lineNumber ?? input.chunks[firstChunkIndex]!.startLine;
  const fallbackEnd = sourceLines.at(-1)?.lineNumber ?? input.chunks[lastChunkIndex]!.endLine;
  const fragments = splitNonEmptyLines(trimmedSelection);
  const firstFragment = fragments[0];
  const lastFragment = fragments.at(-1);
  if (!firstFragment || !lastFragment || sourceLines.length === 0) {
    return {
      startLine: fallbackStart,
      endLine: fallbackEnd,
      excerpt: trimmedSelection,
      exact: false,
    };
  }

  const startIdx = findMatchingLineIndex(sourceLines, firstFragment, 0, "forward");
  if (startIdx < 0) {
    // When narrowed to a specific rendered block, keep that block's source lines instead of the whole chunk.
    if (hint && sourceLines.length > 0) {
      return {
        startLine: fallbackStart,
        endLine: fallbackEnd,
        excerpt: sourceLines.map((entry) => entry.raw).join("\n"),
        exact: true,
      };
    }
    return {
      startLine: fallbackStart,
      endLine: fallbackEnd,
      excerpt: trimmedSelection,
      exact: false,
    };
  }

  let endIdx = startIdx;
  if (fragments.length === 1) {
    // A single rendered paragraph may wrap across consecutive source lines.
    const matchedLine = sourceLines[startIdx]!;
    if (!matchedLine.normalized.includes(firstFragment)) {
      let combined = matchedLine.normalized;
      for (let cursor = startIdx + 1; cursor < sourceLines.length; cursor += 1) {
        const next = sourceLines[cursor]!;
        if (!next.normalized) break;
        combined = `${combined} ${next.normalized}`;
        endIdx = cursor;
        if (combined.includes(firstFragment)) break;
      }
    }
  } else {
    const tailIdx = findMatchingLineIndex(sourceLines, lastFragment, startIdx, "backward");
    if (tailIdx >= startIdx) {
      endIdx = tailIdx;
    } else {
      // Walk forward matching intermediate fragments so partial tail matches still anchor well.
      let cursor = startIdx;
      for (const fragment of fragments.slice(1)) {
        const found = findMatchingLineIndex(sourceLines, fragment, cursor, "forward");
        if (found >= cursor) {
          cursor = found;
          endIdx = found;
        }
      }
    }
  }

  const startLine = sourceLines[startIdx]!.lineNumber;
  const endLine = sourceLines[endIdx]!.lineNumber;
  const excerpt = sourceLines
    .slice(startIdx, endIdx + 1)
    .map((entry) => entry.raw)
    .join("\n");
  return {
    startLine,
    endLine,
    excerpt,
    exact: true,
  };
}
