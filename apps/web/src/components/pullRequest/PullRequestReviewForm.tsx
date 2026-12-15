import { useAtomCommand } from "~/state/use-atom-command";
import type { EnvironmentId, PullRequestRef, PullRequestReviewVerdict } from "@t3tools/contracts";
import { CheckIcon, MessageSquareIcon, PencilIcon, Trash2Icon, XCircleIcon } from "lucide-react";
import { msg, part, plural, useGT, useMessages, select, type Msg } from "gt-react";
import { useEffect, useState, type ReactNode, type RefObject } from "react";

import { m } from "~/i18n/messages";
import { reviewCommentRangeText } from "~/lib/composerContextRecords";
import { cn } from "~/lib/utils";
import { formatPullRequestReviewRangeLabel } from "~/reviewCommentContext";
import { markdownProseDirection } from "~/textDirection";

import {
  TextFieldDictationCover,
  TextFieldSpeechControls,
  useTextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";

import { isCommentSubmitShortcut } from "../diffs/commentSubmitShortcut";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { TooltipPath } from "../ui/tooltip";
import { readableFailure } from "./pullRequestDetail.logic";
import { PendingReviewCommentEditor } from "./PullRequestReviewAnnotation";
import {
  type PendingReviewComment,
  pullRequestReviewKey,
  usePendingReviewComments,
  usePullRequestReviewStore,
} from "./pullRequestReviewStore";
import {
  PullRequestMarkdownTextarea,
  type PullRequestCompletionScope,
} from "./PullRequestMarkdownTextarea";

import type { ChangeRequestTermKind } from "./changeRequestTerm";

function splitReviewCommentPath(path: string): {
  readonly dirName: string;
  readonly fileName: string;
} {
  const slash = path.lastIndexOf("/");
  if (slash === -1) return { dirName: "", fileName: path };
  return { dirName: path.slice(0, slash), fileName: path.slice(slash + 1) };
}

const VERDICTS: ReadonlyArray<{
  readonly value: PullRequestReviewVerdict;
  readonly label: string | Msg;
  readonly sent: (term: ChangeRequestTermKind) => string;
  readonly icon: ReactNode;
}> = [
  {
    value: "comment",
    label: msg({ context: "review verdict" })`Comment`,
    sent: () => m(msg("Review submitted")),
    icon: <MessageSquareIcon className="size-3" />,
  },
  {
    value: "approve",
    label: msg({ context: "review verdict" })`Approve`,
    sent: (term) =>
      m(
        msg`${select(
          { term },
          {
            mr: "Merge request",
            cr: "Change request",
            other: "Pull request",
          },
        )} approved`,
      ),
    icon: <CheckIcon className="size-3" />,
  },
  {
    value: "request-changes",
    label: msg("Request changes"),
    sent: () => m(msg("Changes requested")),
    icon: <XCircleIcon className="size-3" />,
  },
];

export function PullRequestReviewForm({
  environmentId,
  active,
  reference,
  headSha,
  completionScope,
  term,
  verdicts,
  requestChangesSummaryRequired,
  textareaRef,
  pending,
  onPendingChange,
  onOpenComment,
  onSubmitted,
  onRefused,
}: {
  environmentId: EnvironmentId;
  /** False while the form stays mounted but hidden; dictation is cancelled then. */
  active: boolean;
  reference: PullRequestRef;
  /** The head on screen, which the review is pinned to. */
  headSha: string | undefined;
  completionScope: PullRequestCompletionScope | null;
  term: ChangeRequestTermKind;
  verdicts: ReadonlyArray<PullRequestReviewVerdict>;
  requestChangesSummaryRequired: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  pending: boolean;
  onPendingChange: (pending: boolean) => void;
  onOpenComment?: ((comment: PendingReviewComment) => void) | undefined;
  onSubmitted: () => void;
  onRefused: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [requestedVerdict, setRequestedVerdict] = useState<PullRequestReviewVerdict>("comment");
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const comments = usePendingReviewComments(reference);
  if (!active && editingCommentId !== null) {
    setEditingCommentId(null);
  }
  const activeEditingId =
    active &&
    editingCommentId !== null &&
    comments.some((comment) => comment.id === editingCommentId)
      ? editingCommentId
      : null;
  const reviewKey = pullRequestReviewKey(reference);
  const body = usePullRequestReviewStore((store) => store.summaries[reviewKey] ?? "");
  const updateComment = usePullRequestReviewStore((store) => store.updateComment);
  const removeComment = usePullRequestReviewStore((store) => store.removeComment);
  const removeComments = usePullRequestReviewStore((store) => store.removeComments);
  const setSummary = usePullRequestReviewStore((store) => store.setSummary);
  const speech = useTextFieldSpeech({
    environmentId,
    projectId: reference.projectId,
    ownerKey: JSON.stringify(["pr-review", environmentId, reviewKey]),
    text: body,
    textareaRef,
    onTextChange: (text) => setSummary(reviewKey, text),
    disabled: !active || pending,
  });
  const { cancel } = speech;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discards a recording when the hidden form can no longer be submitted
  useEffect(() => {
    if (!active) cancel();
  }, [active, cancel]);
  const clearSummary = usePullRequestReviewStore((store) => store.clearSummary);
  const submitReview = useAtomCommand(pullRequestEnvironment.submitReview, {
    reportFailure: false,
  });

  const offered = VERDICTS.filter((verdict) => verdicts.includes(verdict.value));
  const selectedVerdict =
    offered.find((verdict) => verdict.value === requestedVerdict) ?? offered[0];

  const submit = async (verdict: (typeof VERDICTS)[number], text: string) => {
    const submittedComments = usePullRequestReviewStore.getState().drafts[reviewKey] ?? [];
    if (pending || !canSubmit(verdict.value, text, submittedComments.length)) return;
    const submittedBody = text;
    onPendingChange(true);
    const result = await submitReview({
      environmentId,
      input: {
        ...reference,
        ...(headSha === undefined ? {} : { expectedHeadSha: headSha }),
        verdict: verdict.value,
        body: submittedBody,
        comments: submittedComments,
      },
    });
    onPendingChange(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: m(msg("The review could not be submitted")),
        description: readableFailure(
          squashAtomCommandFailure(result),
          m(msg("The host refused the review. Your draft is still here to try again.")),
        ),
      });
      onRefused();
      return;
    }
    // Preserve comments and summary edits made during submission.
    removeComments(reviewKey, submittedComments);
    clearSummary(reviewKey, submittedBody);
    toastManager.add({ type: "success", title: verdict.sent(term) });
    onSubmitted();
  };

  // Forgejo requires a summary when requesting changes, even with inline comments.
  const canSubmit = (verdict: PullRequestReviewVerdict, summary: string, commentCount: number) =>
    verdict === "request-changes" && requestChangesSummaryRequired
      ? summary.trim().length > 0
      : verdict === "approve" || summary.trim().length > 0 || commentCount > 0;
  const placeholder =
    selectedVerdict === undefined || canSubmit(selectedVerdict.value, "", comments.length)
      ? gt`Summarize your review (optional)`
      : selectedVerdict.value === "request-changes" && requestChangesSummaryRequired
        ? gt`Summarize your review (required to request changes)`
        : gt`Summarize your review or add line comments`;

  return (
    <>
      {comments.length > 0 ? (
        <div
          className="mb-3 space-y-1.5 border-b border-border/60 pb-3"
          data-pending-review-comments
        >
          <p className="text-xs font-medium text-muted-foreground">
            {gt`${plural(
              { count: comments.length },
              {
                one: part`${{ count: comments.length }} pending line comment`,
                other: part`${{ count: comments.length }} pending line comments`,
              },
            )}`}
          </p>
          <ul
            className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5"
            aria-label={gt`Pending line comments`}
          >
            {comments.map((comment) => {
              const { dirName, fileName } = splitReviewCommentPath(comment.path);
              const rangeLabel = reviewCommentRangeText(
                formatPullRequestReviewRangeLabel({
                  ...(comment.startPosition === undefined
                    ? {}
                    : { startPosition: comment.startPosition }),
                  position: comment.position,
                }),
                resolve,
              );
              const isEditing = activeEditingId === comment.id;
              const locationContent = (
                <>
                  <span className="flex w-full min-w-0 items-center gap-1.5">
                    <span
                      className={cn(
                        "min-w-0 truncate font-mono text-xs font-medium text-foreground",
                        !isEditing && "group-hover/jump:underline",
                      )}
                    >
                      {fileName}
                    </span>
                    <span
                      data-pending-comment-range
                      className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 font-mono text-3xs font-medium text-primary"
                    >
                      {rangeLabel}
                    </span>
                  </span>
                  {dirName ? (
                    <span className="w-full truncate font-mono text-3xs text-muted-foreground">
                      {dirName}
                    </span>
                  ) : null}
                </>
              );
              return (
                <li
                  key={comment.id}
                  data-pending-review-comment={comment.id}
                  className="rounded-lg border border-dashed border-border/70 bg-muted/20 p-2.5 text-xs"
                >
                  <div className="flex items-start gap-1.5">
                    {onOpenComment ? (
                      <SharedTooltipTrigger
                        render={
                          <button
                            type="button"
                            className="group/jump flex min-w-0 flex-1 cursor-pointer flex-col items-start rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                            aria-label={gt`Jump to ${{ path: comment.path }} ${{ range: rangeLabel }}`}
                            onClick={() => onOpenComment(comment)}
                          />
                        }
                        label={<TooltipPath>{comment.path}</TooltipPath>}
                        side="left"
                      >
                        {locationContent}
                      </SharedTooltipTrigger>
                    ) : (
                      <div className="flex min-w-0 flex-1 flex-col items-start">
                        {locationContent}
                      </div>
                    )}
                    <div className="flex shrink-0 items-center gap-0.5">
                      {!isEditing ? (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={pending}
                          aria-label={gt`Edit comment`}
                          title={gt`Edit comment`}
                          onClick={() => setEditingCommentId(comment.id)}
                        >
                          <PencilIcon className="size-3.5" />
                        </Button>
                      ) : null}
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        disabled={pending}
                        aria-label={gt`Discard this comment`}
                        title={gt`Discard this comment`}
                        onClick={() => removeComment(reviewKey, comment.id)}
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                  {isEditing ? (
                    <PendingReviewCommentEditor
                      initialBody={comment.body}
                      completionScope={completionScope}
                      environmentId={environmentId}
                      projectId={reference.projectId}
                      ownerKey={`pr-review-list-edit:${comment.id}`}
                      rows={2}
                      disabled={pending}
                      onSave={(next) => {
                        updateComment(reviewKey, comment.id, next);
                        setEditingCommentId(null);
                      }}
                      onCancel={() => setEditingCommentId(null)}
                    />
                  ) : (
                    <p
                      className="mt-1.5 line-clamp-3 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90"
                      dir={markdownProseDirection(comment.body)}
                    >
                      {comment.body}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      <TextFieldDictationCover speech={speech}>
        <PullRequestMarkdownTextarea
          ref={textareaRef}
          completionScope={completionScope}
          rows={3}
          readOnly={speech.freezesEditor}
          value={body}
          placeholder={placeholder}
          aria-label={gt`Review summary`}
          onValueChange={(next) => setSummary(reviewKey, next)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat) return;
            if (
              selectedVerdict !== undefined &&
              isCommentSubmitShortcut(event, body, pending || speech.preparing, true)
            ) {
              event.preventDefault();
              event.stopPropagation();
              speech.submitAfterDictation((text) => void submit(selectedVerdict, text));
            }
          }}
        />
      </TextFieldDictationCover>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        <TextFieldSpeechControls speech={speech} disabled={pending} />
        {offered.length > 1 ? (
          <Select
            value={selectedVerdict?.value ?? null}
            disabled={pending}
            onValueChange={(value) => {
              if (value !== null) setRequestedVerdict(value);
            }}
          >
            <SelectTrigger size="xs" className="w-auto min-w-0" aria-label={gt`Review verdict`}>
              <span className="flex items-center gap-1.5">
                {selectedVerdict?.icon}
                {selectedVerdict ? resolve(selectedVerdict.label) : null}
              </span>
            </SelectTrigger>
            <SelectPopup side="top" alignItemWithTrigger={false}>
              {offered.map((verdict) => (
                <SelectItem key={verdict.value} value={verdict.value}>
                  <span className="flex items-center gap-1.5">
                    {verdict.icon}
                    {resolve(verdict.label)}
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
        <Button
          size="xs"
          disabled={
            speech.preparing ||
            pending ||
            selectedVerdict === undefined ||
            (!canSubmit(selectedVerdict.value, body, comments.length) && !speech.blocksSubmission)
          }
          onClick={() => {
            if (selectedVerdict !== undefined)
              speech.submitAfterDictation((text) => void submit(selectedVerdict, text));
          }}
        >
          {pending ? gt`Submitting...` : gt`Submit review`}
        </Button>
      </div>
    </>
  );
}
