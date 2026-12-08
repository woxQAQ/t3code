import type { ScopedThreadRef } from "@t3tools/contracts";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import type { Nodes } from "hast";
import { useEffect, useRef, type MouseEvent as ReactMouseEvent, type RefObject } from "react";

import type { MarkdownDocumentNavigation } from "~/components/ChatMarkdown";
import {
  findMarkdownFragmentInContainer,
  normalizeMarkdownFragmentId,
} from "~/components/chat/markdownFragments";
import { DiffCommentAnnotation } from "~/components/diffs/DiffCommentAnnotation";
import { Spinner } from "~/components/ui/spinner";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useClientSettings } from "~/hooks/useSettings";
import { type MarkdownExtensions, wordsHast } from "~/markdown/wordsHast";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import type { FileScrollPosition } from "~/rightPanelStore";
import { FileMarkdownPreview } from "./FileMarkdownPreview";
import { findMarkdownAnchorTarget } from "./markdownAnchors";
import {
  MarkdownSelectionCommentLayer,
  type MarkdownCommentingTarget,
} from "./MarkdownSelectionCommentLayer";
import { RenderedMarkdownFind } from "./RenderedMarkdownFind";
import { selectRenderedContentOnSelectAll } from "./fileSurfaceChrome";
import { createPositionMemory, previewPositionKey } from "./previewPosition";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { THREAD_FIND_BLOCK_TAGS } from "@t3tools/shared/threadFindBlockTags";
import {
  buildMarkdownFootnotesSection,
  findFootnoteRefChunkIndex,
  joinMarkdownChunks,
  LARGE_MARKDOWN_CHUNK_MAX_CHARS,
  type MarkdownChunk,
  type MarkdownFootnotes,
  type MarkdownFootnotesSection,
  prepareMarkdownChunk,
} from "@t3tools/shared/markdownChunks";

const EMPTY_REVIEW_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];

const ESTIMATED_LINE_PX = 24;
const FRAGMENT_SCROLL_MAX_FRAMES = 30;
const FOOTNOTE_TARGET_ID = /^fn-\d+$/;
const FOOTNOTE_REF_ID = /^fnref-(\d+)(?:-(\d+))?$/;

const CHUNK_FOOTNOTES_OMIT: MarkdownExtensions = { footnotes: "omit" };
const CHUNK_FOOTNOTES_OMIT_SEEDED: MarkdownExtensions = { footnotes: "omit-seeded" };
const CHUNK_FOOTNOTES_ONLY: MarkdownExtensions = { footnotes: "only" };

const NO_EXTENSIONS: MarkdownExtensions = {};

/**
 * The text ChatMarkdown shows for `markdown`, one line per block, as find reads it from the DOM.
 * Chips and labels that components add are missing; a mounted piece's own count corrects that.
 */
function renderedMarkdownText(markdown: string, math: boolean, extensions = NO_EXTENSIONS): string {
  const blocks: string[] = [];
  let text = "";
  const flush = () => {
    if (text) blocks.push(text);
    text = "";
  };
  const visit = (node: Nodes, inPre: boolean) => {
    if (node.type === "text") {
      text += inPre ? node.value : node.value.replace(/\r?\n/g, " ");
      return;
    }
    if (node.type !== "element" && node.type !== "root") return;
    const tag = node.type === "element" ? node.tagName : "";
    if (tag === "svg") return;
    const block = THREAD_FIND_BLOCK_TAGS.has(tag);
    if (block) flush();
    for (const child of node.children) visit(child, inPre || tag === "pre");
    if (block) flush();
  };
  visit(
    wordsHast(markdown, { math, breaks: false, escapeHtml: false, insights: false, extensions }),
    false,
  );
  flush();
  return blocks.join("\n");
}

// A piece's shown text for find, parsed once. Splitting a file again makes new chunk and
// footnote objects, so entries for old text are dropped with them.
const findTextByPiece = new WeakMap<object, string>();

const savedPositions = createPositionMemory<{
  readonly index: number;
  readonly viewOffset: number;
}>();

type ChunkItem =
  | {
      readonly kind: "chunk";
      readonly index: number;
      readonly start: number;
      readonly startLine: number;
      readonly endLine: number;
      readonly chunk: MarkdownChunk;
    }
  | {
      readonly kind: "footnotes";
      readonly index: number;
      readonly section: MarkdownFootnotesSection;
    };

function findScopedFragmentTarget(
  container: HTMLElement,
  normalizedId: string,
): HTMLElement | null {
  for (const element of container.querySelectorAll<HTMLElement>("[id]")) {
    if (normalizeMarkdownFragmentId(element.id) === normalizedId) return element;
  }
  return null;
}

/** Renders Markdown pieces in a virtualized list; task offsets are file offsets. */
export function ChunkedMarkdown(props: {
  readonly chunks: readonly MarkdownChunk[];
  /** Link definitions from the whole file, so references resolve across pieces. */
  readonly definitions: string;
  /** Document-wide footnote metadata so references and definitions resolve across pieces. */
  readonly footnotes?: MarkdownFootnotes | undefined;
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
    items.push({ kind: "chunk", index, start, startLine, endLine, chunk });
    lines += chunk.lines;
    start += chunk.text.length + 1;
  }
  const fullText = chunks.map((chunk) => chunk.text).join("\n");
  const selectionChunks = items
    .filter((item): item is Extract<ChunkItem, { kind: "chunk" }> => item.kind === "chunk")
    .map((item) => ({
      text: item.chunk.text,
      startLine: item.startLine,
      endLine: item.endLine,
    }));
  const footnotesSection = buildMarkdownFootnotesSection(props.definitions, props.footnotes);
  const footnotesItemIndex = footnotesSection !== null ? items.length : null;
  if (footnotesSection !== null) {
    items.push({ kind: "footnotes", index: items.length, section: footnotesSection });
  }
  const containerRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<LegendListRef | null>(null);
  const handledNavigationRef = useRef<string | null>(null);
  const math = useClientSettings((settings) => settings.mathRenderingEnabled);
  const positionKey = previewPositionKey(
    props.threadRef.environmentId,
    props.threadRef.threadId,
    props.cwd,
    props.relativePath,
  );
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

  // Mirrors what renderItem shows for the piece.
  const findText = (row: number) => {
    const item = items[row];
    const piece = item?.kind === "footnotes" ? props.footnotes : item?.chunk;
    if (!item || !piece) return "";
    let text = findTextByPiece.get(piece);
    if (text !== undefined) return text;
    if (item.kind === "footnotes") {
      text = renderedMarkdownText(item.section.text, math, CHUNK_FOOTNOTES_ONLY);
    } else if (item.chunk.text.length > LARGE_MARKDOWN_CHUNK_MAX_CHARS) {
      text = item.chunk.text;
    } else {
      const prepared = prepareMarkdownChunk(
        item.chunk.text,
        item.index,
        props.definitions,
        props.footnotes,
      );
      text = renderedMarkdownText(
        maskMarkdownFrontmatter(prepared.text),
        math,
        prepared.footnotesMode === "omit-seeded"
          ? CHUNK_FOOTNOTES_OMIT_SEEDED
          : prepared.footnotesMode === "omit"
            ? CHUNK_FOOTNOTES_OMIT
            : undefined,
      );
    }
    findTextByPiece.set(piece, text);
    return text;
  };

  const handleFragmentClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    // Without shared footnotes each piece keeps its own section, which ChatMarkdown resolves.
    if (
      !props.footnotes ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!anchor) return;
    const href = anchor.getAttribute("href");
    if (!href) return;
    const container = containerRef.current;
    if (!container) return;

    const normalizedId = normalizeMarkdownFragmentId(href);
    const isFootnoteTarget = FOOTNOTE_TARGET_ID.test(normalizedId);
    const refMatch = isFootnoteTarget ? null : FOOTNOTE_REF_ID.exec(normalizedId);
    if (!isFootnoteTarget && !refMatch) return;

    const local = findScopedFragmentTarget(container, normalizedId);
    if (local) {
      event.preventDefault();
      event.stopPropagation();
      local.scrollIntoView({ block: "start" });
      return;
    }

    let targetIndex: number | null = null;
    if (isFootnoteTarget) {
      targetIndex = footnotesItemIndex;
    } else if (refMatch) {
      const fnNumber = Number(refMatch[1]);
      const occurrence = refMatch[2] ? Number(refMatch[2]) : 1;
      targetIndex = findFootnoteRefChunkIndex(props.footnotes, fnNumber, occurrence);
    }
    if (targetIndex === null || !listRef.current) return;

    event.preventDefault();
    event.stopPropagation();
    void listRef.current
      .scrollToIndex({ index: targetIndex, viewPosition: 0, animated: false })
      .then(() => {
        const mounted = containerRef.current
          ? findScopedFragmentTarget(containerRef.current, normalizedId)
          : null;
        mounted?.scrollIntoView({ block: "start" });
      });
  };

  // Rows re-render only when this changes; a new workspace revision re-mints their images.
  const extraData = `${props.workspaceMutationId ?? ""}\0${
    props.footnotes
      ? `${props.definitions}\0${props.footnotes.stubs}\0${props.footnotes.definitions}\0${props.footnotes.chunkRefs.map((refs) => refs.join(",")).join("|")}`
      : props.definitions
  }\0${fileComments.map((c) => `${c.id}:${c.text}`).join("|")}`;

  const list = (
    <div
      ref={containerRef}
      // Clicking the text focuses the preview, so Select All stays inside it.
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col outline-none"
      onClickCapture={handleFragmentClickCapture}
      onKeyDown={selectRenderedContentOnSelectAll}
      onCopy={(event) => {
        // Select All only reaches rendered pieces; copying all of it copies the whole file.
        const list = event.currentTarget.firstElementChild;
        const selection = window.getSelection();
        if (!list || !selection?.rangeCount) return;
        // Chromium's containsNode says false for a list selected through its parent's children.
        const range = selection.getRangeAt(0);
        const listRange = document.createRange();
        listRange.selectNode(list);
        if (
          range.compareBoundaryPoints(Range.START_TO_START, listRange) > 0 ||
          range.compareBoundaryPoints(Range.END_TO_END, listRange) < 0
        ) {
          return;
        }
        event.preventDefault();
        // A rendered piece's own handler already wrote just its part.
        event.clipboardData.clearData();
        event.clipboardData.setData("text/plain", joinMarkdownChunks(chunks));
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
          savedPositions.set(positionKey, {
            index: list.start,
            viewOffset: list.positionAtIndex(list.start) - list.scroll,
          });
        }}
        extraData={extraData}
        keyExtractor={(item) => (item.kind === "footnotes" ? "footnotes" : String(item.index))}
        estimatedItemSize={(lines / Math.max(items.length, 1)) * ESTIMATED_LINE_PX}
        drawDistance={800}
        recycleItems={false}
        className="h-full scrollbar-gutter-both"
        contentContainerClassName="py-5"
        ListFooterComponent={props.loading ? spinner : null}
        renderItem={({ item }) => {
          if (item.kind === "footnotes") {
            return (
              <div className="pb-5" data-markdown-find-row={item.index}>
                <FileMarkdownPreview
                  text={item.section.text}
                  cwd={props.cwd}
                  relativePath={props.relativePath}
                  threadRef={props.threadRef}
                  workspaceMutationId={props.workspaceMutationId}
                  className="mx-auto max-w-4xl px-6"
                  documentNavigation={documentNavigation}
                  extensions={CHUNK_FOOTNOTES_ONLY}
                  onTaskListChange={
                    onTaskListChange &&
                    ((input) => {
                      const markerOffset = item.section.fileOffset(input.markerOffset);
                      if (markerOffset !== null) {
                        onTaskListChange({ markerOffset, checked: input.checked });
                      }
                    })
                  }
                />
              </div>
            );
          }
          const isLastChunk = item.index === chunks.length - 1;
          const chunkComments = fileComments.filter((comment) => {
            const anchorLine = Math.max(1, comment.endIndex + 1);
            return (
              (anchorLine >= item.startLine && anchorLine <= item.endLine) ||
              (isLastChunk && anchorLine > item.endLine)
            );
          });
          const commentsNode =
            commenting && chunkComments.length > 0 ? (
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
            ) : null;
          if (item.chunk.text.length > LARGE_MARKDOWN_CHUNK_MAX_CHARS) {
            return (
              <div
                className="pb-5"
                data-markdown-find-row={item.index}
                data-markdown-chunk-index={item.index}
              >
                {/* One block this long (a huge fence or HTML block) is too slow to parse. */}
                <pre className="mx-auto max-w-4xl overflow-x-auto px-6 font-mono text-xs whitespace-pre">
                  {item.chunk.text}
                </pre>
                {commentsNode}
              </div>
            );
          }
          const prepared = prepareMarkdownChunk(
            item.chunk.text,
            item.index,
            props.definitions,
            props.footnotes,
          );
          const extensions =
            prepared.footnotesMode === "omit-seeded"
              ? CHUNK_FOOTNOTES_OMIT_SEEDED
              : prepared.footnotesMode === "omit"
                ? CHUNK_FOOTNOTES_OMIT
                : undefined;
          return (
            <div
              className="pb-5"
              data-markdown-find-row={item.index}
              data-markdown-chunk-index={item.index}
            >
              <FileMarkdownPreview
                text={prepared.text}
                cwd={props.cwd}
                relativePath={props.relativePath}
                threadRef={props.threadRef}
                workspaceMutationId={props.workspaceMutationId}
                className="mx-auto max-w-4xl px-6"
                documentNavigation={documentNavigation}
                extensions={extensions}
                onTaskListChange={
                  onTaskListChange &&
                  ((input) =>
                    onTaskListChange({
                      markerOffset: item.start + input.markerOffset - prepared.offsetShift,
                      checked: input.checked,
                    }))
                }
              />
              {commentsNode}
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

  return (
    <RenderedMarkdownFind
      fileKey={positionKey}
      content={chunks}
      rowCount={items.length}
      rowText={findText}
      loading={props.loading === true}
      showRow={(row) =>
        listRef.current?.scrollToIndex({ index: row, viewPosition: 0, animated: false })
      }
    >
      {list}
    </RenderedMarkdownFind>
  );
}
