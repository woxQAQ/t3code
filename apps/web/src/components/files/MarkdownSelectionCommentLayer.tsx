import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { MessageSquarePlusIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

import { type DraftId } from "~/composerDraftStore";
import { Button } from "~/components/ui/button";
import {
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
} from "~/lib/selectionActions";
import {
  buildFileReviewComment,
  inferReviewCommentFenceLanguage,
  type ReviewCommentContext,
} from "~/reviewCommentContext";

import { formatFileCommentRange, nextFileCommentId } from "./fileCommentAnnotations";
import {
  collectMarkdownDomBlocks,
  extractMarkdownSourceBlocks,
  findDomBlockForSelectionNode,
  mapMarkdownDomBlocksToLines,
} from "./markdownLineBlocks";
import {
  resolveMarkdownSelectionRange,
  type MarkdownSelectionChunk,
  type MarkdownSelectionLineHint,
} from "./markdownSelectionRange";

export interface MarkdownCommentingTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId | null | undefined;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
}

export interface MarkdownSelectionChunkInfo extends MarkdownSelectionChunk {
  readonly offsetShift: number;
}

export interface MarkdownCommentSelection {
  readonly startLine: number;
  readonly endLine: number;
  readonly excerpt: string;
  readonly previewText: string;
  readonly exact: boolean;
}

type ToolbarPlacement = Pick<
  Parameters<typeof resolveSelectionToolbarPosition>[0],
  "bounds" | "selection" | "anchorLeft"
>;

interface ActiveMarkdownSelection extends MarkdownCommentSelection {
  readonly placement: ToolbarPlacement;
}

function chunkHostOf(
  node: Node,
  container: HTMLElement,
): {
  readonly index: number;
  readonly host: HTMLElement;
} | null {
  const element = node instanceof Element ? node : node.parentElement;
  const host = element?.closest<HTMLElement>("[data-markdown-chunk-index]");
  if (!host || !container.contains(host)) return null;
  const parsed = Number(host.dataset.markdownChunkIndex);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return { index: parsed, host };
}

function resolveDomBlockHint(
  node: Node,
  host: HTMLElement,
  chunkIndex: number,
  chunk: MarkdownSelectionChunkInfo | undefined,
) {
  if (!chunk) return null;
  const markdownRoot = host.querySelector<HTMLElement>(".chat-markdown");
  if (!markdownRoot) return null;
  const domBlocks = collectMarkdownDomBlocks(markdownRoot, {
    chunkText: chunk.text,
    chunkStartLine: chunk.startLine,
    offsetShift: chunk.offsetShift,
  });
  if (domBlocks.length === 0) return null;
  const sourceBlocks = extractMarkdownSourceBlocks(chunk.text, chunk.startLine, {
    skipFrontmatter: chunkIndex === 0,
  });
  const mapped = mapMarkdownDomBlocksToLines(domBlocks, sourceBlocks);
  return findDomBlockForSelectionNode(node, mapped);
}

function resolveSelectionLineHint(
  range: Range,
  startHost: { readonly index: number; readonly host: HTMLElement },
  endHost: { readonly index: number; readonly host: HTMLElement },
  chunks: ReadonlyArray<MarkdownSelectionChunkInfo>,
): MarkdownSelectionLineHint | undefined {
  const startBlock = resolveDomBlockHint(
    range.startContainer,
    startHost.host,
    startHost.index,
    chunks[startHost.index],
  );
  const endBlock =
    startHost.host === endHost.host && range.startContainer === range.endContainer
      ? startBlock
      : resolveDomBlockHint(range.endContainer, endHost.host, endHost.index, chunks[endHost.index]);
  if (!startBlock || !endBlock) return undefined;
  const sameBlock = startBlock.element === endBlock.element;
  const startLine = Math.min(startBlock.startLine, endBlock.startLine);
  const endLine = sameBlock
    ? Math.max(startLine, startBlock.ownEndLine)
    : Math.max(startLine, startBlock.ownEndLine, endBlock.ownEndLine);
  return {
    startLine,
    endLine,
    isCodeBlock: sameBlock && startBlock.kind === "code",
  };
}

function positionFloatingElement(
  element: HTMLElement,
  placement: ToolbarPlacement,
  constrainWidth: boolean,
): void {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  element.style.left = "0px";
  if (constrainWidth) {
    element.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds: placement.bounds, viewport })}px`;
  }
  const position = resolveSelectionToolbarPosition({
    ...placement,
    size: { width: element.offsetWidth, height: element.offsetHeight },
    viewport,
  });
  element.style.left = `${position.x}px`;
  element.style.top = `${position.y}px`;
}

export function buildMarkdownReviewComment(input: {
  readonly draft: MarkdownCommentSelection;
  readonly relativePath: string;
  readonly fullText: string;
  readonly text: string;
}): ReviewCommentContext {
  const id = nextFileCommentId();
  if (input.draft.exact) {
    return buildFileReviewComment({
      id,
      filePath: input.relativePath,
      startLine: input.draft.startLine,
      endLine: input.draft.endLine,
      text: input.text,
      contents: input.fullText,
    });
  }
  const { startLine, endLine } = input.draft;
  const rangeLabel = startLine === endLine ? `L${startLine}` : `L${startLine} to L${endLine}`;
  return {
    id,
    sectionId: `file:${input.relativePath}`,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- stored in the review comment record sent to the agent
    sectionTitle: "File comment",
    filePath: input.relativePath,
    startIndex: Math.max(0, startLine - 1),
    endIndex: Math.max(0, endLine - 1),
    rangeLabel,
    text: input.text.trim(),
    diff: input.draft.excerpt,
    fenceLanguage: inferReviewCommentFenceLanguage(input.relativePath),
  };
}

/**
 * Enables range comments in rendered Markdown previews: selecting any text or paragraph span
 * shows a floating Comment action that opens an inline comment draft directly below the
 * corresponding rendered line/block.
 */
export function MarkdownSelectionCommentLayer({
  containerRef,
  chunks,
  disabled = false,
  onOpenDraft,
}: {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly chunks: ReadonlyArray<MarkdownSelectionChunkInfo>;
  readonly disabled?: boolean;
  readonly onOpenDraft: (selection: MarkdownCommentSelection) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [selection, setSelection] = useState<ActiveMarkdownSelection | null>(null);
  const toolbarRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const chunksRef = useRef(chunks);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest chunk metadata available to selectionchange listeners without resubscribing
  useLayoutEffect(() => {
    chunksRef.current = chunks;
  }, [chunks]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clamps floating button inside viewport before paint
  useLayoutEffect(() => {
    if (toolbarRef.current && selection) {
      positionFloatingElement(toolbarRef.current, selection.placement, true);
    }
  }, [selection]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selection events inside the markdown preview
  useEffect(() => {
    const container = containerRef.current;
    if (!container || disabled) {
      setSelection(null);
      return;
    }
    const clear = () => setSelection(null);
    const update = () => {
      const nativeSelection = window.getSelection();
      if (!nativeSelection || nativeSelection.isCollapsed || nativeSelection.rangeCount === 0) {
        clear();
        return;
      }
      const range = nativeSelection.getRangeAt(0);
      if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
        clear();
        return;
      }
      const startEl =
        range.startContainer instanceof Element
          ? range.startContainer
          : range.startContainer.parentElement;
      if (
        startEl?.closest(
          "[data-diff-comment-annotation], [data-markdown-comment-slot], [data-markdown-comment-row]",
        )
      ) {
        clear();
        return;
      }
      const selectedText = nativeSelection.toString();
      if (!selectedText.trim()) {
        clear();
        return;
      }
      const startHost = chunkHostOf(range.startContainer, container);
      const endHost = chunkHostOf(range.endContainer, container);
      if (!startHost || !endHost) {
        clear();
        return;
      }
      const lineRangeHint = resolveSelectionLineHint(range, startHost, endHost, chunksRef.current);
      const resolved = resolveMarkdownSelectionRange({
        chunks: chunksRef.current,
        startChunkIndex: startHost.index,
        endChunkIndex: endHost.index,
        selectedText,
        lineRangeHint,
      });
      if (!resolved) {
        clear();
        return;
      }
      const rect = range.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      if (!isSelectionRectVisible(rect, [containerRect])) {
        clear();
        return;
      }
      const rects = range.getClientRects();
      const firstRect = rects.item(0) ?? rect;
      setSelection({
        ...resolved,
        previewText: selectedText.trim().replace(/\s+/gu, " ").slice(0, 180),
        placement: {
          bounds: containerRect,
          selection: { top: rect.top, bottom: rect.bottom },
          anchorLeft: firstRect.left,
        },
      });
    };
    const actions = observeSelectionActions({
      element: container,
      getActionElement: () => toolbarRef.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [containerRef, disabled]);

  const openDraft = () => {
    if (!selection) return;
    actionsRef.current?.cancel();
    const { placement: _placement, ...commentSelection } = selection;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    onOpenDraft(commentSelection);
  };

  if (!selection || disabled) return null;
  const rangeText = formatFileCommentRange(selection.startLine, selection.endLine, messages);
  return createPortal(
    <Button
      ref={toolbarRef}
      type="button"
      size="xs"
      variant="glass"
      data-markdown-selection-comment-button
      aria-label={gt`Comment on ${{ range: rangeText }}`}
      className="fixed z-50 max-w-[calc(100vw-1rem)]"
      style={{ left: selection.placement.anchorLeft, top: selection.placement.selection.top }}
      onPointerDown={(event) => event.preventDefault()}
      onClick={openDraft}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          actionsRef.current?.cancel();
          setSelection(null);
        }
      }}
    >
      <MessageSquarePlusIcon aria-hidden="true" className="size-3.5" />
      <span>{gt`Comment ${{ range: rangeText }}`}</span>
    </Button>,
    document.body,
  );
}
