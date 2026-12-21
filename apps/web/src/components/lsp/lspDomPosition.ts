import { identifierBoundsAtCharacter } from "@t3tools/client-runtime/state/lsp";
import type { LspPosition } from "@t3tools/contracts";

export interface ResolvedShadowCodePoint {
  readonly position: LspPosition;
  readonly lineNumber: number;
  readonly word: string;
  readonly anchorRect: DOMRect;
  readonly relativePath: string | null;
}

interface CaretPositionLike {
  readonly offsetNode: Node | null;
  readonly offset: number;
}

type DocumentWithCaretPosition = Document & {
  caretPositionFromPoint?: (
    x: number,
    y: number,
    options?: { readonly shadowRoots?: ReadonlyArray<ShadowRoot> },
  ) => CaretPositionLike | null;
};

type ShadowRootWithCaretPosition = ShadowRoot & {
  caretPositionFromPoint?: (x: number, y: number) => CaretPositionLike | null;
};

function findDiffsContainerAtPoint(
  container: HTMLElement,
  clientX: number,
  clientY: number,
): HTMLElement | null {
  const doc = container.ownerDocument;
  const hit = doc.elementFromPoint(clientX, clientY);
  if (hit && container.contains(hit)) {
    const direct = hit.closest<HTMLElement>("diffs-container");
    if (direct) return direct;
  }
  const all = container.querySelectorAll<HTMLElement>("diffs-container");
  for (const candidate of all) {
    const rect = candidate.getBoundingClientRect();
    if (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      return candidate;
    }
  }
  return null;
}

function caretAtPoint(
  doc: Document,
  shadowRoot: ShadowRoot,
  clientX: number,
  clientY: number,
): CaretPositionLike | null {
  const docWithCaret = doc as DocumentWithCaretPosition;
  if (typeof docWithCaret.caretPositionFromPoint === "function") {
    const pos = docWithCaret.caretPositionFromPoint(clientX, clientY, {
      shadowRoots: [shadowRoot],
    });
    if (pos?.offsetNode && shadowRoot.contains(pos.offsetNode)) {
      return pos;
    }
  }
  const shadowWithCaret = shadowRoot as ShadowRootWithCaretPosition;
  if (typeof shadowWithCaret.caretPositionFromPoint === "function") {
    const pos = shadowWithCaret.caretPositionFromPoint(clientX, clientY);
    if (pos?.offsetNode) return pos;
  }
  if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (range && shadowRoot.contains(range.startContainer)) {
      return { offsetNode: range.startContainer, offset: range.startOffset };
    }
  }
  return null;
}

function rowElementOf(node: Node): HTMLElement | null {
  const el = node instanceof Element ? node : node.parentElement;
  return el?.closest<HTMLElement>("[data-line]") ?? null;
}

function resolveDiffItemFilePath(diffsContainer: HTMLElement): string | null {
  const explicit = diffsContainer.closest<HTMLElement>("[data-lsp-file-path]");
  if (explicit?.dataset.lspFilePath) {
    return explicit.dataset.lspFilePath;
  }
  const headerName = diffsContainer.shadowRoot
    ?.querySelector<HTMLElement>("[data-title]")
    ?.textContent?.trim();
  return headerName && headerName.length > 0 ? headerName : null;
}

/**
 * Maps a pointer coordinate inside a Pierre `diffs-container` shadow root to a 0-based LSP
 * position, skipping line gutters, whitespace, punctuation, and diff deletion rows.
 */
export function resolveShadowCodePosition(
  container: HTMLElement,
  clientX: number,
  clientY: number,
  options?: { readonly isDiff?: boolean },
): ResolvedShadowCodePoint | null {
  const diffsContainer = findDiffsContainerAtPoint(container, clientX, clientY);
  const shadowRoot = diffsContainer?.shadowRoot;
  if (!diffsContainer || !shadowRoot) return null;

  const doc = container.ownerDocument;
  const caret = caretAtPoint(doc, shadowRoot, clientX, clientY);
  if (!caret?.offsetNode) return null;

  const nodeEl =
    caret.offsetNode instanceof Element ? caret.offsetNode : caret.offsetNode.parentElement;
  if (nodeEl?.closest("[data-column-number], [data-gutter-buffer], [data-line-annotation]")) {
    return null;
  }

  const row = rowElementOf(caret.offsetNode);
  if (!row) return null;

  if (options?.isDiff) {
    const lineType = row.getAttribute("data-line-type");
    if (lineType === "change-deletion") {
      return null;
    }
  }

  const lineAttr = row.getAttribute("data-line");
  const lineNumber = lineAttr ? Number.parseInt(lineAttr, 10) : Number.NaN;
  if (!Number.isInteger(lineNumber) || lineNumber < 1) return null;

  const range = doc.createRange();
  range.setStart(row, 0);
  range.setEnd(caret.offsetNode, caret.offset);
  const character = range.toString().length;
  const lineText = row.textContent ?? "";

  const bounds = identifierBoundsAtCharacter(lineText, character);
  if (!bounds) return null;

  const caretRect =
    caret.offsetNode.nodeType === Node.TEXT_NODE
      ? (() => {
          const textNode = caret.offsetNode as Text;
          const len = textNode.data.length;
          if (len === 0) return row.getBoundingClientRect();
          const start = Math.max(0, Math.min(caret.offset, len - 1));
          const end = Math.min(len, start + 1);
          const charRange = doc.createRange();
          charRange.setStart(textNode, start);
          charRange.setEnd(textNode, end);
          const rect = charRange.getBoundingClientRect();
          return rect.width > 0 || rect.height > 0 ? rect : row.getBoundingClientRect();
        })()
      : row.getBoundingClientRect();

  return {
    position: {
      line: lineNumber - 1,
      character: bounds.start,
    },
    lineNumber,
    word: bounds.word,
    anchorRect: caretRect,
    relativePath: options?.isDiff ? resolveDiffItemFilePath(diffsContainer) : null,
  };
}
