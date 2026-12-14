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
  BlocksIcon,
  BookOpenIcon,
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  Code2Icon,
  CogIcon,
  EyeIcon,
  FileBoxIcon,
  FilePlus2Icon,
  FlaskConicalIcon,
  LanguagesIcon,
  LayersIcon,
  PackageIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { PullRequestDiffStat } from "./pullRequestPresentation";

export const ATTENTION_LABELS = {
  tradeoff: msg("Tradeoff to weigh"),
  contract: msg("Contract to check"),
  product: msg("Product call"),
  risk: msg("Risk to judge"),
  accessibility: msg("Accessibility call"),
} as const satisfies Record<PullRequestReviewGuideAttention["kind"], string>;

export function IntentionGroupIcon({
  group,
  className,
}: {
  readonly group: ReconciledIntentionGroup;
  readonly className?: string;
}) {
  const baseClass = cn("size-3.5 shrink-0", className);
  if (group.syntheticKind === "new-since-plan") {
    return <FilePlus2Icon aria-hidden className={cn(baseClass, "text-warning-foreground")} />;
  }
  const normalizedId = group.id.replace(/^rule-/, "");
  switch (normalizedId) {
    case "code":
      return <Code2Icon aria-hidden className={baseClass} />;
    case "tests":
      return <FlaskConicalIcon aria-hidden className={baseClass} />;
    case "config":
      return <SlidersHorizontalIcon aria-hidden className={baseClass} />;
    case "dependencies":
      return <PackageIcon aria-hidden className={baseClass} />;
    case "docs":
      return <BookOpenIcon aria-hidden className={baseClass} />;
    case "translations":
      return <LanguagesIcon aria-hidden className={baseClass} />;
    case "generated":
      return <CogIcon aria-hidden className={baseClass} />;
    case "other":
      return <FileBoxIcon aria-hidden className={baseClass} />;
    default:
      break;
  }
  if (group.kind === "mechanical") {
    return <CogIcon aria-hidden className={baseClass} />;
  }
  if (group.kind === "supporting") {
    return <BlocksIcon aria-hidden className={baseClass} />;
  }
  return <LayersIcon aria-hidden className={baseClass} />;
}

export function ViewedProgressRing({
  viewed,
  total,
  className,
}: {
  readonly viewed: number;
  readonly total: number;
  readonly className?: string;
}) {
  const ratio = total <= 0 ? 0 : Math.min(1, Math.max(0, viewed / total));
  const radius = 5;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - ratio);
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 14 14"
      className={cn("size-3.5 shrink-0 -rotate-90", className)}
    >
      <circle
        cx="7"
        cy="7"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        className="opacity-25"
      />
      {ratio > 0 ? (
        <circle
          cx="7"
          cy="7"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          className={ratio >= 1 ? "text-success-foreground" : "text-foreground"}
        />
      ) : null}
    </svg>
  );
}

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
  filesViewedEnabled,
  sidebarOpen,
  run,
  running,
  failure,
  canGenerate,
  onSelectGroup,
  onToggleGroupViewed,
  onUpdateIntentions,
  onRegenerateIntentions,
}: {
  readonly reconciled: ReconciledIntentionPlan;
  readonly activeGroup: ReconciledIntentionGroup | null;
  readonly filesViewedEnabled: boolean;
  readonly sidebarOpen: boolean;
  readonly run: PullRequestIntentionRun | null;
  readonly running: boolean;
  readonly failure: string | null;
  readonly canGenerate: boolean;
  readonly onSelectGroup: (group: ReconciledIntentionGroup) => void;
  readonly onToggleGroupViewed: (group: ReconciledIntentionGroup) => void;
  readonly onUpdateIntentions: () => void;
  readonly onRegenerateIntentions: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const activeGroupId = activeGroup?.id ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the newly selected intention group tab visible inside the scrollable tab strip
  useEffect(() => {
    if (activeGroupId === null) return;
    const activeTab = tabListRef.current?.querySelector<HTMLElement>("[aria-selected='true']");
    activeTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeGroupId]);

  const attachTabStrip = (strip: HTMLDivElement | null) => {
    const viewport = strip?.querySelector<HTMLDivElement>("[data-slot='scroll-area-viewport']");
    if (!viewport) return;
    // Translate vertical wheel over the horizontal strip while keeping native horizontal gestures intact.
    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      let delta = event.deltaY;
      if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
      if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= viewport.clientWidth;
      const previousScrollLeft = viewport.scrollLeft;
      viewport.scrollLeft += delta;
      if (viewport.scrollLeft === previousScrollLeft) return;
      event.preventDefault();
    };
    viewport.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      viewport.removeEventListener("wheel", handleWheel);
    };
  };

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
  if (groupCount === 0) {
    if (!running) return null;
    return (
      <div
        data-slot="pr-intention-bar"
        className="@container flex min-h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background px-3 py-1.5 text-xs text-muted-foreground"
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

  let totalAdditions = 0;
  let totalDeletions = 0;
  let totalViewed = 0;
  let totalFiles = 0;
  for (const group of reconciled.groups) {
    totalAdditions += group.additions;
    totalDeletions += group.deletions;
    totalViewed += group.viewedCount;
    totalFiles += group.totalFiles;
  }

  return (
    <div
      data-slot="pr-intention-bar"
      className="@container flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background px-3 py-1.5 text-xs text-muted-foreground"
    >
      <div ref={attachTabStrip} className="min-w-0 flex-1">
        <ScrollArea
          radius="none"
          hideScrollbars
          scrollFade
          focusRing={false}
          className="min-w-0 flex-1"
        >
          <div
            ref={tabListRef}
            role="tablist"
            aria-label={gt`Pull request intention groups`}
            className="flex w-max min-w-full items-center gap-1.5"
          >
            {reconciled.groups.map((group) => {
              const isSelected = activeGroup?.id === group.id;
              const hasStats = group.additions > 0 || group.deletions > 0;
              return (
                <SharedTooltipTrigger
                  key={group.id}
                  render={
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      onClick={() => onSelectGroup(group)}
                      className={cn(
                        "flex shrink-0 cursor-pointer flex-col items-start gap-0.5 rounded-md border px-2.5 py-1.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                        isSelected
                          ? "border-foreground/20 bg-accent/75 text-foreground shadow-xs/5"
                          : "border-transparent bg-muted/25 text-muted-foreground hover:bg-accent/35 hover:text-foreground",
                      )}
                    >
                      <span className="flex items-center gap-1.5 text-xs">
                        <IntentionGroupIcon
                          group={group}
                          className={cn(
                            "size-3.5 shrink-0",
                            isSelected ? "text-foreground" : "text-muted-foreground",
                          )}
                        />
                        <span
                          className={cn(
                            "max-w-44 truncate",
                            isSelected ? "font-semibold" : "font-medium",
                            group.allViewed && !isSelected && "opacity-75",
                          )}
                        >
                          {group.title}
                        </span>
                        {filesViewedEnabled && group.allViewed ? (
                          <CheckIcon
                            aria-label={gt({ context: "file marked as viewed" })`Viewed`}
                            className="size-3 shrink-0 text-success-foreground"
                          />
                        ) : group.attention !== null ? (
                          <EyeIcon
                            aria-label={gt`Look closely`}
                            className="size-3 shrink-0 text-warning-foreground"
                          />
                        ) : group.syntheticKind === "new-since-plan" ? (
                          <span
                            aria-label={gt({ context: "files added after last grouping" })`New`}
                            className="size-1.5 shrink-0 rounded-full bg-warning"
                          />
                        ) : null}
                      </span>
                      <span className="flex items-center gap-1 text-3xs text-muted-foreground tabular-nums">
                        {hasStats ? (
                          <>
                            <PullRequestDiffStat
                              additions={group.additions}
                              deletions={group.deletions}
                              className="font-mono text-3xs"
                            />
                            <span aria-hidden className="opacity-50">
                              ·
                            </span>
                          </>
                        ) : null}
                        <span>
                          {gt`${plural(
                            { count: group.totalFiles },
                            {
                              one: part`${{ count: group.totalFiles }} file`,
                              other: part`${{ count: group.totalFiles }} files`,
                            },
                          )}`}
                        </span>
                        {group.changedCount > 0 ? (
                          <span className="text-warning-foreground">
                            ·{" "}
                            {gt`${plural(
                              { count: group.changedCount },
                              {
                                one: part`${{ count: group.changedCount }} changed`,
                                other: part`${{ count: group.changedCount }} changed`,
                              },
                            )}`}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  }
                  label={
                    <span className="block max-w-xs whitespace-normal">
                      <strong className="font-medium">{group.title}</strong>
                      {group.summary.trim() !== "" ? (
                        <span className="mt-1 block text-muted-foreground">{group.summary}</span>
                      ) : null}
                      {group.attention !== null ? (
                        <span className="mt-1 block text-warning-foreground">
                          <strong className="font-medium">
                            {resolve(ATTENTION_LABELS[group.attention.kind])}:
                          </strong>{" "}
                          {group.attention.note}
                        </span>
                      ) : null}
                    </span>
                  }
                  side="bottom"
                />
              );
            })}
          </div>
        </ScrollArea>
      </div>

      <div className="flex shrink-0 items-center gap-2 border-l border-border/50 pl-2.5">
        {!sidebarOpen && filesViewedEnabled && activeGroup !== null ? (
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
            <span className="hidden @lg:inline">
              {activeGroup.allViewed ? <T>Unmark group</T> : <T>Mark group viewed</T>}
            </span>
          </SharedTooltipTrigger>
        ) : null}

        {running ? (
          <SharedTooltipTrigger
            render={
              <span className="flex items-center gap-1.5 rounded-sm bg-muted/60 px-2 py-1 text-2xs text-foreground">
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
          <div className="flex items-center gap-1.5">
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

        {filesViewedEnabled && totalFiles > 0 ? (
          <div className="hidden items-center gap-2 @2xl:flex">
            {totalAdditions > 0 || totalDeletions > 0 ? (
              <PullRequestDiffStat
                additions={totalAdditions}
                deletions={totalDeletions}
                className="font-mono text-2xs"
              />
            ) : null}
            <span className="inline-flex items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
              <ViewedProgressRing viewed={totalViewed} total={totalFiles} />
              <span>
                <T context="files marked as viewed">
                  <Var>{totalViewed}</Var> / <Var>{totalFiles}</Var> viewed
                </T>
              </span>
            </span>
          </div>
        ) : null}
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
  if (!fileNote) return null;
  return (
    <SharedTooltipTrigger
      render={
        <span
          data-intention-header-badge=""
          className="hidden max-w-56 min-w-0 shrink items-center truncate rounded-sm bg-muted/60 px-1.5 py-0.5 text-3xs text-muted-foreground @lg:inline-flex"
        >
          <span className="truncate">{fileNote}</span>
        </span>
      }
      label={
        <span className="block max-w-xs whitespace-normal">
          <strong className="font-medium">{group.title}</strong>
          <span className="mt-1 block text-muted-foreground">{fileNote}</span>
        </span>
      }
      side="bottom"
    />
  );
}
