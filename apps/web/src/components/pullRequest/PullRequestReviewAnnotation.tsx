import type { SelectedLineRange } from "@pierre/diffs";
import type {
  EnvironmentId,
  ProjectId,
  PullRequestActor,
  PullRequestDiffSide,
  PullRequestRef,
  PullRequestReviewPosition,
  PullRequestReviewThread,
  PullRequestThreadCommentsResult,
  PullRequestThreadComment,
} from "@t3tools/contracts";
import {
  HammerIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  Trash2Icon,
  CircleCheckIcon,
  CircleIcon,
} from "lucide-react";
import { type M, msg, T, useGT, useMessages, plural, part } from "gt-react";
import { type ReactNode, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";

import { RelativeTime } from "~/components/RelativeTime";
import { reviewCommentRangeText } from "~/lib/composerContextRecords";
import { cn } from "~/lib/utils";
import { formatPullRequestReviewRangeLabel } from "~/reviewCommentContext";
import { markdownProseDirection } from "~/textDirection";
import {
  SpeechTextField,
  TextFieldDictationCover,
  TextFieldSpeechControls,
  type TextFieldSpeech,
} from "~/speech/useTextFieldSpeech";

import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { PullRequestEditButton } from "./PullRequestEditButton";
import { isCommentSubmitShortcut } from "../diffs/commentSubmitShortcut";
import {
  editPullRequestThreadComment,
  mergePullRequestThreadComments,
  trimCommentBody,
  visibleBody,
} from "./pullRequestDetail.logic";
import { PullRequestActorAvatar, PullRequestActorLabel } from "./pullRequestPresentation";
import { PullRequestMarkdown } from "./PullRequestMarkdown";
import { PullRequestMarkdownEditor } from "./PullRequestMarkdownEditor";
import { PullRequestReactionBar } from "./PullRequestReactions";
import type { PendingReviewComment } from "./pullRequestReviewStore";
import {
  PullRequestMarkdownTextarea,
  type PullRequestCompletionScope,
} from "./PullRequestMarkdownTextarea";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

interface UnsentReply {
  readonly text: string;
  readonly open: boolean;
  readonly edit?: { readonly id: string; readonly text: string } | null;
}
const NO_REPLY: UnsentReply = { text: "", open: false };
// The diff viewer remounts a file's conversations when a push re-keys it, so drafts live outside.
// A send that finishes after such a remount clears the reply the new card shows.
const unsentReplies = new Map<string, UnsentReply>();
const unsentReplyListeners = new Set<() => void>();
const subscribeUnsentReplies = (listener: () => void) => {
  unsentReplyListeners.add(listener);
  return () => {
    unsentReplyListeners.delete(listener);
  };
};
const keepUnsentReply = (key: string, change: Partial<UnsentReply>) => {
  const next = { ...(unsentReplies.get(key) ?? NO_REPLY), ...change };
  if (next.text === "" && !next.open && !next.edit) unsentReplies.delete(key);
  else unsentReplies.set(key, next);
  for (const listener of unsentReplyListeners) listener();
};

const CARD_CLASS =
  "mx-3 my-2 rounded-xl border border-border/70 bg-background p-3 text-sm shadow-sm";

function submitKeys(input: {
  readonly value: string;
  readonly pending: boolean;
  readonly allowEmpty?: boolean;
  readonly onSubmit: () => void;
  readonly onCancel?: (() => void) | undefined;
}) {
  return (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Unclaimed, an IME Escape would reach the pull requests page and leave it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape" && input.onCancel) {
      event.preventDefault();
      event.stopPropagation();
      input.onCancel();
    }
    if (isCommentSubmitShortcut(event, input.value, input.pending, input.allowEmpty)) {
      event.preventDefault();
      input.onSubmit();
    }
  };
}

export function explainUnanchoredReviewSelection(m: M) {
  toastManager.add({
    type: "info",
    title: m(msg("Comments must be anchored to a line within the diff.")),
  });
}

export function toViewerSide(side: PullRequestDiffSide) {
  return side === "left" ? ("deletions" as const) : ("additions" as const);
}

export function getReviewPositionAnchor(position: PullRequestReviewPosition): {
  line: number;
  side: PullRequestDiffSide;
} {
  switch (position.kind) {
    case "added":
      return { line: position.newLine, side: "right" };
    case "deleted":
      return { line: position.oldLine, side: "left" };
    case "context":
      return {
        line: position.side === "left" ? position.oldLine : position.newLine,
        side: position.side,
      };
  }
}

export function getPendingCommentSelectedRange(
  comment: PendingReviewComment,
): SelectedLineRange | null {
  if (comment.startPosition === undefined) return null;
  const start = getReviewPositionAnchor(comment.startPosition);
  const end = getReviewPositionAnchor(comment.position);
  return {
    start: start.line,
    side: toViewerSide(start.side),
    end: end.line,
    endSide: toViewerSide(end.side),
  };
}

export function getPendingCommentRevealRange(comment: PendingReviewComment): SelectedLineRange {
  const multi = getPendingCommentSelectedRange(comment);
  if (multi !== null) return multi;
  const anchor = getReviewPositionAnchor(comment.position);
  return {
    start: anchor.line,
    end: anchor.line,
    side: toViewerSide(anchor.side),
  };
}

export function getReviewThreadSelectedRange(
  thread: PullRequestReviewThread,
): SelectedLineRange | null {
  if (thread.line === null || thread.startLine === undefined || thread.startLine === null) {
    return null;
  }
  const startSide = thread.startSide ?? thread.side;
  if (thread.startLine === thread.line && startSide === thread.side) return null;
  return {
    start: thread.startLine,
    side: toViewerSide(startSide),
    end: thread.line,
    endSide: toViewerSide(thread.side),
  };
}

function formatThreadRangeLabel(thread: PullRequestReviewThread): string | null {
  if (thread.line === null || thread.startLine === undefined || thread.startLine === null) {
    return null;
  }
  const startSide = thread.startSide ?? thread.side;
  if (thread.startLine === thread.line && startSide === thread.side) return null;
  const startPrefix = startSide === "left" ? "-" : "L";
  const endPrefix = thread.side === "left" ? "-" : "L";
  return `${startPrefix}${thread.startLine} to ${endPrefix}${thread.line}`;
}

export function PendingReviewCommentEditor({
  initialBody,
  completionScope = null,
  environmentId,
  projectId,
  ownerKey,
  rows = 3,
  disabled = false,
  onSave,
  onCancel,
}: {
  readonly initialBody: string;
  readonly completionScope?: PullRequestCompletionScope | null;
  readonly environmentId?: EnvironmentId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly ownerKey?: string | undefined;
  readonly rows?: number | undefined;
  readonly disabled?: boolean | undefined;
  readonly onSave: (body: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(initialBody);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the edit textarea at the end of the draft once mounted inside a diff annotation or popover
  useLayoutEffect(() => {
    const view = textareaRef.current?.ownerDocument.defaultView ?? window;
    const frame = view.requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (element === null) return;
      element.focus({ preventScroll: true });
      const end = element.value.length;
      element.setSelectionRange(end, end);
    });
    return () => view.cancelAnimationFrame(frame);
  }, []);

  const empty = draft.trim().length === 0;
  const commit = (text: string) => {
    const trimmed = trimCommentBody(text);
    if (disabled || trimmed.trim().length === 0) return;
    onSave(trimmed);
  };

  const renderForm = (speech?: TextFieldSpeech) => (
    <div
      className="mt-2 caret-foreground selection:bg-primary selection:text-primary-foreground"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          event.stopPropagation();
          return;
        }
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (speech && speech.state.phase !== "idle") speech.cancel();
        else onCancel();
      }}
    >
      <TextFieldDictationCover speech={speech}>
        <PullRequestMarkdownTextarea
          ref={textareaRef}
          readOnly={speech?.freezesEditor}
          disabled={disabled}
          size="sm"
          rows={rows}
          completionScope={completionScope}
          value={draft}
          dir={markdownProseDirection(draft)}
          placeholder={gt`Edit comment`}
          aria-label={gt`Edit comment`}
          onValueChange={setDraft}
          onKeyDown={submitKeys({
            value: draft,
            pending: disabled || Boolean(speech?.preparing),
            allowEmpty: speech?.blocksSubmission ?? false,
            onSubmit: () =>
              speech ? speech.submitAfterDictation((text) => commit(text)) : commit(draft),
            onCancel: () => {
              if (speech && speech.state.phase !== "idle") speech.cancel();
              else onCancel();
            },
          })}
        />
      </TextFieldDictationCover>
      <div className="mt-1.5 flex flex-wrap items-center justify-end gap-1.5">
        {speech ? <TextFieldSpeechControls speech={speech} disabled={disabled} /> : null}
        <Button size="xs" variant="ghost" disabled={disabled} onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button
          size="xs"
          disabled={disabled || Boolean(speech?.preparing) || (!speech?.blocksSubmission && empty)}
          onClick={() =>
            speech ? speech.submitAfterDictation((text) => commit(text)) : commit(draft)
          }
        >
          <T>Save</T>
        </Button>
      </div>
    </div>
  );

  return environmentId ? (
    <SpeechTextField
      environmentId={environmentId}
      projectId={projectId}
      ownerKey={ownerKey ?? "pr-pending-edit"}
      text={draft}
      textareaRef={textareaRef}
      onTextChange={setDraft}
      disabled={disabled}
    >
      {(speech) => renderForm(speech)}
    </SpeechTextField>
  ) : (
    renderForm()
  );
}

export function PendingReviewCommentCard({
  comment,
  completionScope = null,
  environmentId,
  projectId,
  onEdit,
  onRemove,
  onHighlightRange,
}: {
  comment: PendingReviewComment;
  completionScope?: PullRequestCompletionScope | null;
  environmentId?: EnvironmentId | undefined;
  projectId?: ProjectId | null | undefined;
  onEdit?: ((body: string) => void) | undefined;
  onRemove: () => void;
  onHighlightRange?: ((range: SelectedLineRange | null) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [editing, setEditing] = useState(false);
  const range = getPendingCommentSelectedRange(comment);
  const rangeLabel =
    comment.startPosition !== undefined
      ? reviewCommentRangeText(
          formatPullRequestReviewRangeLabel({
            startPosition: comment.startPosition,
            position: comment.position,
          }),
          messages,
        )
      : null;
  return (
    <div
      className={cn(CARD_CLASS, "border-dashed")}
      contentEditable={false}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseEnter={range && onHighlightRange ? () => onHighlightRange(range) : undefined}
      onMouseLeave={range && onHighlightRange ? () => onHighlightRange(null) : undefined}
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <MessageSquareIcon className="size-3.5 shrink-0" />
        {rangeLabel ? (
          <span
            data-review-comment-range
            className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-3xs font-medium text-primary"
          >
            {rangeLabel}
          </span>
        ) : null}
        <span className="min-w-0 truncate">
          <T>Pending. Sent when you submit the review</T>
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {onEdit && !editing ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Edit comment`}
              title={gt`Edit comment`}
              onClick={() => setEditing(true)}
            >
              <PencilIcon className="size-3.5" />
            </Button>
          ) : null}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Discard this comment`}
            title={gt`Discard this comment`}
            onClick={onRemove}
          >
            <Trash2Icon className="size-3.5" />
          </Button>
        </div>
      </div>
      {editing && onEdit ? (
        <PendingReviewCommentEditor
          initialBody={comment.body}
          completionScope={completionScope}
          environmentId={environmentId}
          projectId={projectId}
          ownerKey={`pr-pending-edit:${comment.id}`}
          onSave={(body) => {
            onEdit(body);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <p
          className="mt-2 whitespace-pre-wrap leading-relaxed"
          dir={markdownProseDirection(comment.body)}
        >
          {comment.body}
        </p>
      )}
    </div>
  );
}

/** The conversations on one diff line. Resolved ones hide behind their authors' avatars. */
export function InlineReviewThreads({
  threads,
  renderThread,
}: {
  threads: ReadonlyArray<PullRequestReviewThread>;
  renderThread: (thread: PullRequestReviewThread, hidden: boolean) => ReactNode;
}) {
  const gt = useGT();
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set());
  // A conversation seen open stays shown once resolved, so it does not vanish under the reader.
  const open = threads.filter((thread) => !thread.isResolved);
  if (open.some((thread) => !shown.has(thread.id))) {
    setShown(new Set([...shown, ...open.map((thread) => thread.id)]));
  }
  const resolved = threads.filter((thread) => thread.isResolved);
  const expanded = resolved.every((thread) => shown.has(thread.id));
  const authors = new Map<string, PullRequestActor | null>();
  for (const comment of resolved.flatMap((thread) => thread.comments)) {
    authors.set(comment.author?.login ?? "ghost", comment.author);
  }
  if (authors.size === 0) authors.set("ghost", null);
  const label = gt`${plural(
    { count: resolved.length },
    {
      "=1": "Resolved conversation",
      other: part`${{ count: resolved.length }} resolved conversations`,
    },
  )}`;
  return (
    <>
      {resolved.length > 0 ? (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              data-resolved-threads
              aria-label={label}
              aria-expanded={expanded}
              // Sits on the commented line, which is the row above this annotation.
              className="absolute right-3 bottom-full flex h-[var(--diffs-line-height,20px)] cursor-pointer items-center -space-x-1 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              contentEditable={false}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() =>
                setShown(new Set((expanded ? open : threads).map((thread) => thread.id)))
              }
            />
          }
          label={label}
          side="left"
        >
          {[...authors].slice(0, 3).map(([login, author]) => (
            <PullRequestActorAvatar key={login} actor={author} className="ring-1 ring-background" />
          ))}
        </SharedTooltipTrigger>
      ) : null}
      {threads.map((thread) => renderThread(thread, thread.isResolved && !shown.has(thread.id)))}
    </>
  );
}

export function ReviewThreadCard({
  thread,
  workspaceRoot,
  canReply,
  canResolve,
  canReact,
  environmentId,
  reference,
  completionScope,
  pending,
  fixPending,
  fixLabel,
  onFix,
  onAddToChat,
  onReply,
  onLoadMore,
  canEditComment,
  onEditComment,
  onToggleResolved,
  onReacted,
  onHighlightRange,
  hidden,
}: {
  thread: PullRequestReviewThread;
  workspaceRoot: string;
  canReply: boolean;
  canResolve: boolean;
  canReact: boolean;
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  completionScope: PullRequestCompletionScope | null;
  pending: boolean;
  fixPending?: boolean;
  fixLabel?: string;
  onFix?: () => void;
  /**
   * Absent where there is no composer beside the panel to add the conversation to. Handed the
   * thread with every comment the reader has loaded, not only the first page.
   */
  onAddToChat?: (thread: PullRequestReviewThread) => void;
  onReply: (body: string) => Promise<boolean>;
  onLoadMore: (cursor: string) => Promise<PullRequestThreadCommentsResult | null>;
  canEditComment: (comment: PullRequestThreadComment) => boolean;
  onEditComment: (commentId: string, body: string) => Promise<boolean>;
  onToggleResolved: () => void;
  onReacted: () => void;
  onHighlightRange?: ((range: SelectedLineRange | null) => void) | undefined;
  /** Set on a diff line. Hidden draws nothing but stays mounted, so an unsent reply survives. */
  hidden?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const threadRange = getReviewThreadSelectedRange(thread);
  const rawThreadRangeLabel = formatThreadRangeLabel(thread);
  const threadRangeLabel = rawThreadRangeLabel
    ? reviewCommentRangeText(rawThreadRangeLabel, messages)
    : null;
  const [expanded, setExpanded] = useState(hidden !== undefined || !thread.isResolved);
  const replyKey = JSON.stringify([
    environmentId,
    reference.projectId,
    reference.host ?? null,
    reference.repository,
    reference.number,
    thread.id,
  ]);
  const {
    text: reply,
    open: replying,
    edit,
  } = useSyncExternalStore(subscribeUnsentReplies, () => unsentReplies.get(replyKey) ?? NO_REPLY);
  const setReply = (text: string) => keepUnsentReply(replyKey, { text });
  const setReplying = (open: boolean) => keepUnsentReply(replyKey, { open });
  const editingId = edit?.id ?? null;
  const setEdit = (next: { id: string; text: string } | null) =>
    keepUnsentReply(replyKey, { edit: next });
  const [savingEdit, setSavingEdit] = useState(false);
  const sendingRef = useRef(false);
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const [loadedPage, setLoadedPage] = useState<
    (PullRequestThreadCommentsResult & { readonly threadId: string }) | null
  >(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const currentPage = loadedPage?.threadId === thread.id ? loadedPage : null;
  const comments = mergePullRequestThreadComments(thread.comments, currentPage?.comments ?? []);
  const nextCommentsCursor =
    currentPage === null ? (thread.nextCommentsCursor ?? null) : currentPage.nextCursor;
  const commentCount = thread.commentCount ?? comments.length;

  const saveEdit = async (commentId: string, body: string) => {
    if (savingEdit) return;
    setSavingEdit(true);
    const saved = await onEditComment(commentId, body);
    setSavingEdit(false);
    if (saved) {
      setLoadedPage((previous) =>
        previous?.threadId === thread.id
          ? {
              ...previous,
              comments: editPullRequestThreadComment(previous.comments, commentId, body),
            }
          : previous,
      );
      // A remounted card may hold a newer draft than the one this save sent.
      const current = unsentReplies.get(replyKey)?.edit;
      if (current?.id === commentId && current.text === body) setEdit(null);
    }
  };

  const send = async (text: string) => {
    const trimmed = trimCommentBody(text);
    if (trimmed.length === 0 || pending || sendingRef.current) return;
    sendingRef.current = true;
    const result = await settlePromise(() => onReply(trimmed));
    sendingRef.current = false;
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    if (!result.value) return;
    // Replies return no comment; retain loaded data and reopen pagination for a later read.
    setLoadedPage((previous) =>
      previous?.threadId === thread.id
        ? {
            ...previous,
            nextCursor: previous.nextCursor ?? thread.nextCommentsCursor ?? null,
          }
        : previous,
    );
    // Text typed while the reply was in flight was not sent; keep it open.
    if (unsentReplies.get(replyKey)?.text !== text) return;
    setReply("");
    setReplying(false);
  };
  const loadMore = async () => {
    if (nextCommentsCursor === null || loadingMore) return;
    setLoadingMore(true);
    const result = await settlePromise(() => onLoadMore(nextCommentsCursor));
    setLoadingMore(false);
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    const page = result.value;
    if (page === null) return;
    setLoadedPage((previous) => ({
      threadId: thread.id,
      comments: mergePullRequestThreadComments(
        previous?.threadId === thread.id ? previous.comments : [],
        page.comments,
      ),
      nextCursor: page.nextCursor,
    }));
  };

  if (hidden) return null;

  return (
    <div
      className={cn(CARD_CLASS, !expanded && "py-1")}
      contentEditable={false}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseEnter={
        threadRange && onHighlightRange ? () => onHighlightRange(threadRange) : undefined
      }
      onMouseLeave={threadRange && onHighlightRange ? () => onHighlightRange(null) : undefined}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {thread.isResolved ? (
          <CircleCheckIcon className="size-3.5 text-success-foreground" />
        ) : (
          <CircleIcon className="size-3.5" />
        )}
        {threadRangeLabel ? (
          <span
            data-review-thread-range
            className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-3xs font-medium text-primary"
          >
            {threadRangeLabel}
          </span>
        ) : null}
        <button
          type="button"
          className="hover:text-foreground"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {thread.isResolved
            ? gt({ context: "review thread state" })`Resolved`
            : gt({ context: "review thread state" })`Open`}{" "}
          ·{" "}
          {gt`${plural(
            { count: commentCount },
            {
              one: part`${{ count: commentCount }} comment`,
              other: part`${{ count: commentCount }} comments`,
            },
          )}`}
        </button>
        {thread.isOutdated ? (
          <span>
            <T context="review thread state">Outdated</T>
          </span>
        ) : null}
        {onFix ? (
          <Button
            size="compact"
            variant="ghost"
            className="ml-auto"
            disabled={pending || fixPending}
            onClick={onFix}
          >
            <HammerIcon className="size-3" />
            {fixPending ? gt`Preparing...` : (fixLabel ?? gt`Fix in a thread`)}
          </Button>
        ) : null}
        {onAddToChat && comments.some((comment) => visibleBody(comment.body) !== null) ? (
          <Button
            size="compact"
            variant="ghost"
            className={onFix ? undefined : "ml-auto"}
            onClick={() => onAddToChat({ ...thread, comments })}
          >
            <MessageSquarePlusIcon className="size-3" />
            <T>Add to chat</T>
          </Button>
        ) : null}
        {canResolve ? (
          <Button
            size="compact"
            variant="ghost"
            className={onFix || onAddToChat ? undefined : "ml-auto"}
            disabled={pending}
            onClick={onToggleResolved}
          >
            {thread.isResolved ? gt`Unresolve` : gt`Resolve`}
          </Button>
        ) : null}
      </div>

      {expanded ? (
        <>
          <div className="mt-2 space-y-3">
            {comments.map((comment) => (
              <article key={comment.id} className="group min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <PullRequestActorLabel actor={comment.author} />
                  <span>
                    <RelativeTime timestamp={comment.createdAt} />
                  </span>
                  <PullRequestReactionBar
                    className="ml-auto justify-end"
                    reactions={comment.reactions ?? []}
                    canReact={canReact}
                    subjectId={comment.id}
                    environmentId={environmentId}
                    reference={reference}
                    onRefresh={onReacted}
                  />
                </div>
                {editingId === comment.id ? (
                  <PullRequestMarkdownEditor
                    className="mt-1"
                    value={edit?.text ?? comment.body}
                    onDraftChange={(text) => setEdit({ id: comment.id, text })}
                    cwd={workspaceRoot}
                    environmentId={environmentId}
                    completionScope={completionScope}
                    label={gt`Edit comment`}
                    saving={savingEdit}
                    onSave={(body) => void saveEdit(comment.id, body)}
                    onCancel={() => setEdit(null)}
                  />
                ) : (
                  <div className="mt-1 flex items-start gap-1">
                    <PullRequestMarkdown
                      className="min-w-0 flex-1 text-sm"
                      text={comment.body}
                      cwd={workspaceRoot}
                      environmentId={environmentId}
                    />
                    {canEditComment(comment) ? (
                      <PullRequestEditButton
                        aria-label={gt`Edit comment`}
                        onClick={() => setEdit({ id: comment.id, text: comment.body })}
                      />
                    ) : null}
                  </div>
                )}
              </article>
            ))}
          </div>
          {nextCommentsCursor !== null ? (
            <div className="mt-2">
              <Button
                size="xs"
                variant="ghost"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? gt`Loading...` : gt`Load more comments`}
              </Button>
            </div>
          ) : null}

          {canReply ? (
            replying ? (
              <SpeechTextField
                environmentId={environmentId}
                projectId={reference.projectId}
                ownerKey={JSON.stringify(["pr-reply", environmentId, reference, thread.id])}
                text={reply}
                textareaRef={replyRef}
                onTextChange={setReply}
                disabled={pending}
              >
                {(speech) => (
                  <div className="mt-2">
                    <TextFieldDictationCover speech={speech}>
                      <PullRequestMarkdownTextarea
                        ref={replyRef}
                        readOnly={speech.freezesEditor}
                        autoFocus
                        size="sm"
                        completionScope={completionScope}
                        value={reply}
                        placeholder={gt({ context: "noun, placeholder" })`Reply`}
                        aria-label={gt`Reply to this conversation`}
                        onValueChange={setReply}
                        onKeyDown={submitKeys({
                          value: reply,
                          pending,
                          allowEmpty: speech.blocksSubmission,
                          onSubmit: () => speech.submitAfterDictation((text) => void send(text)),
                          onCancel: () =>
                            speech.state.phase === "idle" ? setReplying(false) : speech.cancel(),
                        })}
                      />
                    </TextFieldDictationCover>
                    <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                      <TextFieldSpeechControls speech={speech} disabled={pending} />
                      <Button size="xs" variant="ghost" onClick={() => setReplying(false)}>
                        <T>Cancel</T>
                      </Button>
                      <Button
                        size="xs"
                        disabled={
                          speech.preparing ||
                          pending ||
                          (!speech.blocksSubmission && reply.trim().length === 0)
                        }
                        onClick={() => speech.submitAfterDictation((text) => void send(text))}
                      >
                        <T context="verb, button">Reply</T>
                      </Button>
                    </div>
                  </div>
                )}
              </SpeechTextField>
            ) : (
              <Button size="xs" variant="ghost" className="mt-2" onClick={() => setReplying(true)}>
                <T context="verb, button">Reply</T>
              </Button>
            )
          ) : null}
        </>
      ) : null}
    </div>
  );
}
