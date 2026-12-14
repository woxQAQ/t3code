import type {
  ReconciledIntentionGroup,
  ReconciledIntentionPlan,
} from "@t3tools/client-runtime/pull-request-intentions";
import type { PullRequestReviewGuideAttention } from "@t3tools/contracts";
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

export function PullRequestIntentionBar({
  reconciled,
  activeGroup,
  focusedGroupId,
  filesViewedEnabled,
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
  const groupCount = reconciled.groups.length;
  if (activeGroup === null || groupCount === 0) return null;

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
          <span className="flex items-center gap-1.5 text-2xs text-muted-foreground">
            <Spinner className="size-3" />
            <span className="hidden @lg:inline">
              <T>Grouping...</T>
            </span>
          </span>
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
                  <T context="heuristic offline grouping">Basic</T>
                </Badge>
              }
              label={
                failure !== null
                  ? gt`Using static fallback grouping. Last AI attempt failed: ${{ detail: failure }}`
                  : gt`Grouped locally by imports and file types.`
              }
              side="bottom"
            />
            {failure !== null ? (
              <SharedTooltipTrigger
                render={<span className="flex items-center text-warning-foreground" />}
                label={failure}
                side="bottom"
              >
                <TriangleAlertIcon className="size-3" />
              </SharedTooltipTrigger>
            ) : null}
            {canGenerate ? (
              <Button type="button" size="micro" variant="outline" onClick={onRegenerateIntentions}>
                <LayersIcon className="size-3" />
                <span className="hidden @xl:inline">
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
