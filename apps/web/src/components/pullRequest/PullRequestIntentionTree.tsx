import type { GitStatus } from "@pierre/trees";
import type {
  ReconciledIntentionGroup,
  ReconciledIntentionPlan,
} from "@t3tools/client-runtime/pull-request-intentions";
import type { PullRequestIntentionRun, PullRequestReviewGuideAttention } from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  BlocksIcon,
  BookOpenIcon,
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  Code2Icon,
  CogIcon,
  CornerDownRightIcon,
  EyeIcon,
  FileBoxIcon,
  FilePlus2Icon,
  FilterIcon,
  FlaskConicalIcon,
  LanguagesIcon,
  LayersIcon,
  PackageIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import { cn } from "~/lib/utils";

import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { TooltipPath } from "../ui/tooltip";
import {
  formatIntentionElapsed,
  formatIntentionModelLabel,
  formatIntentionStreamSize,
  useIntentionElapsedSeconds,
} from "./PullRequestIntentionBar";
import { PullRequestDiffStat } from "./pullRequestPresentation";

const ATTENTION_LABELS = {
  tradeoff: msg("Tradeoff to weigh"),
  contract: msg("Contract to check"),
  product: msg("Product call"),
  risk: msg("Risk to judge"),
  accessibility: msg("Accessibility call"),
} as const satisfies Record<PullRequestReviewGuideAttention["kind"], string>;

function splitPath(path: string): { readonly name: string; readonly dir: string } {
  const slash = path.lastIndexOf("/");
  if (slash === -1) return { name: path, dir: "" };
  return { name: path.slice(slash + 1), dir: path.slice(0, slash) };
}

function isGroupDefaultExpanded(group: ReconciledIntentionGroup): boolean {
  if (group.syntheticKind === "new-since-plan" || group.changedCount > 0) return true;
  return !group.allViewed;
}

function IntentionGroupIcon({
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

function IntentionProgressBanner({
  run,
  reconciledSource,
}: {
  readonly run: Extract<PullRequestIntentionRun, { readonly _tag: "Running" }> | null;
  readonly reconciledSource: ReconciledIntentionPlan["source"];
}) {
  const gt = useGT();
  const elapsedSeconds = useIntentionElapsedSeconds(run?.startedAt ?? null);
  const phase = run?.phase ?? "reading-diff";
  const phaseIndex = phase === "reading-diff" ? 0 : phase === "grouping" ? 1 : 2;
  const modelLabel = formatIntentionModelLabel(run?.modelSelection);

  const headline =
    phase === "reading-diff"
      ? gt`Reading PR diff...`
      : phase === "finalizing"
        ? gt`Finalizing groups...`
        : run?.fileCount !== undefined
          ? run.incremental === true
            ? gt`Updating groups for ${plural(
                { count: run.fileCount },
                {
                  one: part`${{ count: run.fileCount }} file`,
                  other: part`${{ count: run.fileCount }} files`,
                },
              )}...`
            : gt`Grouping ${plural(
                { count: run.fileCount },
                {
                  one: part`${{ count: run.fileCount }} file`,
                  other: part`${{ count: run.fileCount }} files`,
                },
              )}...`
          : gt`Grouping files with AI...`;

  const streamStatus =
    phase === "grouping" && run?.streamStage === "thinking"
      ? (run.streamChars ?? 0) > 0
        ? gt`Thinking (${{ size: formatIntentionStreamSize(run.streamChars ?? 0) }})`
        : gt`Thinking...`
      : phase === "grouping" && run?.streamStage === "writing"
        ? (run.streamChars ?? 0) > 0
          ? gt`Writing groups (${{ size: formatIntentionStreamSize(run.streamChars ?? 0) }})`
          : gt`Writing groups...`
        : null;

  const steps = [
    { key: "diff", label: gt`Diff` },
    { key: "ai", label: gt`AI` },
    { key: "save", label: gt`Save` },
  ] as const;

  return (
    <div
      data-slot="pr-intention-progress"
      className="shrink-0 space-y-1.5 border-b border-border/60 bg-muted/35 px-2.5 py-2 text-xs"
    >
      <div className="flex items-center gap-1.5">
        <Spinner className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{headline}</span>
        {elapsedSeconds > 0 ? (
          <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
            {formatIntentionElapsed(elapsedSeconds)}
          </span>
        ) : null}
      </div>

      <div className="flex items-center gap-1.5 text-3xs text-muted-foreground">
        {steps.map((step, index) => {
          const done = index < phaseIndex;
          const active = index === phaseIndex;
          return (
            <span key={step.key} className="inline-flex items-center gap-1">
              {index > 0 ? (
                <span aria-hidden className="opacity-40">
                  ·
                </span>
              ) : null}
              <span
                className={cn(
                  "inline-flex items-center gap-0.5",
                  done && "text-success-foreground",
                  active && "font-medium text-foreground",
                )}
              >
                {done ? <CheckIcon aria-hidden className="size-2.5" /> : null}
                {step.label}
              </span>
            </span>
          );
        })}
        {streamStatus !== null ? (
          <span className="ml-auto truncate font-mono text-3xs text-muted-foreground">
            {streamStatus}
          </span>
        ) : null}
      </div>

      {modelLabel !== null ? (
        <div className="truncate font-mono text-3xs text-muted-foreground/85">{modelLabel}</div>
      ) : null}

      {reconciledSource === "heuristic" ? (
        <p className="text-3xs text-muted-foreground/80">
          <T>Showing rule-based groups while AI analyzes.</T>
        </p>
      ) : null}
    </div>
  );
}

export function PullRequestIntentionTree({
  reconciled,
  activeGroupId,
  focusedGroupId,
  filesViewedEnabled,
  scopeKey,
  fileStatusByPath,
  run = null,
  running = false,
  failure = null,
  canGenerate = false,
  onSelectGroup,
  onToggleFocusGroup,
  onToggleGroupViewed,
  onSelectFile,
  onSelectTouch,
  onRegenerateIntentions,
  footer,
}: {
  readonly reconciled: ReconciledIntentionPlan;
  readonly activeGroupId: string | null;
  readonly focusedGroupId: string | null;
  readonly filesViewedEnabled: boolean;
  readonly scopeKey: string;
  readonly fileStatusByPath?: ReadonlyMap<string, GitStatus> | undefined;
  readonly run?: PullRequestIntentionRun | null | undefined;
  readonly running?: boolean | undefined;
  readonly failure?: string | null | undefined;
  readonly canGenerate?: boolean | undefined;
  readonly onSelectGroup: (group: ReconciledIntentionGroup) => void;
  readonly onToggleFocusGroup: (groupId: string | null) => void;
  readonly onToggleGroupViewed: (group: ReconciledIntentionGroup) => void;
  readonly onSelectFile: (path: string) => void;
  readonly onSelectTouch: (path: string, line?: number) => void;
  readonly onRegenerateIntentions?: (() => void) | undefined;
  readonly footer?: ReactNode;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const resolvedTheme = useRenderedAppearance();
  const [collapseState, setCollapseState] = useState<{
    readonly scopeKey: string;
    readonly overrides: ReadonlyMap<string, boolean>;
  }>({ scopeKey, overrides: new Map() });

  const overrides = collapseState.scopeKey === scopeKey ? collapseState.overrides : new Map();

  const isExpanded = (group: ReconciledIntentionGroup) =>
    overrides.get(group.id) ?? isGroupDefaultExpanded(group);

  const toggleGroupExpanded = (group: ReconciledIntentionGroup) => {
    const next = new Map(overrides);
    next.set(group.id, !isExpanded(group));
    setCollapseState({ scopeKey, overrides: next });
  };

  const allExpanded =
    reconciled.groups.length > 0 && reconciled.groups.every((group) => isExpanded(group));

  const toggleAllGroups = () => {
    const next = new Map<string, boolean>();
    const target = !allExpanded;
    for (const group of reconciled.groups) {
      next.set(group.id, target);
    }
    setCollapseState({ scopeKey, overrides: next });
  };

  const focusedGroup =
    focusedGroupId === null
      ? null
      : (reconciled.groups.find((group) => group.id === focusedGroupId) ?? null);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div
        className="flex h-10 min-h-10 shrink-0 items-center gap-1.5 border-b border-border/60 bg-background px-2 text-xs text-muted-foreground"
        data-surface-subheader
      >
        <LayersIcon aria-hidden className="ml-1 size-3.5 shrink-0 text-muted-foreground" />
        <span className="font-medium text-foreground">
          <T>Intentions</T>
        </span>
        <span className="ml-auto tabular-nums">{reconciled.groups.length}</span>
        {reconciled.groups.length > 0 ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={allExpanded ? gt`Collapse all groups` : gt`Expand all groups`}
                onClick={toggleAllGroups}
              />
            }
            label={allExpanded ? gt`Collapse all groups` : gt`Expand all groups`}
          >
            {allExpanded ? (
              <ChevronsDownUpIcon className="size-3.5" />
            ) : (
              <ChevronsUpDownIcon className="size-3.5" />
            )}
          </SharedTooltipTrigger>
        ) : null}
      </div>

      {running ? (
        <IntentionProgressBanner
          run={run?._tag === "Running" ? run : null}
          reconciledSource={reconciled.source}
        />
      ) : failure !== null ? (
        <div
          data-slot="pr-intention-failure"
          className="shrink-0 space-y-1.5 border-b border-border/60 bg-warning/8 px-2.5 py-2 text-xs"
        >
          <div className="flex items-start gap-1.5 text-warning-foreground">
            <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-medium">
                <T>AI grouping failed</T>
              </p>
              <p className="break-words text-2xs text-muted-foreground">{failure}</p>
            </div>
          </div>
          {canGenerate && onRegenerateIntentions !== undefined ? (
            <Button
              type="button"
              size="micro"
              variant="warning-outline"
              onClick={onRegenerateIntentions}
            >
              <RefreshCwIcon className="size-3" />
              <T>Retry AI grouping</T>
            </Button>
          ) : null}
        </div>
      ) : reconciled.source === "heuristic" &&
        canGenerate &&
        onRegenerateIntentions !== undefined ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-2.5 py-1.5 text-2xs text-muted-foreground">
          <span className="min-w-0 truncate">
            <T>Grouped by file rules</T>
          </span>
          <Button type="button" size="micro" variant="outline" onClick={onRegenerateIntentions}>
            <LayersIcon className="size-3" />
            <T>AI group</T>
          </Button>
        </div>
      ) : null}

      {focusedGroup !== null ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-2.5 py-1.5 text-xs">
          <span className="min-w-0 truncate text-muted-foreground">
            <T>
              Showing group <Var>{focusedGroup.index + 1}</Var>
            </T>
          </span>
          <Button
            type="button"
            size="micro"
            variant="ghost"
            onClick={() => onToggleFocusGroup(null)}
          >
            <T>Show all</T>
            <XIcon className="size-3" />
          </Button>
        </div>
      ) : null}

      <nav
        aria-label={gt`Pull request intention groups`}
        className="min-h-0 flex-1 overflow-y-auto py-1"
      >
        <ul className="space-y-0.5 px-1">
          {reconciled.groups.map((group) => {
            const expanded = isExpanded(group);
            const isActive = group.id === activeGroupId;
            const isFocused = group.id === focusedGroupId;
            return (
              <li key={group.id} className="rounded-md">
                <div
                  className={cn(
                    "group/row flex items-start gap-1 rounded-md px-1.5 py-1.5 text-xs transition-colors",
                    isActive ? "bg-accent/70 text-foreground" : "hover:bg-accent/40",
                    isFocused && "ring-1 ring-border",
                  )}
                >
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-label={expanded ? gt`Collapse group` : gt`Expand group`}
                    onClick={() => toggleGroupExpanded(group)}
                    className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {expanded ? (
                      <ChevronDownIcon className="size-3.5" />
                    ) : (
                      <ChevronRightIcon className="size-3.5" />
                    )}
                  </button>

                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onSelectGroup(group)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      >
                        <IntentionGroupIcon
                          group={group}
                          className={
                            group.allViewed ? "text-muted-foreground/70" : "text-muted-foreground"
                          }
                        />
                        <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                          {group.index + 1}.
                        </span>
                        <SharedTooltipTrigger
                          render={
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate font-medium",
                                group.allViewed ? "text-muted-foreground" : "text-foreground",
                              )}
                            >
                              {group.title}
                            </span>
                          }
                          label={
                            <span className="block max-w-xs whitespace-normal">
                              <strong className="font-medium">{group.title}</strong>
                              {group.summary.trim() !== "" ? (
                                <span className="mt-1 block text-muted-foreground">
                                  {group.summary}
                                </span>
                              ) : null}
                            </span>
                          }
                          side="left"
                        />
                        {group.attention !== null ? (
                          <SharedTooltipTrigger
                            render={
                              <span className="flex shrink-0 items-center text-warning-foreground" />
                            }
                            label={
                              <span className="block max-w-xs whitespace-normal">
                                <strong className="font-medium">
                                  {resolve(ATTENTION_LABELS[group.attention.kind])}:
                                </strong>{" "}
                                {group.attention.note}
                              </span>
                            }
                            side="left"
                          >
                            <EyeIcon aria-label={gt`Look closely`} className="size-3" />
                          </SharedTooltipTrigger>
                        ) : null}
                      </button>

                      <div className="hidden shrink-0 items-center gap-0.5 group-hover/row:flex focus-within:flex">
                        {reconciled.groups.length > 1 ? (
                          <SharedTooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-micro"
                                variant={isFocused ? "secondary" : "ghost-muted"}
                                aria-label={
                                  isFocused ? gt`Show all groups` : gt`Focus only this group`
                                }
                                onClick={() => onToggleFocusGroup(isFocused ? null : group.id)}
                              />
                            }
                            label={isFocused ? gt`Show all groups` : gt`Focus only this group`}
                            side="left"
                          >
                            <FilterIcon className="size-3" />
                          </SharedTooltipTrigger>
                        ) : null}
                        {filesViewedEnabled ? (
                          <SharedTooltipTrigger
                            render={
                              <Button
                                type="button"
                                size="icon-micro"
                                variant={group.allViewed ? "secondary" : "ghost-muted"}
                                aria-label={
                                  group.allViewed ? gt`Mark group unviewed` : gt`Mark group viewed`
                                }
                                onClick={() => onToggleGroupViewed(group)}
                              />
                            }
                            label={
                              group.allViewed ? gt`Mark group unviewed` : gt`Mark group viewed`
                            }
                            side="left"
                          >
                            <CheckCheckIcon className="size-3" />
                          </SharedTooltipTrigger>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
                      {filesViewedEnabled ? (
                        <span
                          className={cn(
                            "inline-flex items-center gap-0.5",
                            group.allViewed && "text-success-foreground",
                          )}
                        >
                          {group.allViewed ? <CheckIcon className="size-3" /> : null}
                          {group.viewedCount}/{group.totalFiles}
                        </span>
                      ) : (
                        <span>
                          {gt`${plural(
                            { count: group.totalFiles },
                            {
                              one: part`${{ count: group.totalFiles }} file`,
                              other: part`${{ count: group.totalFiles }} files`,
                            },
                          )}`}
                        </span>
                      )}
                      {group.changedCount > 0 ? (
                        <span className="text-warning-foreground">
                          {gt`${plural(
                            { count: group.changedCount },
                            {
                              one: part`${{ count: group.changedCount }} changed`,
                              other: part`${{ count: group.changedCount }} changed`,
                            },
                          )}`}
                        </span>
                      ) : null}
                      {group.syntheticKind === "new-since-plan" ? (
                        <Badge size="sm" variant="warning">
                          <T context="files added after last grouping">New</T>
                        </Badge>
                      ) : group.kind === "mechanical" ? (
                        <Badge size="sm" variant="secondary">
                          <T context="mechanical intention group">Mechanical</T>
                        </Badge>
                      ) : null}
                      {group.additions > 0 || group.deletions > 0 ? (
                        <PullRequestDiffStat
                          additions={group.additions}
                          deletions={group.deletions}
                          className="ml-auto font-mono text-3xs"
                        />
                      ) : null}
                    </div>
                  </div>
                </div>

                {expanded ? (
                  <ul className="mt-0.5 space-y-0.5 pl-5 pr-1 pb-1">
                    {group.files.map((file) => {
                      const { name, dir } = splitPath(file.path);
                      const status = fileStatusByPath?.get(file.path);
                      return (
                        <li key={file.path}>
                          <button
                            type="button"
                            onClick={() => onSelectFile(file.path)}
                            className="flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-xs text-muted-foreground outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          >
                            <PierreEntryIcon
                              pathValue={file.path}
                              kind="file"
                              theme={resolvedTheme}
                              className={cn("size-3.5 shrink-0", !file.loaded && "opacity-50")}
                            />
                            <SharedTooltipTrigger
                              render={
                                <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                                  <span
                                    className={cn(
                                      "truncate font-mono text-2xs",
                                      file.viewed && !file.stale
                                        ? "text-muted-foreground"
                                        : status === "added"
                                          ? "text-diff-addition-foreground"
                                          : status === "deleted"
                                            ? "text-diff-deletion-foreground"
                                            : "text-foreground",
                                    )}
                                  >
                                    {name}
                                  </span>
                                  {dir !== "" ? (
                                    <span className="min-w-0 truncate text-3xs text-muted-foreground/70">
                                      {dir}
                                    </span>
                                  ) : null}
                                </span>
                              }
                              label={
                                <span className="block max-w-xs whitespace-normal">
                                  <TooltipPath>{file.path}</TooltipPath>
                                  {file.renamedFrom ? (
                                    <span className="mt-1 block text-muted-foreground">
                                      <T>
                                        Renamed from <Var>{file.renamedFrom}</Var>
                                      </T>
                                    </span>
                                  ) : null}
                                  {file.note ? (
                                    <span className="mt-1 block text-muted-foreground">
                                      {file.note}
                                    </span>
                                  ) : null}
                                </span>
                              }
                              side="left"
                            />
                            {file.stale ? (
                              <span className="shrink-0 text-3xs font-medium text-warning-foreground">
                                <T context="file changed since viewed">Changed</T>
                              </span>
                            ) : file.viewed ? (
                              <CheckIcon
                                aria-label={gt({ context: "file marked as viewed" })`Viewed`}
                                className="size-3 shrink-0 text-success-foreground"
                              />
                            ) : null}
                            {file.additions > 0 || file.deletions > 0 ? (
                              <PullRequestDiffStat
                                additions={file.additions}
                                deletions={file.deletions}
                                className="shrink-0 font-mono text-3xs"
                              />
                            ) : null}
                          </button>
                        </li>
                      );
                    })}

                    {group.alsoTouches.map((touch) => {
                      const { name } = splitPath(touch.path);
                      return (
                        <li key={`touch:${touch.path}:${touch.line ?? 0}`}>
                          <button
                            type="button"
                            onClick={() => onSelectTouch(touch.path, touch.line)}
                            className="flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-2xs text-muted-foreground/80 outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          >
                            <CornerDownRightIcon
                              aria-hidden
                              className="size-3 shrink-0 opacity-70"
                            />
                            <PierreEntryIcon
                              pathValue={touch.path}
                              kind="file"
                              theme={resolvedTheme}
                              className="size-3.5 shrink-0 opacity-80"
                            />
                            <SharedTooltipTrigger
                              render={
                                <span className="min-w-0 flex-1 truncate font-mono italic">
                                  {touch.line !== undefined ? `${name}:${touch.line}` : name}
                                </span>
                              }
                              label={
                                <span className="block max-w-xs whitespace-normal">
                                  <span className="block text-muted-foreground">
                                    <T>Also touches</T>
                                  </span>
                                  <TooltipPath>
                                    {touch.line !== undefined
                                      ? `${touch.path}:${touch.line}`
                                      : touch.path}
                                  </TooltipPath>
                                  {touch.note ? (
                                    <span className="mt-1 block text-muted-foreground">
                                      {touch.note}
                                    </span>
                                  ) : null}
                                </span>
                              }
                              side="left"
                            />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      </nav>
      {footer}
    </div>
  );
}
