import type {
  ReconciledIntentionGroup,
  ReconciledIntentionPlan,
} from "@t3tools/client-runtime/pull-request-intentions";
import type {
  ModelSelection,
  PullRequestIntentionRun,
  PullRequestReviewGuideAttention,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  CheckCheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EyeIcon,
  FilterIcon,
  LayersIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";

const ATTENTION_LABELS = {
  tradeoff: msg("Tradeoff to weigh"),
  contract: msg("Contract to check"),
  product: msg("Product call"),
  risk: msg("Risk to judge"),
  accessibility: msg("Accessibility call"),
} as const satisfies Record<PullRequestReviewGuideAttention["kind"], string>;

function computeElapsedSeconds(startedAt: string): number {
  const parsed = Date.parse(startedAt);
  if (Number.isNaN(parsed)) return 0;
  return Math.max(0, Math.floor((Date.now() - parsed) / 1000));
}

export function useIntentionElapsedSeconds(startedAt: string | null): number {
  const [tick, setTick] = useState<{ readonly startedAt: string; readonly seconds: number } | null>(
    null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates elapsed grouping duration once per second while an intention run is active
  useEffect(() => {
    if (startedAt === null) return;
    const update = () => setTick({ startedAt, seconds: computeElapsedSeconds(startedAt) });
    update();
    const timer = setInterval(update, 1_000);
    return () => clearInterval(timer);
  }, [startedAt]);
  if (startedAt === null) return 0;
  return tick?.startedAt === startedAt ? tick.seconds : 0;
}

export function formatIntentionElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}m ${String(remainder).padStart(2, "0")}s`;
}

export function formatIntentionStreamSize(chars: number): string {
  if (chars < 1000) return `${chars} B`;
  return `${(chars / 1000).toFixed(1)} KB`;
}

export function formatIntentionModelLabel(selection: ModelSelection | undefined): string | null {
  if (selection === undefined) return null;
  const model = selection.model.trim();
  if (model.length > 0 && model !== "default") return model;
  const instance = String(selection.instanceId).trim();
  // Avoid surfacing opaque UUID instance ids when the model is "default".
  if (instance.length === 0 || /^[0-9a-f-]{20,}$/i.test(instance)) return null;
  return instance;
}

export function PullRequestIntentionBar({
  reconciled,
  activeGroup,
  focusedGroupId,
  filesViewedEnabled,
  run,
  running,
  failure,
  canGenerate,
  onStepGroup,
  onToggleFocusGroup,
  onToggleGroupViewed,
  onUpdateIntentions,
  onRegenerateIntentions,
}: {
  readonly reconciled: ReconciledIntentionPlan;
  readonly activeGroup: ReconciledIntentionGroup | null;
  readonly focusedGroupId: string | null;
  readonly filesViewedEnabled: boolean;
  readonly run: PullRequestIntentionRun | null;
  readonly running: boolean;
  readonly failure: string | null;
  readonly canGenerate: boolean;
  readonly onStepGroup: (delta: -1 | 1) => void;
  readonly onToggleFocusGroup: (groupId: string | null) => void;
  readonly onToggleGroupViewed: (group: ReconciledIntentionGroup) => void;
  readonly onUpdateIntentions: () => void;
  readonly onRegenerateIntentions: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const runningRun = running && run?._tag === "Running" ? run : null;
  const elapsedSeconds = useIntentionElapsedSeconds(runningRun?.startedAt ?? null);
  const runningModelLabel = formatIntentionModelLabel(runningRun?.modelSelection);
  const failedModelLabel =
    run?._tag === "Failed" ? formatIntentionModelLabel(run.modelSelection) : null;

  const runningSummaryLabel = (() => {
    if (!running) return null;
    const phase = runningRun?.phase ?? "grouping";
    if (phase === "reading-diff") return gt`Reading diff...`;
    if (phase === "finalizing") return gt`Finalizing groups...`;
    if (runningRun?.streamStage === "thinking") return gt`Thinking...`;
    if (runningRun?.streamStage === "writing") return gt`Writing groups...`;
    if (runningRun?.fileCount !== undefined) {
      return runningRun.incremental === true
        ? gt`Updating ${plural(
            { count: runningRun.fileCount },
            {
              one: part`${{ count: runningRun.fileCount }} file`,
              other: part`${{ count: runningRun.fileCount }} files`,
            },
          )}...`
        : gt`Grouping ${plural(
            { count: runningRun.fileCount },
            {
              one: part`${{ count: runningRun.fileCount }} file`,
              other: part`${{ count: runningRun.fileCount }} files`,
            },
          )}...`;
    }
    return gt`Grouping...`;
  })();

  const runningTooltipDetail = (() => {
    if (!running) return null;
    const parts: string[] = [];
    if (runningModelLabel !== null) parts.push(runningModelLabel);
    if (runningRun?.streamStage === "writing" && (runningRun.streamChars ?? 0) > 0) {
      parts.push(gt`Received ${{ size: formatIntentionStreamSize(runningRun.streamChars ?? 0) }}`);
    } else if (runningRun?.streamStage === "thinking" && (runningRun.streamChars ?? 0) > 0) {
      parts.push(
        gt`Reasoning (${{ size: formatIntentionStreamSize(runningRun.streamChars ?? 0) }})`,
      );
    }
    return parts.join(" · ");
  })();

  const groupCount = reconciled.groups.length;
  if (activeGroup === null || groupCount === 0) {
    if (!running) return null;
    return (
      <div
        data-slot="pr-intention-bar"
        className="@container flex h-9 min-h-9 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-4 text-xs text-muted-foreground"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Spinner className="size-3 shrink-0" />
          <span className="truncate font-medium text-foreground">{runningSummaryLabel}</span>
          {runningModelLabel !== null ? (
            <span className="hidden truncate font-mono text-2xs text-muted-foreground @md:inline">
              {runningModelLabel}
            </span>
          ) : null}
        </span>
        {elapsedSeconds > 0 ? (
          <span className="shrink-0 font-mono text-2xs tabular-nums">
            {formatIntentionElapsed(elapsedSeconds)}
          </span>
        ) : null}
      </div>
    );
  }

  const isFocused = focusedGroupId === activeGroup.id;
  const staleSha = reconciled.planHeadSha?.slice(0, 7) ?? null;
  const addedCount = reconciled.addedSincePlanCount;
  const changedCount = reconciled.changedSincePlanCount;
  const staleTooltip =
    staleSha === null
      ? gt`Grouped on an earlier commit.`
      : addedCount > 0 && changedCount > 0
        ? gt`Grouped at ${{ sha: staleSha }}: ${plural(
            { added: addedCount },
            {
              one: part`${{ added: addedCount }} new file`,
              other: part`${{ added: addedCount }} new files`,
            },
          )} and ${plural(
            { changed: changedCount },
            {
              one: part`${{ changed: changedCount }} changed file`,
              other: part`${{ changed: changedCount }} changed files`,
            },
          )}.`
        : addedCount > 0
          ? gt`Grouped at ${{ sha: staleSha }}: ${plural(
              { count: addedCount },
              {
                one: part`${{ count: addedCount }} new file`,
                other: part`${{ count: addedCount }} new files`,
              },
            )}.`
          : changedCount > 0
            ? gt`Grouped at ${{ sha: staleSha }}: ${plural(
                { count: changedCount },
                {
                  one: part`${{ count: changedCount }} changed file`,
                  other: part`${{ count: changedCount }} changed files`,
                },
              )}.`
            : gt`Grouped at earlier commit ${{ sha: staleSha }}.`;

  return (
    <div
      data-slot="pr-intention-bar"
      className="@container flex h-9 min-h-9 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-4 text-xs text-muted-foreground"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
          {activeGroup.index + 1} / {groupCount}
        </span>
        {activeGroup.syntheticKind === "new-since-plan" ? (
          <Badge size="sm" variant="warning">
            <T context="files added after last grouping">New</T>
          </Badge>
        ) : activeGroup.kind === "mechanical" ? (
          <Badge size="sm" variant="secondary">
            <T context="mechanical intention group">Mechanical</T>
          </Badge>
        ) : null}
        <SharedTooltipTrigger
          render={
            <span className="min-w-0 truncate font-medium text-foreground">
              {activeGroup.title}
            </span>
          }
          label={
            activeGroup.summary.trim() !== "" ? (
              <span className="block max-w-xs whitespace-normal">{activeGroup.summary}</span>
            ) : (
              activeGroup.title
            )
          }
          side="bottom"
        />
        {activeGroup.attention !== null ? (
          <SharedTooltipTrigger
            render={<span className="flex shrink-0 items-center text-warning-foreground" />}
            label={
              <span className="block max-w-xs whitespace-normal">
                <strong className="font-medium">
                  {resolve(ATTENTION_LABELS[activeGroup.attention.kind])}:
                </strong>{" "}
                {activeGroup.attention.note}
              </span>
            }
            side="bottom"
          >
            <EyeIcon aria-label={gt`Look closely`} className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
        {activeGroup.changedCount > 0 ? (
          <Badge size="sm" variant="warning">
            {gt`${plural(
              { count: activeGroup.changedCount },
              {
                one: part`${{ count: activeGroup.changedCount }} changed`,
                other: part`${{ count: activeGroup.changedCount }} changed`,
              },
            )}`}
          </Badge>
        ) : null}
        {isFocused ? (
          <Button
            type="button"
            size="micro"
            variant="secondary"
            onClick={() => onToggleFocusGroup(null)}
            aria-label={gt`Show all intention groups`}
          >
            <T>Focused</T>
            <XIcon className="size-3" />
          </Button>
        ) : groupCount > 1 ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Focus only this group`}
                onClick={() => onToggleFocusGroup(activeGroup.id)}
              />
            }
            label={gt`Focus only this group`}
            side="bottom"
          >
            <FilterIcon className="size-3" />
          </SharedTooltipTrigger>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {filesViewedEnabled ? (
          <>
            <span className="hidden tabular-nums @lg:inline">
              <T context="files marked as viewed">
                <Var>{activeGroup.viewedCount}</Var>/<Var>{activeGroup.totalFiles}</Var> viewed
              </T>
            </span>
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="micro"
                  variant={activeGroup.allViewed ? "secondary" : "outline"}
                  aria-label={activeGroup.allViewed ? gt`Unmark group` : gt`Mark group viewed`}
                  onClick={() => onToggleGroupViewed(activeGroup)}
                />
              }
              label={
                activeGroup.allViewed
                  ? gt`Mark all files in this group unviewed`
                  : gt`Mark all files in this group viewed`
              }
              side="bottom"
            >
              <CheckCheckIcon className="size-3" />
              <span className="hidden @md:inline">
                {activeGroup.allViewed ? <T>Unmark group</T> : <T>Mark group viewed</T>}
              </span>
            </SharedTooltipTrigger>
          </>
        ) : null}

        {groupCount > 1 ? (
          <div className="flex items-center gap-0.5">
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost"
                  disabled={activeGroup.index === 0}
                  aria-label={gt`Previous intention group`}
                  onClick={() => onStepGroup(-1)}
                />
              }
              label={gt`Previous group ([)`}
              side="bottom"
            >
              <ChevronLeftIcon className="size-3.5" />
            </SharedTooltipTrigger>
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost"
                  disabled={activeGroup.index >= groupCount - 1}
                  aria-label={gt`Next intention group`}
                  onClick={() => onStepGroup(1)}
                />
              }
              label={gt`Next group (])`}
              side="bottom"
            >
              <ChevronRightIcon className="size-3.5" />
            </SharedTooltipTrigger>
          </div>
        ) : null}

        {running ? (
          <SharedTooltipTrigger
            render={
              <span className="flex items-center gap-1.5 rounded-sm bg-muted/60 px-1.5 py-0.5 text-2xs text-foreground">
                <Spinner className="size-3 shrink-0" />
                <span className="max-w-36 truncate">{runningSummaryLabel}</span>
                {elapsedSeconds > 0 ? (
                  <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                    {formatIntentionElapsed(elapsedSeconds)}
                  </span>
                ) : null}
              </span>
            }
            label={
              <span className="block max-w-xs whitespace-normal">
                <strong className="font-medium">{runningSummaryLabel}</strong>
                {runningTooltipDetail ? (
                  <span className="mt-0.5 block font-mono text-2xs text-muted-foreground">
                    {runningTooltipDetail}
                  </span>
                ) : null}
                {reconciled.source === "heuristic" ? (
                  <span className="mt-1 block text-muted-foreground">
                    <T>Showing rule-based groups while AI analyzes this change.</T>
                  </span>
                ) : null}
              </span>
            }
            side="bottom"
          />
        ) : reconciled.stale && canGenerate ? (
          <div className="flex items-center gap-1">
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="micro"
                  variant="warning-outline"
                  onClick={onUpdateIntentions}
                />
              }
              label={staleTooltip}
              side="bottom"
            >
              <RefreshCwIcon className="size-3" />
              <T>Update groups</T>
            </SharedTooltipTrigger>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button type="button" size="icon-micro" variant="ghost-muted" />}
                aria-label={gt`More grouping options`}
              >
                <ChevronDownIcon className="size-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={onUpdateIntentions}>
                  <T>Update groups (keep layout)</T>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onRegenerateIntentions}>
                  <T>Regenerate from scratch</T>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : reconciled.source === "heuristic" ? (
          <div className="flex items-center gap-1">
            <SharedTooltipTrigger
              render={
                <Badge size="sm" variant="secondary">
                  <T context="rule-based offline grouping">Rules</T>
                </Badge>
              }
              label={
                failure !== null
                  ? gt`Using rule-based grouping. Last AI attempt failed: ${{ detail: failure }}`
                  : gt`Grouped locally by file rules.`
              }
              side="bottom"
            />
            {failure !== null ? (
              <SharedTooltipTrigger
                render={<span className="flex items-center text-warning-foreground" />}
                label={
                  <span className="block max-w-xs whitespace-normal">
                    {failedModelLabel !== null ? (
                      <strong className="mb-0.5 block font-mono text-2xs">
                        {failedModelLabel}
                      </strong>
                    ) : null}
                    {failure}
                  </span>
                }
                side="bottom"
              >
                <TriangleAlertIcon className="size-3" />
              </SharedTooltipTrigger>
            ) : null}
            {canGenerate ? (
              <Button type="button" size="micro" variant="outline" onClick={onRegenerateIntentions}>
                <LayersIcon className="size-3" />
                <span className="hidden @md:inline">
                  {failure !== null ? <T>Retry AI grouping</T> : <T>AI group</T>}
                </span>
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex items-center gap-1">
            {reconciled.source === "guide" ? (
              <SharedTooltipTrigger
                render={
                  <Badge size="sm" variant="info">
                    <T context="projected from review guide">Guide</T>
                  </Badge>
                }
                label={gt`Projected from this pull request's Review Guide.`}
                side="bottom"
              />
            ) : null}
            {canGenerate ? (
              <DropdownMenu>
                <SharedTooltipTrigger
                  render={
                    <DropdownMenuTrigger
                      render={<Button type="button" size="icon-micro" variant="ghost-muted" />}
                      aria-label={gt`Intention grouping actions`}
                    />
                  }
                  label={gt`Regenerate groups`}
                  side="bottom"
                >
                  <RefreshCwIcon className="size-3" />
                </SharedTooltipTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={onUpdateIntentions}>
                    <T>Update groups</T>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onRegenerateIntentions}>
                    <T>Regenerate from scratch</T>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

export function IntentionHeaderBadge({
  group,
  fileNote,
}: {
  readonly group: ReconciledIntentionGroup;
  readonly fileNote: string | undefined;
}) {
  const label = `${group.index + 1} · ${group.title}`;
  return (
    <SharedTooltipTrigger
      render={
        <span
          data-intention-header-badge=""
          className="ml-2 inline-flex max-w-44 shrink items-center gap-1 truncate rounded-sm bg-muted/70 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground"
        >
          <span className="truncate">{label}</span>
        </span>
      }
      label={
        <span className="block max-w-xs whitespace-normal">
          <strong className="font-medium">
            <T>
              Group <Var>{group.index + 1}</Var>: <Var>{group.title}</Var>
            </T>
          </strong>
          {fileNote ? <span className="mt-1 block text-muted-foreground">{fileNote}</span> : null}
        </span>
      }
      side="bottom"
    />
  );
}
