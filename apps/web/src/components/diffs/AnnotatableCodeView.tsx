import type {
  AnnotationSide,
  CodeViewDiffItem,
  CodeViewItem,
  DiffLineAnnotation,
  FileDiffMetadata,
  SelectedLineRange,
} from "@pierre/diffs";
import type { CodeViewHandle, CodeViewProps } from "@pierre/diffs/react";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { QuoteIcon } from "lucide-react";
import { useEffect, useState, type ReactNode, type Ref } from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { fnv1a32, resolveFileDiffPath, resolveFileDiffPreviousPath } from "~/lib/diffRendering";
import {
  buildDiffReviewComment,
  normalizeDiffSelectionRange,
  relocateDiffReviewComment,
  restoreDiffReviewCommentRange,
  type ReviewCommentContext,
} from "~/reviewCommentContext";

import { nextFileCommentId } from "../files/fileCommentAnnotations";
import { DiffCommentAnnotation } from "./DiffCommentAnnotation";
import { StyledDiffCodeView, type StyledDiffCodeViewOptions } from "./StyledDiffCodeView";

interface DiffCommentAnnotationEntry {
  id: string;
  kind: "draft" | "comment";
  range: SelectedLineRange;
  rangeLabel: string;
  text: string;
}

interface DiffCommentAnnotationGroup {
  entries: DiffCommentAnnotationEntry[];
  imagePath?: string;
  markdownPreview?: {
    readonly originalFileDiff: FileDiffMetadata;
    readonly fileKey: string;
    readonly commentCount: number;
  };
}

type DiffCommentLineAnnotation = DiffLineAnnotation<DiffCommentAnnotationGroup>;
export type AnnotatableCodeViewHandle = CodeViewHandle<DiffCommentAnnotationGroup, undefined>;
const EMPTY_REVIEW_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];

function rangesEqual(a: SelectedLineRange, b: SelectedLineRange): boolean {
  return (
    a.start === b.start &&
    a.end === b.end &&
    (a.side ?? "additions") === (b.side ?? "additions") &&
    (a.endSide ?? a.side ?? "additions") === (b.endSide ?? b.side ?? "additions")
  );
}

function annotationSide(range: SelectedLineRange): AnnotationSide {
  return (range.endSide ?? range.side) === "deletions" ? "deletions" : "additions";
}

function draftAnnotation(comment: ReviewCommentContext): DiffCommentLineAnnotation | null {
  const range = comment.selection;
  if (!range) return null;
  return {
    side: annotationSide(range),
    lineNumber: range.end,
    metadata: {
      entries: [{ id: comment.id, kind: "draft", range, rangeLabel: comment.rangeLabel, text: "" }],
    },
  };
}

function appendAnnotationEntry(
  annotations: ReadonlyArray<DiffCommentLineAnnotation>,
  range: SelectedLineRange,
  entry: DiffCommentAnnotationEntry,
): DiffCommentLineAnnotation[] {
  const side = annotationSide(range);
  const annotationIndex = annotations.findIndex(
    (annotation) => annotation.side === side && annotation.lineNumber === range.end,
  );
  if (annotationIndex < 0) {
    return [
      ...annotations,
      {
        side,
        lineNumber: range.end,
        metadata: { entries: [entry] },
      },
    ];
  }
  return annotations.map((annotation, index) =>
    index === annotationIndex
      ? {
          ...annotation,
          metadata: { entries: [...annotation.metadata.entries, entry] },
        }
      : annotation,
  );
}

interface AnnotatableCodeViewProps {
  environmentId?: EnvironmentId | undefined;
  projectId?: ProjectId | null | undefined;
  codeViewKey: string;
  files: ReadonlyArray<{
    fileDiff: FileDiffMetadata;
    filePath: string;
    fileKey: string;
    fileVersion: number;
    collapsed: boolean;
  }>;
  pendingFiles: ReadonlyArray<FileDiffMetadata>;
  sectionId: string;
  sectionTitle: string;
  composerDraftTarget: ScopedThreadRef | DraftId;
  options: StyledDiffCodeViewOptions<DiffCommentAnnotationGroup>;
  viewerRef?: Ref<AnnotatableCodeViewHandle>;
  onScroll?: CodeViewProps<DiffCommentAnnotationGroup, undefined>["onScroll"];
  className?: string;
  renderCodeViewFooter?: () => ReactNode;
  unsafeCSSExtra?: string;
  renderHeaderMetadata?: (fileDiff: FileDiffMetadata, fileKey: string) => ReactNode;
  renderHeaderFilenameSuffix: (fileDiff: FileDiffMetadata, fileKey: string) => ReactNode;
  renderHeaderPrefix: (
    fileDiff: FileDiffMetadata,
    fileKey: string,
    collapsed: boolean,
  ) => ReactNode;
  onFileCollapsedChange: (fileKey: string, collapsed: boolean) => void;
  /** External line range reveal (e.g. from a chat file link) to highlight without opening a draft. */
  revealedSelection?: {
    readonly id: string;
    readonly range: SelectedLineRange;
    readonly requestId: number;
  } | null;
  /** Git sends no patch for an image, so its row can show the file at this path instead. */
  imagePreviewPath?: (fileDiff: FileDiffMetadata) => string | null;
  renderImagePreview?: (path: string) => ReactNode;
  isMarkdownPreview?: (fileDiff: FileDiffMetadata, fileKey: string) => boolean;
  renderMarkdownPreview?: (
    fileDiff: FileDiffMetadata,
    fileKey: string,
    commentCount: number,
  ) => ReactNode;
}

interface DiffSelectionContext {
  item: CodeViewItem<DiffCommentAnnotationGroup>;
}

export function AnnotatableCodeView({
  environmentId,
  projectId,
  codeViewKey,
  files,
  pendingFiles,
  sectionId,
  sectionTitle,
  composerDraftTarget,
  options,
  viewerRef,
  onScroll,
  className,
  renderCodeViewFooter,
  unsafeCSSExtra,
  renderHeaderMetadata,
  renderHeaderFilenameSuffix,
  renderHeaderPrefix,
  onFileCollapsedChange,
  revealedSelection,
  imagePreviewPath,
  renderImagePreview,
  isMarkdownPreview,
  renderMarkdownPreview,
}: AnnotatableCodeViewProps) {
  const gt = useGT();
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const removeReviewComment = useComposerDraftStore((store) => store.removeReviewComment);
  const setReviewComments = useComposerDraftStore((store) => store.setReviewComments);
  const reviewComments = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.reviewComments ?? EMPTY_REVIEW_COMMENTS,
  );
  const [selectedLines, setSelectedLines] = useState<{
    id: string;
    range: SelectedLineRange;
  } | null>(null);
  const [appliedRevealRequestId, setAppliedRevealRequestId] = useState<number | null>(null);
  const [draft, setDraft] = useState<{
    fileKey: string;
    filePath: string;
    previousFilePath: string;
    fileVersion: number;
    comment: ReviewCommentContext;
  } | null>(null);
  const [draftText, setDraftText] = useState("");

  const filesByKey = new Map(files.map((file) => [file.fileKey, file]));
  if (
    draft !== null &&
    !filesByKey.has(draft.fileKey) &&
    // Lazy placeholders have provisional change types, so match both paths instead.
    !pendingFiles.some(
      (file) =>
        resolveFileDiffPath(file) === draft.filePath &&
        resolveFileDiffPreviousPath(file) === draft.previousFilePath,
    )
  ) {
    setDraft(null);
    setDraftText("");
    setSelectedLines(null);
  }
  if (
    revealedSelection != null &&
    revealedSelection.requestId !== appliedRevealRequestId &&
    draft === null
  ) {
    setAppliedRevealRequestId(revealedSelection.requestId);
    setSelectedLines({ id: revealedSelection.id, range: revealedSelection.range });
  }
  const draftFile = draft ? filesByKey.get(draft.fileKey) : undefined;
  if (draft && draftFile && draftFile.fileVersion !== draft.fileVersion) {
    // A refresh can move the quoted lines; keep the draft on them, not on their old line numbers.
    const moved = relocateDiffReviewComment(draftFile.fileDiff, draft.comment);
    setDraft({ ...draft, fileVersion: draftFile.fileVersion, comment: moved ?? draft.comment });
    if (moved?.selection && selectedLines?.id === draft.fileKey) {
      setSelectedLines({ id: draft.fileKey, range: moved.selection });
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- queued comments live in the composer draft store; a refreshed diff moves the lines they quote, so their label and excerpt follow
  useEffect(() => {
    let moved = false;
    const next = reviewComments.map((comment) => {
      const file = files.find((candidate) => candidate.filePath === comment.filePath);
      if (
        !file ||
        comment.sectionId !== sectionId ||
        (comment.fenceLanguage ?? "diff") !== "diff"
      ) {
        return comment;
      }
      const relocated = relocateDiffReviewComment(file.fileDiff, comment);
      if (!relocated || relocated.diff === comment.diff) return comment;
      moved = true;
      return { ...comment, ...relocated };
    });
    if (moved) setReviewComments(composerDraftTarget, next);
  }, [composerDraftTarget, files, reviewComments, sectionId, setReviewComments]);

  const draftEntry = draft ? draftAnnotation(draft.comment)?.metadata.entries[0] : undefined;
  const items: CodeViewDiffItem<DiffCommentAnnotationGroup>[] = files.map(
    ({ fileDiff, filePath, fileKey, fileVersion, collapsed }) => {
      const persisted = reviewComments
        .filter(
          (comment) =>
            comment.sectionId === sectionId &&
            comment.filePath === filePath &&
            (comment.fenceLanguage ?? "diff") === "diff" &&
            comment.text.trim().length > 0,
        )
        .reduce<DiffCommentLineAnnotation[]>((annotations, comment) => {
          const range = restoreDiffReviewCommentRange(fileDiff, comment);
          if (!range) return annotations;
          return appendAnnotationEntry(annotations, range, {
            id: comment.id,
            kind: "comment",
            range,
            rangeLabel: comment.rangeLabel,
            text: comment.text,
          });
        }, []);
      const markdownPreview = isMarkdownPreview?.(fileDiff, fileKey) === true;
      const imagePath = markdownPreview ? null : (imagePreviewPath?.(fileDiff) ?? null);
      const activeDraft = draft?.fileKey === fileKey ? draftEntry : undefined;
      const commentAnnotations = markdownPreview
        ? []
        : activeDraft
          ? appendAnnotationEntry(persisted, activeDraft.range, activeDraft)
          : persisted;
      const persistedCommentCount = persisted.reduce(
        (count, annotation) => count + annotation.metadata.entries.length,
        0,
      );
      const annotations = [
        ...commentAnnotations,
        ...(markdownPreview
          ? [
              {
                side: fileDiff.type === "deleted" ? ("deletions" as const) : ("additions" as const),
                lineNumber: 0,
                metadata: {
                  entries: [],
                  markdownPreview: {
                    originalFileDiff: fileDiff,
                    fileKey,
                    commentCount: persistedCommentCount,
                  },
                },
              },
            ]
          : []),
        ...(imagePath === null
          ? []
          : [{ side: "additions" as const, lineNumber: 0, metadata: { entries: [], imagePath } }]),
      ];
      const displayFileDiff: FileDiffMetadata = markdownPreview
        ? {
            ...fileDiff,
            hunks: [],
            deletionLines: [],
            additionLines: [],
            cacheKey: `${fileDiff.cacheKey ?? fileKey}:md-preview`,
          }
        : fileDiff;
      return {
        id: fileKey,
        type: "diff",
        fileDiff: displayFileDiff,
        annotations,
        collapsed,
        version: fnv1a32(
          `${fileVersion}:${collapsed ? "1" : "0"}:${markdownPreview ? `md:${persistedCommentCount}` : ""}:${imagePath ?? ""}:${annotations
            .flatMap((annotation) =>
              annotation.metadata.entries.map(
                (entry) => `${entry.id}:${entry.rangeLabel}:${entry.text}`,
              ),
            )
            .join(":")}`,
        ),
      };
    },
  );

  const removeEntry = (entryId: string) => {
    setSelectedLines(null);
    if (draft?.comment.id === entryId) {
      setDraft(null);
      setDraftText("");
    } else {
      removeReviewComment(composerDraftTarget, entryId);
    }
  };

  const submitEntry = (entryId: string, text: string) => {
    if (draft?.comment.id !== entryId) return;
    addReviewComment(composerDraftTarget, { ...draft.comment, text: text.trim() });
    setSelectedLines(null);
    setDraft(null);
    setDraftText("");
  };

  const beginComment = (range: SelectedLineRange | null, context: DiffSelectionContext) => {
    if (!range) {
      if (draft !== null && draftText.trim().length === 0) {
        setDraft(null);
        setDraftText("");
        setSelectedLines(null);
      }
      return;
    }
    const item = context.item;
    const file = filesByKey.get(item.id);
    if (item.type !== "diff" || !file) return;
    const normalized = normalizeDiffSelectionRange(item.fileDiff, range);
    if (!normalized) return;
    const orderedRange: SelectedLineRange = {
      start: normalized.start,
      side: normalized.side,
      end: normalized.end,
      endSide: normalized.endSide,
    };
    const existingEntry = draftEntry;
    // Deduplicate back-to-back gutter click + lineSelectionEnd notifications for the same range.
    if (
      draft?.fileKey === item.id &&
      existingEntry &&
      rangesEqual(existingEntry.range, orderedRange)
    ) {
      return;
    }
    // Preserve typed draft text when Shift+clicking or re-dragging lines in the same file.
    const reuseDraft = draft?.fileKey === item.id && existingEntry !== undefined;
    if (draft !== null && !reuseDraft && draftText.trim().length > 0) {
      return;
    }
    const id = reuseDraft ? existingEntry.id : nextFileCommentId();
    const filePath = resolveFileDiffPath(item.fileDiff);
    const comment = buildDiffReviewComment({
      id,
      sectionId,
      sectionTitle,
      filePath,
      fileDiff: item.fileDiff,
      range: orderedRange,
      text: "",
    });
    if (!comment) return;
    if (!reuseDraft) setDraftText("");
    setSelectedLines({ id: item.id, range: orderedRange });
    setDraft({
      fileKey: item.id,
      filePath,
      previousFilePath: resolveFileDiffPreviousPath(item.fileDiff),
      fileVersion: file.fileVersion,
      comment,
    });
  };

  return (
    <StyledDiffCodeView<DiffCommentAnnotationGroup>
      key={codeViewKey}
      {...(viewerRef ? { viewerRef } : {})}
      {...(onScroll ? { onScroll } : {})}
      {...(className ? { className } : {})}
      {...(unsafeCSSExtra ? { unsafeCSSExtra } : {})}
      {...(renderHeaderMetadata
        ? {
            renderHeaderMetadata: (item: CodeViewItem<DiffCommentAnnotationGroup>) =>
              item.type === "diff"
                ? renderHeaderMetadata(filesByKey.get(item.id)?.fileDiff ?? item.fileDiff, item.id)
                : null,
          }
        : {})}
      {...(renderCodeViewFooter ? { renderCodeViewFooter } : {})}
      items={items}
      selectedLines={selectedLines}
      onSelectedLinesChange={setSelectedLines}
      options={{
        ...options,
        enableGutterUtility: draft === null,
        enableLineSelection: true,
        onGutterUtilityClick: beginComment,
        onLineSelectionEnd: beginComment,
        onItemCollapsedChange: (_item, nextItem) =>
          onFileCollapsedChange(nextItem.id, nextItem.collapsed === true),
      }}
      renderHeaderFilenameSuffix={(item) =>
        item.type === "diff"
          ? renderHeaderFilenameSuffix(filesByKey.get(item.id)?.fileDiff ?? item.fileDiff, item.id)
          : null
      }
      renderHeaderPrefix={(item) =>
        item.type === "diff"
          ? renderHeaderPrefix(
              filesByKey.get(item.id)?.fileDiff ?? item.fileDiff,
              item.id,
              item.collapsed === true,
            )
          : null
      }
      renderAnnotation={(...[annotation, _fileDiff, item]) => {
        if (annotation.metadata.markdownPreview !== undefined) {
          const { originalFileDiff, fileKey, commentCount } = annotation.metadata.markdownPreview;
          return renderMarkdownPreview?.(originalFileDiff, fileKey, commentCount) ?? null;
        }
        if (annotation.metadata.imagePath !== undefined) {
          return renderImagePreview?.(annotation.metadata.imagePath) ?? null;
        }
        const hasDraft = annotation.metadata.entries.some((entry) => entry.kind === "draft");
        return (
          <div
            className={hasDraft ? "py-1" : "divide-y divide-border/30 border-y border-border/30"}
          >
            {annotation.metadata.entries.map((entry) => (
              <DiffCommentAnnotation
                key={entry.id}
                environmentId={environmentId}
                projectId={projectId}
                ownerKey={JSON.stringify([
                  environmentId,
                  composerDraftTarget,
                  codeViewKey,
                  entry.id,
                ])}
                kind={entry.kind}
                rangeLabel={entry.rangeLabel}
                text={entry.kind === "draft" ? draftText : entry.text}
                onTextChange={setDraftText}
                onCancel={() => removeEntry(entry.id)}
                onComment={(text) => submitEntry(entry.id, text)}
                onDelete={() => removeEntry(entry.id)}
                onRangeHover={
                  entry.kind === "comment" && draft === null
                    ? (hovering) =>
                        setSelectedLines(hovering ? { id: item.id, range: entry.range } : null)
                    : undefined
                }
                {...(entry.kind === "draft"
                  ? {
                      secondaryAction: {
                        label: gt({
                          context: "verb, quotes selected code into the prompt",
                        })`Quote`,
                        icon: <QuoteIcon className="size-3" aria-hidden="true" />,
                        allowEmpty: true,
                        onAction: (text: string) => submitEntry(entry.id, text),
                      },
                    }
                  : {})}
              />
            ))}
          </div>
        );
      }}
    />
  );
}
