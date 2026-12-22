import type {
  CodeViewItem,
  File as FileInstance,
  FileDiff,
  PostRenderPhase,
  SelectedLineRange,
} from "@pierre/diffs";
import type { FileOptions } from "@pierre/diffs/react";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { type ClipboardEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";

import { DiffCommentAnnotation } from "~/components/diffs/DiffCommentAnnotation";
import { StyledDiffCodeView } from "~/components/diffs/StyledDiffCodeView";
import {
  LspCodeSurfaceController,
  type LspCodeNavigationTarget,
} from "~/components/lsp/useLspCodeSurface";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useClientSettings } from "~/hooks/useSettings";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { fnv1a32, useDiffThemeName } from "~/lib/diffRendering";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { buildFileReviewComment, type ReviewCommentContext } from "~/reviewCommentContext";

import {
  type FileCommentAnnotationEntry,
  type FileCommentAnnotationGroup,
  type FileCommentLineAnnotation,
  formatFileCommentRange,
  nextFileCommentId,
  normalizeFileCommentRange,
} from "./fileCommentAnnotations";
import { FILE_LINK_REVEAL_UNSAFE_CSS, isScopedSelectAllEvent } from "./fileSurfaceChrome";
import {
  type FileSelectionPlacement,
  type FileLineSelectionRange,
  FileSelectionToolbar,
  type ResolvedFileSelection,
  resolveMountedLineSelectionPlacement,
  resolveVisibleSelectionPlacement,
} from "./FileSelectionToolbar";
import { SourceSelection } from "./sourceSelection";

export interface ReadOnlySourceQuoteSelection {
  readonly startLine: number;
  readonly endLine: number;
  readonly contents: string;
}

function isEditableElement(node: EventTarget) {
  return (
    isElementOfAnyWindow(node) &&
    (node.matches("input, textarea") || (node as HTMLElement).isContentEditable)
  );
}

function isEditableTarget(event: Event) {
  return event.composedPath().some(isEditableElement);
}

function isEditableOrSearchTarget(event: Event) {
  return event
    .composedPath()
    .some(
      (node) =>
        isEditableElement(node) ||
        (isElementOfAnyWindow(node) && node.matches("[data-search-panel]")),
    );
}

// The diff surface fades a file in as it mounts; a preview appears at once, as the editable view does.
const READ_ONLY_SOURCE_UNSAFE_CSS = `${FILE_LINK_REVEAL_UNSAFE_CSS}
[data-file] {
  transition: none;
}
`;

const EMPTY_REVIEW_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];

export interface SourcePreviewCommentingTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId | null | undefined;
  readonly filePath: string;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
}

function appendFileAnnotationEntry(
  annotations: ReadonlyArray<FileCommentLineAnnotation>,
  entry: FileCommentAnnotationEntry,
): FileCommentLineAnnotation[] {
  const index = annotations.findIndex((annotation) => annotation.lineNumber === entry.endLine);
  if (index < 0) {
    return [
      ...annotations,
      {
        lineNumber: entry.endLine,
        metadata: { entries: [entry] },
      },
    ];
  }
  return annotations.map((annotation, idx) =>
    idx === index
      ? {
          ...annotation,
          metadata: { entries: [...annotation.metadata.entries, entry] },
        }
      : annotation,
  );
}

export default function ReadOnlySourcePreview(props: {
  readonly name: string;
  readonly text: string;
  readonly cacheKey?: string;
  readonly onPostRender?: FileOptions<unknown, undefined>["onPostRender"];
  /** A preview's own wrap toggle; omitted follows the word wrap setting. */
  readonly wordWrap?: boolean;
  /** Files with more lines than this render without highlighting; omitted keeps Pierre's limit. */
  readonly tokenizeMaxLength?: number;
  readonly commenting?: SourcePreviewCommentingTarget | undefined;
  readonly onQuoteSelection?: (selection: ReadOnlySourceQuoteSelection) => void;
  readonly lsp?: {
    readonly environmentId: EnvironmentId;
    readonly cwd: string;
    readonly relativePath: string;
    readonly enabled: boolean;
    readonly onNavigateLocation?: ((target: LspCodeNavigationTarget) => void) | undefined;
  };
}) {
  const resolvedTheme = useRenderedAppearance();
  const messages = useMessages();
  const diffThemeName = useDiffThemeName(resolvedTheme);
  const defaultWordWrap = useClientSettings((settings) => settings.wordWrap);
  const wordWrap = props.wordWrap ?? defaultWordWrap;
  const { text, onPostRender, onQuoteSelection, commenting } = props;
  const wrapper = useRef<HTMLDivElement>(null);
  const [scrollContainer, setScrollContainer] = useState<HTMLElement | null>(null);
  const [selection] = useState(() => new SourceSelection());
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const removeReviewComment = useComposerDraftStore((store) => store.removeReviewComment);
  const reviewComments = useComposerDraftStore((store) =>
    commenting
      ? (store.getComposerDraft(commenting.composerDraftTarget)?.reviewComments ??
        EMPTY_REVIEW_COMMENTS)
      : EMPTY_REVIEW_COMMENTS,
  );
  const [selectedLines, setSelectedLines] = useState<{
    id: string;
    range: SelectedLineRange;
  } | null>(null);
  const [draft, setDraft] = useState<{
    id: string;
    startLine: number;
    endLine: number;
  } | null>(null);
  const [draftText, setDraftText] = useState("");
  // CodeView only re-renders a reused item when its version changes; bump it as streaming or
  // refreshed files update text without remounting and losing scroll position.
  const [sourceRevision, setSourceRevision] = useState({
    text: props.text,
    cacheKey: props.cacheKey,
    version: 0,
  });
  if (sourceRevision.text !== props.text || sourceRevision.cacheKey !== props.cacheKey) {
    setSourceRevision({
      text: props.text,
      cacheKey: props.cacheKey,
      version: sourceRevision.version + 1,
    });
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the document's selection, which only it reports
  useEffect(() => {
    const root = () => wrapper.current?.querySelector("diffs-container")?.shadowRoot;
    const sync = () => {
      const shadowRoot = root();
      if (shadowRoot) selection.sync(shadowRoot, text);
    };
    // A drag that autoscrolls is usually released outside the preview.
    const release = () => {
      const shadowRoot = root();
      if (shadowRoot) selection.release(shadowRoot, text);
    };
    // The preview's own document: a thread pop-out is another one.
    const doc = wrapper.current?.ownerDocument ?? document;
    const view = doc.defaultView ?? window;
    doc.addEventListener("selectionchange", sync);
    view.addEventListener("pointerup", release, true);
    view.addEventListener("pointercancel", release, true);
    return () => {
      doc.removeEventListener("selectionchange", sync);
      view.removeEventListener("pointerup", release, true);
      view.removeEventListener("pointercancel", release, true);
    };
  }, [selection, text]);
  const copySelection = (event: ClipboardEvent<HTMLDivElement>) => {
    if (isEditableOrSearchTarget(event.nativeEvent)) return;
    const root =
      (isElementOfAnyWindow(event.target)
        ? event.target.closest("diffs-container")?.shadowRoot
        : undefined) ?? wrapper.current?.querySelector("diffs-container")?.shadowRoot;
    const copied = root ? selection.copy(root, text) : undefined;
    if (copied === undefined) return;
    event.clipboardData.setData("text/plain", copied);
    event.preventDefault();
  };
  const selectAllSource = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!isScopedSelectAllEvent(event) || isEditableTarget(event.nativeEvent)) return;
    event.preventDefault();
    const root = wrapper.current?.querySelector("diffs-container")?.shadowRoot;
    const pre = root?.querySelector("pre");
    if (!root || !pre || pre.childNodes.length === 0) return;
    root.ownerDocument.getSelection()?.selectAllChildren(pre);
    selection.sync(root, text);
  };
  const drawSelection = (
    node: HTMLElement,
    instance:
      | FileInstance<FileCommentAnnotationGroup, undefined>
      | FileDiff<FileCommentAnnotationGroup, undefined>,
    phase: PostRenderPhase,
  ) => {
    if (phase !== "unmount" && node.shadowRoot) selection.render(node.shadowRoot, text);
    if (onPostRender && "file" in instance) {
      return onPostRender(node, instance as unknown as FileInstance<unknown, undefined>, phase);
    }
  };

  const beginComment = (range: SelectedLineRange | null) => {
    if (!commenting) return;
    if (!range) {
      if (draft !== null && draftText.trim().length === 0) {
        setDraft(null);
        setDraftText("");
        setSelectedLines(null);
      }
      return;
    }
    const { startLine, endLine } = normalizeFileCommentRange(range);
    if (draft !== null && draft.startLine === startLine && draft.endLine === endLine) {
      return;
    }
    const id = draft?.id ?? nextFileCommentId();
    if (draft === null) setDraftText("");
    setSelectedLines({ id: "source", range: { start: startLine, end: endLine } });
    setDraft({ id, startLine, endLine });
  };

  const removeEntry = (entryId: string) => {
    setSelectedLines(null);
    if (draft?.id === entryId) {
      setDraft(null);
      setDraftText("");
    } else if (commenting) {
      removeReviewComment(commenting.composerDraftTarget, entryId);
    }
  };

  const submitEntry = (entryId: string, commentText: string) => {
    if (!commenting || !draft || draft.id !== entryId) return;
    addReviewComment(
      commenting.composerDraftTarget,
      buildFileReviewComment({
        id: draft.id,
        filePath: commenting.filePath,
        startLine: draft.startLine,
        endLine: draft.endLine,
        text: commentText,
        contents: text,
      }),
    );
    setSelectedLines(null);
    setDraft(null);
    setDraftText("");
  };

  const persistedAnnotations = commenting
    ? reviewComments
        .filter((comment) => comment.sectionId === `file:${commenting.filePath}`)
        .reduce<FileCommentLineAnnotation[]>((acc, comment) => {
          const startLine = Math.max(1, comment.startIndex + 1);
          const endLine = Math.max(startLine, comment.endIndex + 1);
          return appendFileAnnotationEntry(acc, {
            id: comment.id,
            kind: "comment",
            startLine,
            endLine,
            text: comment.text,
          });
        }, [])
    : [];
  const annotations = draft
    ? appendFileAnnotationEntry(persistedAnnotations, {
        id: draft.id,
        kind: "draft",
        startLine: draft.startLine,
        endLine: draft.endLine,
        text: draftText,
      })
    : persistedAnnotations;
  const annotationsHash = annotations
    .flatMap((annotation) =>
      annotation.metadata.entries.map(
        (entry) => `${entry.id}:${entry.kind}:${entry.startLine}-${entry.endLine}:${entry.text}`,
      ),
    )
    .join("|");

  const items: CodeViewItem<FileCommentAnnotationGroup>[] = [
    {
      id: "source",
      type: "file",
      version: fnv1a32(`${sourceRevision.version}:${annotationsHash}`),
      ...(commenting ? { annotations } : {}),
      file: {
        name: props.name,
        contents: props.text,
        ...(props.cacheKey ? { cacheKey: props.cacheKey } : {}),
      },
    },
  ];
  const resolveQuoteSelection = (): ResolvedFileSelection | null => {
    if (!scrollContainer) return null;
    const shadowRoot = scrollContainer.querySelector("diffs-container")?.shadowRoot;
    if (!shadowRoot) return null;
    const range = selection.selectedLineRange(shadowRoot, text);
    if (!range) return null;
    const bounds = scrollContainer.getBoundingClientRect();
    let placement: FileSelectionPlacement | null = null;
    const browserSelection = scrollContainer.ownerDocument.defaultView?.getSelection();
    let composedRange: StaticRange | undefined;
    try {
      composedRange = browserSelection?.getComposedRanges({ shadowRoots: [shadowRoot] })[0];
    } catch {
      composedRange = undefined;
    }
    if (
      composedRange &&
      shadowRoot.contains(composedRange.startContainer) &&
      shadowRoot.contains(composedRange.endContainer)
    ) {
      const domRange = scrollContainer.ownerDocument.createRange();
      try {
        domRange.setStart(composedRange.startContainer, composedRange.startOffset);
        domRange.setEnd(composedRange.endContainer, composedRange.endOffset);
        placement = resolveVisibleSelectionPlacement(bounds, Array.from(domRange.getClientRects()));
      } catch {
        placement = null;
      }
    }
    const resolvedPlacement =
      placement ?? resolveMountedLineSelectionPlacement(shadowRoot, bounds, range);
    return resolvedPlacement ? { range, placement: resolvedPlacement } : null;
  };
  return (
    <div
      ref={wrapper}
      className={commenting ? "flex min-h-0 flex-1" : "contents"}
      aria-keyshortcuts="Space Shift+Space"
      onCopy={copySelection}
      onKeyDown={selectAllSource}
      onPointerDown={(event) => {
        if (
          isElementOfAnyWindow(event.target) &&
          (event.target.closest("[data-search-panel]") ||
            event.target.closest("[data-diff-comment-annotation]"))
        ) {
          return;
        }
        selection.press(event.button !== 0 || event.shiftKey);
      }}
      // Scrolling unmounts rows, and a selection made in the same task has not been reported yet.
      onScrollCapture={(event) => {
        const root = event.currentTarget.querySelector("diffs-container")?.shadowRoot;
        if (root) selection.sync(root, text);
      }}
    >
      <StyledDiffCodeView<FileCommentAnnotationGroup>
        containerRef={setScrollContainer}
        // Not keyed on the text: a file that grows or finishes downloading keeps its scroll position.
        key={`${props.name}:${resolvedTheme}`}
        className="file-preview-virtualizer min-h-0 flex-1 overflow-auto"
        items={items}
        {...(commenting
          ? {
              selectedLines,
              onSelectedLinesChange: setSelectedLines,
            }
          : {})}
        unsafeCSSExtra={READ_ONLY_SOURCE_UNSAFE_CSS}
        options={{
          disableFileHeader: true,
          ...(commenting
            ? {
                enableGutterUtility: draft === null,
                enableLineSelection: true,
                onGutterUtilityClick: (range) => beginComment(range),
                onLineSelectionEnd: (range) => beginComment(range),
              }
            : {}),
          overflow: wordWrap ? "wrap" : "scroll",
          theme: diffThemeName,
          preferredHighlighter: PREFERRED_HIGHLIGHTER,
          ...(props.tokenizeMaxLength === undefined
            ? {}
            : { tokenizeMaxLength: props.tokenizeMaxLength }),
          themeType: resolvedTheme,
          onPostRender: drawSelection,
        }}
        {...(commenting
          ? {
              renderAnnotation: (...[annotation]) => {
                const entries = annotation.metadata.entries;
                if (entries.length === 0) return null;
                return (
                  <div className="py-1">
                    {entries.map((entry) => (
                      <DiffCommentAnnotation
                        key={entry.id}
                        environmentId={commenting.environmentId}
                        projectId={commenting.projectId}
                        ownerKey={JSON.stringify([
                          commenting.environmentId,
                          commenting.composerDraftTarget,
                          commenting.filePath,
                          entry.id,
                        ])}
                        kind={entry.kind}
                        rangeLabel={formatFileCommentRange(
                          entry.startLine,
                          entry.endLine,
                          messages,
                        )}
                        text={entry.kind === "draft" ? draftText : entry.text}
                        onTextChange={setDraftText}
                        onCancel={() => removeEntry(entry.id)}
                        onComment={(value) => submitEntry(entry.id, value)}
                        onDelete={() => removeEntry(entry.id)}
                        onRangeHover={
                          entry.kind === "comment" && draft === null
                            ? (hovering) =>
                                setSelectedLines(
                                  hovering
                                    ? {
                                        id: "source",
                                        range: { start: entry.startLine, end: entry.endLine },
                                      }
                                    : null,
                                )
                            : undefined
                        }
                      />
                    ))}
                  </div>
                );
              },
            }
          : {})}
      />
      {onQuoteSelection ? (
        <FileSelectionToolbar
          container={scrollContainer}
          resetKey={`${props.name}:${resolvedTheme}:${sourceRevision.version}`}
          resolveSelection={resolveQuoteSelection}
          disabled={draft !== null}
          {...(commenting
            ? {
                onComment: ({ startLine, endLine }: FileLineSelectionRange) =>
                  beginComment({ start: startLine, end: endLine }),
              }
            : {})}
          onQuote={(range) => {
            onQuoteSelection({ ...range, contents: text });
            selection.clear();
            scrollContainer?.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
          }}
        />
      ) : null}
      {props.lsp ? (
        <LspCodeSurfaceController
          container={scrollContainer}
          environmentId={props.lsp.environmentId}
          cwd={props.lsp.cwd}
          relativePath={props.lsp.relativePath}
          enabled={props.lsp.enabled}
          cacheRevision={sourceRevision.version}
          onNavigateLocation={props.lsp.onNavigateLocation}
        />
      ) : null}
    </div>
  );
}
