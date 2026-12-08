import type { ScopedThreadRef } from "@t3tools/contracts";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { useEffect, useRef, type KeyboardEventHandler, type RefObject } from "react";

import type { MarkdownDocumentNavigation } from "~/components/ChatMarkdown";
import { findMarkdownFragmentInContainer } from "~/components/chat/markdownFragments";
import { DiffCommentAnnotation } from "~/components/diffs/DiffCommentAnnotation";
import { Spinner } from "~/components/ui/spinner";
import { useComposerDraftStore } from "~/composerDraftStore";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import type { FileScrollPosition } from "~/rightPanelStore";
import { FileMarkdownPreview } from "./FileMarkdownPreview";
import { findMarkdownAnchorTarget } from "./markdownAnchors";
import {
  MarkdownSelectionCommentLayer,
  type MarkdownCommentingTarget,
} from "./MarkdownSelectionCommentLayer";
import {
  LARGE_MARKDOWN_CHUNK_MAX_CHARS,
  type MarkdownChunk,
  withMarkdownDefinitions,
} from "@t3tools/shared/markdownChunks";

const EMPTY_REVIEW_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];

const ESTIMATED_LINE_PX = 24;
const MAX_SAVED_POSITIONS = 100;
const FRAGMENT_SCROLL_MAX_FRAMES = 30;

/** Reading positions outlive the preview, which unmounts when the file or thread changes. */
const savedPositions = new Map<string, { readonly index: number; readonly viewOffset: number }>();

interface ChunkItem {
  readonly index: number;
  readonly start: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly chunk: MarkdownChunk;
}

/** Renders Markdown pieces in a virtualized list; task offsets are file offsets. */
export function ChunkedMarkdown(props: {
  readonly chunks: readonly MarkdownChunk[];
  /** Link definitions from the whole file, so references resolve across pieces. */
  readonly definitions: string;
  /** Shows a spinner after the last chunk while more of the file streams in. */
  readonly loading?: boolean;
  readonly cwd: string;
  readonly relativePath: string;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceMutationId: string | null;
  readonly documentNavigation?: MarkdownDocumentNavigation | undefined;
  readonly revealFragment?: string | null | undefined;
  readonly restoreScrollPosition?: FileScrollPosition | null | undefined;
  readonly navigationSource?: "push" | "history" | undefined;
  readonly revealRequestId?: number | undefined;
  readonly scrollPositionReaderRef?:
    | RefObject<(() => FileScrollPosition | null) | null>
    | undefined;
  readonly commenting?: MarkdownCommentingTarget | undefined;
  readonly onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  readonly onTaskListChange?:
    | ((input: { readonly markerOffset: number; readonly checked: boolean }) => void)
    | undefined;
}) {
  const {
    chunks,
    commenting,
    documentNavigation,
    navigationSource,
    onTaskListChange,
    restoreScrollPosition,
    revealFragment,
    revealRequestId,
    scrollPositionReaderRef,
  } = props;
  const removeReviewComment = useComposerDraftStore((store) => store.removeReviewComment);
  const reviewComments = useComposerDraftStore((store) =>
    commenting
      ? (store.getComposerDraft(commenting.composerDraftTarget)?.reviewComments ??
        EMPTY_REVIEW_COMMENTS)
      : EMPTY_REVIEW_COMMENTS,
  );
  const fileComments = commenting
    ? reviewComments.filter((comment) => comment.sectionId === `file:${props.relativePath}`)
    : EMPTY_REVIEW_COMMENTS;
  const items: ChunkItem[] = [];
  let start = 0;
  let lines = 0;
  for (const [index, chunk] of chunks.entries()) {
    const startLine = lines + 1;
    const endLine = lines + Math.max(1, chunk.lines);
    items.push({ index, start, startLine, endLine, chunk });
    lines += chunk.lines;
    start += chunk.text.length + 1;
  }
  const fullText = chunks.map((chunk) => chunk.text).join("\n");
  const selectionChunks = items.map((item) => ({
    text: item.chunk.text,
    startLine: item.startLine,
    endLine: item.endLine,
  }));
  const containerRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<LegendListRef | null>(null);
  const handledNavigationRef = useRef<string | null>(null);
  const positionKey = JSON.stringify([
    props.threadRef.environmentId,
    props.threadRef.threadId,
    props.cwd,
    props.relativePath,
  ]);
  const anchorTarget = revealFragment ? findMarkdownAnchorTarget(chunks, revealFragment) : null;
  const saved = savedPositions.get(positionKey);
  const initialTarget =
    navigationSource === "history" && restoreScrollPosition?.kind === "chunked"
      ? { index: restoreScrollPosition.index, viewOffset: restoreScrollPosition.viewOffset }
      : anchorTarget !== null
        ? { index: anchorTarget.chunkIndex, viewOffset: 0 }
        : navigationSource === "push"
          ? undefined
          : saved;
  // The list applies its initial index once, so wait for the target chunk to stream in.
  const awaitingTarget =
    props.loading && initialTarget !== undefined && initialTarget.index >= items.length;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes live virtualized reading position to the parent panel for history snapshots
  useEffect(() => {
    if (!scrollPositionReaderRef) return;
    scrollPositionReaderRef.current = () => {
      const list = listRef.current?.getState();
      if (!list) return null;
      return {
        kind: "chunked",
        index: list.start,
        viewOffset: list.positionAtIndex(list.start) - list.scroll,
      };
    };
    return () => {
      scrollPositionReaderRef.current = null;
    };
  }, [scrollPositionReaderRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- executes imperative virtualized scroll for fragment jumps and history restoration
  useEffect(() => {
    if (awaitingTarget) return;
    if (!navigationSource && !revealFragment && !restoreScrollPosition) return;
    const requestKey = JSON.stringify([
      positionKey,
      revealRequestId ?? 0,
      navigationSource ?? "",
      revealFragment ?? "",
      restoreScrollPosition ?? null,
    ]);
    if (handledNavigationRef.current === requestKey) return;

    if (navigationSource === "history" && restoreScrollPosition?.kind === "chunked") {
      if (props.loading && restoreScrollPosition.index >= items.length) return;
      handledNavigationRef.current = requestKey;
      const targetIndex = Math.min(restoreScrollPosition.index, Math.max(items.length - 1, 0));
      void listRef.current?.scrollToIndex({
        index: targetIndex,
        viewPosition: 0,
        viewOffset: restoreScrollPosition.viewOffset,
        animated: false,
      });
      return;
    }

    if (revealFragment) {
      const target = findMarkdownAnchorTarget(chunks, revealFragment);
      if (props.loading && target === null) return;
      handledNavigationRef.current = requestKey;

      let cancelled = false;
      let frameId: number | null = null;
      const scrollToAnchorNode = (): boolean => {
        const container = containerRef.current;
        if (!container) return false;
        if (target !== null) {
          const chunkEl = container.querySelector<HTMLElement>(
            `[data-markdown-chunk-index="${target.chunkIndex}"]`,
          );
          if (!chunkEl) return false;
          const heading =
            findMarkdownFragmentInContainer(chunkEl, target.chunkSlug) ??
            findMarkdownFragmentInContainer(chunkEl, revealFragment);
          if (!heading) return false;
          heading.scrollIntoView({ block: "start" });
          return true;
        }
        const fallback = findMarkdownFragmentInContainer(container, revealFragment);
        if (!fallback) return false;
        fallback.scrollIntoView({ block: "start" });
        return true;
      };

      const retryFind = (remainingFrames: number) => {
        if (cancelled || remainingFrames <= 0) return;
        frameId = requestAnimationFrame(() => {
          frameId = null;
          if (cancelled) return;
          if (!scrollToAnchorNode()) {
            retryFind(remainingFrames - 1);
          }
        });
      };

      if (!scrollToAnchorNode()) {
        if (target !== null && listRef.current) {
          void listRef.current
            .scrollToIndex({
              index: Math.min(target.chunkIndex, Math.max(items.length - 1, 0)),
              viewPosition: 0,
              animated: false,
            })
            .then(() => {
              if (!cancelled && !scrollToAnchorNode()) {
                retryFind(FRAGMENT_SCROLL_MAX_FRAMES);
              }
            });
        } else {
          retryFind(FRAGMENT_SCROLL_MAX_FRAMES);
        }
      }

      return () => {
        cancelled = true;
        if (frameId !== null) cancelAnimationFrame(frameId);
      };
    }

    if (navigationSource === "push") {
      handledNavigationRef.current = requestKey;
      void listRef.current?.scrollToOffset({ offset: 0, animated: false });
    }
  }, [
    awaitingTarget,
    chunks,
    items.length,
    navigationSource,
    positionKey,
    props.loading,
    restoreScrollPosition,
    revealFragment,
    revealRequestId,
  ]);

  const spinner = (
    <div className="flex justify-center py-4">
      <Spinner size="md" tone="muted" />
    </div>
  );
  if (awaitingTarget) return spinner;
  return (
    <div
      ref={containerRef}
      // Clicking the text focuses the preview, so Select All stays inside it.
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col outline-none"
      onKeyDown={props.onKeyDown}
      onCopy={(event) => {
        // Select All only reaches rendered pieces; copying all of it copies the whole file.
        const list = event.currentTarget.firstElementChild;
        if (!list || !window.getSelection()?.containsNode(list)) return;
        event.preventDefault();
        event.clipboardData.setData("text/plain", chunks.map((chunk) => chunk.text).join("\n"));
      }}
    >
      <LegendList<ChunkItem>
        // The panel keeps this mounted across threads; the initial index only applies on mount.
        key={positionKey}
        ref={listRef}
        data={items}
        {...(initialTarget && {
          initialScrollIndex: {
            index: Math.min(initialTarget.index, Math.max(items.length - 1, 0)),
            viewOffset: initialTarget.viewOffset,
          },
        })}
        onScroll={() => {
          const list = listRef.current?.getState();
          if (!list) return;
          savedPositions.delete(positionKey);
          savedPositions.set(positionKey, {
            index: list.start,
            viewOffset: list.positionAtIndex(list.start) - list.scroll,
          });
          if (savedPositions.size > MAX_SAVED_POSITIONS) {
            savedPositions.delete(savedPositions.keys().next().value!);
          }
        }}
        extraData={`${props.definitions}:${fileComments.map((c) => `${c.id}:${c.text}`).join("|")}`}
        keyExtractor={(item) => String(item.index)}
        estimatedItemSize={(lines / Math.max(items.length, 1)) * ESTIMATED_LINE_PX}
        drawDistance={800}
        recycleItems={false}
        className="h-full scrollbar-gutter-both"
        contentContainerClassName="py-5"
        ListFooterComponent={props.loading ? spinner : null}
        renderItem={({ item }) => {
          const isLastChunk = item.index === items.length - 1;
          const chunkComments = fileComments.filter((comment) => {
            const anchorLine = Math.max(1, comment.endIndex + 1);
            return (
              (anchorLine >= item.startLine && anchorLine <= item.endLine) ||
              (isLastChunk && anchorLine > item.endLine)
            );
          });
          return (
            <div className="pb-5" data-markdown-chunk-index={item.index}>
              {item.chunk.text.length > LARGE_MARKDOWN_CHUNK_MAX_CHARS ? (
                // One block this long (a huge fence or HTML block) is too slow to parse.
                <pre className="mx-auto max-w-4xl overflow-x-auto px-6 font-mono text-xs whitespace-pre">
                  {item.chunk.text}
                </pre>
              ) : (
                <FileMarkdownPreview
                  text={withMarkdownDefinitions(item.chunk.text, props.definitions)}
                  cwd={props.cwd}
                  relativePath={props.relativePath}
                  threadRef={props.threadRef}
                  workspaceMutationId={props.workspaceMutationId}
                  className="mx-auto max-w-4xl px-6"
                  documentNavigation={documentNavigation}
                  onTaskListChange={
                    onTaskListChange &&
                    ((input) =>
                      onTaskListChange({
                        markerOffset: item.start + input.markerOffset,
                        checked: input.checked,
                      }))
                  }
                />
              )}
              {commenting && chunkComments.length > 0 ? (
                <div className="mx-auto mt-3 max-w-4xl space-y-1.5 px-6">
                  {chunkComments.map((comment) => (
                    <div
                      key={comment.id}
                      className="overflow-hidden rounded-lg border border-border/50"
                    >
                      <DiffCommentAnnotation
                        kind="comment"
                        rangeLabel={comment.rangeLabel}
                        text={comment.text}
                        onCancel={() =>
                          removeReviewComment(commenting.composerDraftTarget, comment.id)
                        }
                        onComment={() => {}}
                        onDelete={() =>
                          removeReviewComment(commenting.composerDraftTarget, comment.id)
                        }
                      />
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        }}
      />
      {commenting ? (
        <MarkdownSelectionCommentLayer
          containerRef={containerRef}
          relativePath={props.relativePath}
          fullText={fullText}
          chunks={selectionChunks}
          commenting={commenting}
        />
      ) : null}
    </div>
  );
}
