import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { MessageSquarePlusIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { DiffCommentAnnotation } from "~/components/diffs/DiffCommentAnnotation";
import { Button } from "~/components/ui/button";
import {
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionActionPosition,
  type SelectionActionPoint,
} from "~/lib/selectionActions";
import {
  buildFileReviewComment,
  inferReviewCommentFenceLanguage,
  type ReviewCommentContext,
} from "~/reviewCommentContext";

import { formatFileCommentRange, nextFileCommentId } from "./fileCommentAnnotations";
import {
  resolveMarkdownSelectionRange,
  type MarkdownSelectionChunk,
} from "./markdownSelectionRange";

export interface MarkdownCommentingTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId | null | undefined;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
}

interface ActiveMarkdownSelection {
  readonly startLine: number;
  readonly endLine: number;
  readonly excerpt: string;
  readonly previewText: string;
  readonly exact: boolean;
  readonly position: SelectionActionPoint;
}

function chunkIndexOf(node: Node, container: HTMLElement): number | null {
  const element = node instanceof Element ? node : node.parentElement;
  const host = element?.closest<HTMLElement>("[data-markdown-chunk-index]");
  if (!host || !container.contains(host)) return null;
  const parsed = Number(host.dataset.markdownChunkIndex);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function clampPopoverPosition(
  element: HTMLElement,
  point: SelectionActionPoint,
): void {
  const rect = element.getBoundingClientRect();
  const left = Math.max(8, Math.min(point.x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(point.y, window.innerHeight - rect.height - 8));
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
}

/**
 * Enables range comments in rendered Markdown previews: selecting any text or paragraph span
 * shows a floating Comment action that opens an inline-styled draft popover and attaches a
 * standard `ReviewCommentContext` to the active thread composer.
 */
export function MarkdownSelectionCommentLayer({
  containerRef,
  relativePath,
  fullText,
  chunks,
  commenting,
}: {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly relativePath: string;
  readonly fullText: string;
  readonly chunks: ReadonlyArray<MarkdownSelectionChunk>;
  readonly commenting: MarkdownCommentingTarget;
}) {
  const gt = useGT();
  const messages = useMessages();
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const [selection, setSelection] = useState<ActiveMarkdownSelection | null>(null);
  const [draft, setDraft] = useState<ActiveMarkdownSelection | null>(null);
  const [draftText, setDraftText] = useState("");
  const toolbarRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const chunksRef = useRef(chunks);
  chunksRef.current = chunks;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clamps floating button inside viewport before paint
  useLayoutEffect(() => {
    if (toolbarRef.current && selection) {
      clampPopoverPosition(toolbarRef.current, selection.position);
    }
  }, [selection]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clamps floating draft popover inside viewport before paint
  useLayoutEffect(() => {
    if (popoverRef.current && draft) {
      clampPopoverPosition(popoverRef.current, draft.position);
    }
  }, [draft]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses open markdown draft popover on outside clicks
  useEffect(() => {
    if (!draft) return;
    const onPointerDown = (event: PointerEvent) => {
      if (popoverRef.current?.contains(event.target as Node)) return;
      setDraft(null);
      setDraftText("");
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [draft]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selection events inside the markdown preview
  useEffect(() => {
    const container = containerRef.current;
    if (!container || draft !== null) {
      setSelection(null);
      return;
    }
    const clear = () => setSelection(null);
    const update = (pointer: SelectionActionPoint | null) => {
      const nativeSelection = window.getSelection();
      if (!nativeSelection || nativeSelection.isCollapsed || nativeSelection.rangeCount === 0) {
        clear();
        return;
      }
      const range = nativeSelection.getRangeAt(0);
      if (
        !container.contains(range.startContainer) ||
        !container.contains(range.endContainer)
      ) {
        clear();
        return;
      }
      const startEl =
        range.startContainer instanceof Element
          ? range.startContainer
          : range.startContainer.parentElement;
      if (startEl?.closest("[data-diff-comment-annotation]")) {
        clear();
        return;
      }
      const selectedText = nativeSelection.toString();
      if (!selectedText.trim()) {
        clear();
        return;
      }
      const startChunkIndex = chunkIndexOf(range.startContainer, container);
      const endChunkIndex = chunkIndexOf(range.endContainer, container);
      if (startChunkIndex === null || endChunkIndex === null) {
        clear();
        return;
      }
      const resolved = resolveMarkdownSelectionRange({
        chunks: chunksRef.current,
        startChunkIndex,
        endChunkIndex,
        selectedText,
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
      const lastRect = rects.item(rects.length - 1) ?? rect;
      const pointerOnText =
        pointer !== null &&
        Array.from(rects).some(
          (line) =>
            pointer.x >= line.left - 8 &&
            pointer.x <= line.right + 8 &&
            pointer.y >= line.top - 8 &&
            pointer.y <= line.bottom + 8,
        );
      setSelection({
        ...resolved,
        previewText: selectedText.trim().replace(/\s+/gu, " ").slice(0, 180),
        position: resolveSelectionActionPosition({
          bounds: containerRect,
          selectionRect: lastRect,
          pointer: pointerOnText ? { x: pointer.x + 8, y: pointer.y + 8 } : null,
          viewport: { width: window.innerWidth, height: window.innerHeight },
        }),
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
  }, [containerRef, draft]);

  const openDraft = () => {
    if (!selection) return;
    actionsRef.current?.cancel();
    setDraft(selection);
    setDraftText("");
    setSelection(null);
    window.getSelection()?.removeAllRanges();
  };

  const closeDraft = () => {
    setDraft(null);
    setDraftText("");
  };

  const submitDraft = (text: string) => {
    if (!draft) return;
    const id = nextFileCommentId();
    const comment: ReviewCommentContext = draft.exact
      ? buildFileReviewComment({
          id,
          filePath: relativePath,
          startLine: draft.startLine,
          endLine: draft.endLine,
          text,
          contents: fullText,
        })
      : {
          id,
          sectionId: `file:${relativePath}`,
          // oxlint-disable-next-line t3code/no-untranslated-copy -- stored in the review comment record sent to the agent
          sectionTitle: "File comment",
          filePath: relativePath,
          startIndex: Math.max(0, draft.startLine - 1),
          endIndex: Math.max(0, draft.endLine - 1),
          // oxlint-disable-next-line t3code/no-untranslated-copy -- stored in the review comment record sent to the agent
          rangeLabel:
            draft.startLine === draft.endLine
              ? `L${draft.startLine}`
              : `L${draft.startLine} to L${draft.endLine}`,
          text: text.trim(),
          diff: draft.excerpt,
          fenceLanguage: inferReviewCommentFenceLanguage(relativePath),
        };
    addReviewComment(commenting.composerDraftTarget, comment);
    closeDraft();
  };

  if (draft) {
    const rangeLabel = formatFileCommentRange(draft.startLine, draft.endLine, messages);
    return createPortal(
      <div
        ref={popoverRef}
        data-markdown-comment-popover
        className="fixed z-50 w-[min(28rem,calc(100vw-1rem))] rounded-xl border border-border/80 bg-popover shadow-lg"
        style={{ left: draft.position.x, top: draft.position.y }}
      >
        {draft.previewText ? (
          <div className="border-b border-border/50 px-3 py-1.5 text-2xs text-muted-foreground">
            <span className="line-clamp-2 italic">“{draft.previewText}”</span>
          </div>
        ) : null}
        <DiffCommentAnnotation
          environmentId={commenting.environmentId}
          projectId={commenting.projectId}
          ownerKey={JSON.stringify([
            commenting.environmentId,
            commenting.composerDraftTarget,
            relativePath,
            draft.startLine,
            draft.endLine,
          ])}
          kind="draft"
          rangeLabel={rangeLabel}
          text={draftText}
          onTextChange={setDraftText}
          onCancel={closeDraft}
          onComment={submitDraft}
        />
      </div>,
      document.body,
    );
  }

  if (!selection) return null;
  const rangeText = formatFileCommentRange(selection.startLine, selection.endLine, messages);
  return createPortal(
    <Button
      ref={toolbarRef}
      type="button"
      size="xs"
      variant="glass"
      data-markdown-selection-comment-button
      aria-label={gt("Comment on {range}", { range: rangeText })}
      className="fixed z-50 max-w-[calc(100vw-1rem)]"
      style={{ left: selection.position.x, top: selection.position.y }}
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
      <span>{gt("Comment {range}", { range: rangeText })}</span>
    </Button>,
    document.body,
  );
}
