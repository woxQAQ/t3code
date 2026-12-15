import type {
  PullRequestDiffAnnotation,
  PullRequestDiffAnnotationKind,
  PullRequestFileAnnotationSet,
} from "@t3tools/contracts";
import { intentionPlanMatchesLocale } from "@t3tools/shared/pullRequestIntentions";
import { msg, part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { MessageSquareTextIcon, RefreshCwIcon, XIcon } from "lucide-react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";

const ANNOTATION_KIND_LABELS: Record<PullRequestDiffAnnotationKind, string> = {
  why: msg("Why"),
  contract: msg("Contract"),
  risk: msg("Risk"),
  flow: msg("Flow"),
};

const ANNOTATION_KIND_VARIANTS: Record<
  PullRequestDiffAnnotationKind,
  "secondary" | "info" | "warning" | "outline"
> = {
  why: "secondary",
  contract: "info",
  risk: "warning",
  flow: "outline",
};

export function PullRequestDiffAnnotationCard({
  annotation,
  onDismiss,
}: {
  readonly annotation: PullRequestDiffAnnotation;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  return (
    <div
      data-ai-diff-annotation=""
      className="mx-3 my-1 rounded-md border border-border/60 bg-muted/35 px-2.5 py-1.5 font-sans text-xs text-foreground"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <Badge size="sm" variant={ANNOTATION_KIND_VARIANTS[annotation.kind]}>
            {resolve(ANNOTATION_KIND_LABELS[annotation.kind])}
          </Badge>
          <span className="min-w-0 font-medium leading-5 text-foreground break-words">
            {annotation.title}
          </span>
        </div>
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`Hide this annotation`}
              onClick={(event) => {
                event.stopPropagation();
                onDismiss();
              }}
            />
          }
          label={gt`Hide this annotation`}
          side="left"
        >
          <XIcon />
        </SharedTooltipTrigger>
      </div>
      {annotation.body.trim() !== "" ? (
        <p className="mt-0.5 leading-relaxed text-foreground/75 whitespace-normal break-words">
          {annotation.body}
        </p>
      ) : null}
    </div>
  );
}

export function FileDiffAnnotationsHeaderControl({
  annotationSet,
  currentHeadSha,
  annotating,
  canAnnotate,
  globallyHidden,
  visibleCount,
  onAnnotate,
  onRegenerate,
  onToggleVisible,
}: {
  readonly annotationSet: PullRequestFileAnnotationSet | undefined;
  readonly currentHeadSha: string | null;
  readonly annotating: boolean;
  readonly canAnnotate: boolean;
  readonly globallyHidden: boolean;
  readonly visibleCount: number;
  readonly onAnnotate: () => void;
  readonly onRegenerate: () => void;
  readonly onToggleVisible: () => void;
}) {
  const gt = useGT();
  const uiLocale = useLocale();

  if (annotating) {
    return (
      <span
        data-file-annotate-control=""
        className="inline-flex items-center gap-1 text-2xs text-muted-foreground"
        onClick={(event) => event.stopPropagation()}
      >
        <Spinner className="size-3" />
        <span>
          <T>Annotating...</T>
        </span>
      </span>
    );
  }

  if (annotationSet === undefined) {
    if (!canAnnotate) return null;
    return (
      <span data-file-annotate-control="" onClick={(event) => event.stopPropagation()}>
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="micro"
              variant="ghost-muted"
              onClick={(event) => {
                event.stopPropagation();
                onAnnotate();
              }}
            />
          }
          label={gt`Annotate key lines in this file`}
          side="bottom"
        >
          <MessageSquareTextIcon />
          <span>
            <T context="verb, annotate key lines of a diff file">Annotate</T>
          </span>
        </SharedTooltipTrigger>
      </span>
    );
  }

  const totalCount = annotationSet.annotations.length;
  const staleHead = currentHeadSha !== null && annotationSet.headSha !== currentHeadSha;
  const wrongLocale = !intentionPlanMatchesLocale(annotationSet, uiLocale);
  const regenerateTooltip = staleHead
    ? gt`Annotations from an earlier commit. Click to regenerate.`
    : wrongLocale
      ? gt`Regenerate annotations in your current language`
      : annotationSet.mode === "diff-only"
        ? gt`Generated from diff only. Click to regenerate.`
        : gt`Regenerate file annotations`;

  if (totalCount === 0) {
    return (
      <span
        data-file-annotate-control=""
        className="inline-flex items-center gap-1 text-2xs text-muted-foreground"
        onClick={(event) => event.stopPropagation()}
      >
        <span>
          <T>No key notes</T>
        </span>
        {canAnnotate ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                aria-label={regenerateTooltip}
                onClick={(event) => {
                  event.stopPropagation();
                  onRegenerate();
                }}
              />
            }
            label={regenerateTooltip}
            side="bottom"
          >
            <RefreshCwIcon />
          </SharedTooltipTrigger>
        ) : null}
      </span>
    );
  }

  const shown = globallyHidden ? 0 : visibleCount;
  const allShown = shown === totalCount;
  const toggleTooltip = globallyHidden
    ? gt`AI annotations are hidden in the toolbar`
    : allShown
      ? gt`Hide ${plural(
          { count: totalCount },
          {
            one: part`${{ count: totalCount }} annotation`,
            other: part`${{ count: totalCount }} annotations`,
          },
        )}`
      : gt`Show ${plural(
          { count: totalCount },
          {
            one: part`${{ count: totalCount }} annotation`,
            other: part`${{ count: totalCount }} annotations`,
          },
        )}`;

  return (
    <span
      data-file-annotate-control=""
      className="inline-flex items-center gap-0.5"
      onClick={(event) => event.stopPropagation()}
    >
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            size="micro"
            variant={allShown ? "secondary" : "ghost-muted"}
            disabled={globallyHidden}
            aria-pressed={allShown}
            aria-label={toggleTooltip}
            onClick={(event) => {
              event.stopPropagation();
              onToggleVisible();
            }}
          />
        }
        label={toggleTooltip}
        side="bottom"
      >
        <MessageSquareTextIcon />
        <span className="tabular-nums">
          {shown > 0 && shown < totalCount ? `${shown}/${totalCount}` : totalCount}
        </span>
      </SharedTooltipTrigger>
      {canAnnotate ? (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-micro"
              variant={staleHead || wrongLocale ? "ghost-warning" : "ghost-muted"}
              aria-label={regenerateTooltip}
              onClick={(event) => {
                event.stopPropagation();
                onRegenerate();
              }}
            />
          }
          label={regenerateTooltip}
          side="bottom"
        >
          <RefreshCwIcon />
        </SharedTooltipTrigger>
      ) : null}
    </span>
  );
}
