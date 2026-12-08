import type { MarkdownChunk } from "@t3tools/shared/markdownChunks";

import {
  decodeMarkdownFragmentId,
  githubHeadingSlug,
  normalizeSanitizedFragmentId,
} from "../chat/markdownFragments";

const FRONTMATTER_OPEN = /^\uFEFF?---[ \t]*\r?$/;
const FRONTMATTER_CLOSE = /^(?:---|\.\.\.)[ \t]*\r?$/;
const FRONTMATTER_MAX_LINES = 1000;
const FENCE_OPEN = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/;
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const HTML_ID_OR_NAME = /<[A-Za-z][A-Za-z0-9-]*\b[^>]*?\b(?:id|name)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi;

export interface MarkdownAnchorTarget {
  readonly chunkIndex: number;
  /** The sanitized id rendered inside the target chunk (without `user-content-` prefix). */
  readonly chunkSlug: string;
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/[ \t]+#+[ \t]*$/, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!~|])/g, "$1")
    .replace(/(\*\*|__|~~|\*|_)/g, "")
    .trim();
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

/**
 * Indexes heading slugs and explicit HTML anchors across split Markdown chunks so
 * fragment links can jump to headings inside virtualized chunks that are not mounted yet.
 * Tracks both document-wide duplicate suffixes (`#foo-1`) and chunk-local suffixes produced
 * by per-chunk `rehypeHeadingIds`.
 */
export function findMarkdownAnchorTarget(
  chunks: readonly MarkdownChunk[],
  rawFragment: string,
): MarkdownAnchorTarget | null {
  const decoded = decodeMarkdownFragmentId(rawFragment).trim();
  if (!decoded) return null;
  const normalizedTarget = normalizeSanitizedFragmentId(decoded);
  const targetLower = normalizedTarget.toLowerCase();

  const docTaken = new Set<string>();
  const docNextSuffix = new Map<string, number>();

  let caseInsensitiveMatch: MarkdownAnchorTarget | null = null;

  for (const [chunkIndex, chunk] of chunks.entries()) {
    const chunkTaken = new Set<string>();
    const chunkNextSuffix = new Map<string, number>();
    const lines = chunk.text.split("\n");
    const startLine = chunkIndex === 0 ? skipLeadingFrontmatter(lines) : 0;
    let closesFence: ((next: string) => boolean) | null = null;

    const recordExplicitId = (rawId: string): MarkdownAnchorTarget | null => {
      const normalized = normalizeSanitizedFragmentId(rawId.trim());
      if (!normalized) return null;
      docTaken.add(normalized);
      chunkTaken.add(normalized);
      if (normalized === normalizedTarget) {
        return { chunkIndex, chunkSlug: normalized };
      }
      if (caseInsensitiveMatch === null && normalized.toLowerCase() === targetLower) {
        caseInsensitiveMatch = { chunkIndex, chunkSlug: normalized };
      }
      return null;
    };

    const recordHeading = (rawHeadingText: string): MarkdownAnchorTarget | null => {
      const baseSlug = githubHeadingSlug(stripInlineMarkdown(rawHeadingText));
      if (!baseSlug) return null;

      let docCount = docNextSuffix.get(baseSlug) ?? 0;
      let docSlug = baseSlug;
      while (docTaken.has(docSlug)) {
        docCount += 1;
        docSlug = `${baseSlug}-${docCount}`;
      }
      docNextSuffix.set(baseSlug, docCount);
      docTaken.add(docSlug);

      let chunkCount = chunkNextSuffix.get(baseSlug) ?? 0;
      let chunkSlug = baseSlug;
      while (chunkTaken.has(chunkSlug)) {
        chunkCount += 1;
        chunkSlug = `${baseSlug}-${chunkCount}`;
      }
      chunkNextSuffix.set(baseSlug, chunkCount);
      chunkTaken.add(chunkSlug);

      if (docSlug === normalizedTarget) {
        return { chunkIndex, chunkSlug };
      }
      if (caseInsensitiveMatch === null && docSlug.toLowerCase() === targetLower) {
        caseInsensitiveMatch = { chunkIndex, chunkSlug };
      }
      return null;
    };

    for (let lineIndex = startLine; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex] ?? "";
      if (closesFence !== null) {
        if (closesFence(line)) closesFence = null;
        continue;
      }
      const nextFence = fenceCloser(line);
      if (nextFence !== null) {
        closesFence = nextFence;
        continue;
      }

      if (line.includes("<")) {
        HTML_ID_OR_NAME.lastIndex = 0;
        for (const match of line.matchAll(HTML_ID_OR_NAME)) {
          const explicitId = match[1] ?? match[2] ?? match[3];
          if (!explicitId) continue;
          const found = recordExplicitId(explicitId);
          if (found) return found;
        }
      }

      const atx = ATX_HEADING.exec(line);
      if (atx) {
        const found = recordHeading(atx[2] ?? "");
        if (found) return found;
        continue;
      }

      const nextLine = lines[lineIndex + 1];
      if (
        nextLine !== undefined &&
        SETEXT_UNDERLINE.test(nextLine) &&
        line.trim().length > 0 &&
        !/^ {0,3}(?:>|[-*+][ \t]|\d+[.)][ \t])/.test(line)
      ) {
        const found = recordHeading(line);
        if (found) return found;
        lineIndex += 1;
      }
    }
  }

  return caseInsensitiveMatch;
}
