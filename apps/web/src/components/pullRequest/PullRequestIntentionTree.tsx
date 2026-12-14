import type {
  ReconciledIntentionGroup,
  ReconciledIntentionPlan,
} from "@t3tools/client-runtime/pull-request-intentions";
import type { PullRequestIntentionRun } from "@t3tools/contracts";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  CheckCheckIcon,
  CheckIcon,
  CornerDownRightIcon,
  EyeIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import { cn } from "~/lib/utils";

import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { DiffFileTree, type DiffFileTreeEntry } from "../diffs/DiffFileTree";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { TooltipPath } from "../ui/tooltip";
import {
  ATTENTION_LABELS,
  formatIntentionElapsed,
  formatIntentionModelLabel,
  formatIntentionStreamSize,
  IntentionGroupIcon,
  useIntentionElapsedSeconds,
  ViewedProgressRing,
} from "./PullRequestIntentionBar";
import { PullRequestDiffStat } from "./pullRequestPresentation";

function splitPath(path: string): { readonly name: string; readonly dir: string } {
  const slash = path.lastIndexOf("/");
  if (slash === -1) return { name: path, dir: "" };
  return { name: path.slice(slash + 1), dir: path.slice(0, slash) };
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
      className="shrink-0 space-y-1.5 border-b border-border/60 bg-muted/35 px-3 py-2.5 text-xs"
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
  activeGroup,
  filesViewedEnabled,
  scopeKey,
  fileEntriesByPath,
  run = null,
  running = false,
  failure = null,
  canGenerate = false,
  onToggleGroupViewed,
  onSelectFile,
  onSelectTouch,
  onRegenerateIntentions,
  footer,
}: {
  readonly reconciled: ReconciledIntentionPlan;
  readonly activeGroup: ReconciledIntentionGroup | null;
  readonly filesViewedEnabled: boolean;
  readonly scopeKey: string;
  readonly fileEntriesByPath: ReadonlyMap<string, DiffFileTreeEntry>;
  readonly run?: PullRequestIntentionRun | null | undefined;
  readonly running?: boolean | undefined;
  readonly failure?: string | null | undefined;
  readonly canGenerate?: boolean | undefined;
  readonly onToggleGroupViewed: (group: ReconciledIntentionGroup) => void;
  readonly onSelectFile: (path: string) => void;
  readonly onSelectTouch: (path: string, line?: number) => void;
  readonly onRegenerateIntentions?: (() => void) | undefined;
  readonly footer?: ReactNode;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const resolvedTheme = useRenderedAppearance();

  const scopedEntries: ReadonlyArray<DiffFileTreeEntry> =
    activeGroup === null
      ? []
      : activeGroup.files.map(
          (file) =>
            fileEntriesByPath.get(file.path) ?? {
              path: file.path,
              status: "modified",
              additions: file.additions,
              deletions: file.deletions,
            },
        );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      {running ? (
        <IntentionProgressBanner
          run={run?._tag === "Running" ? run : null}
          reconciledSource={reconciled.source}
        />
      ) : failure !== null ? (
        <div
          data-slot="pr-intention-failure"
          className="shrink-0 space-y-1.5 border-b border-border/60 bg-warning/8 px-3 py-2.5 text-xs"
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
      ) : null}

      {activeGroup !== null ? (
        <div
          data-slot="pr-intention-group-header"
          className="max-h-[calc(100%-9rem)] shrink-0 space-y-2 overflow-y-auto border-b border-border/60 px-3 py-2.5"
        >
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-start gap-1.5">
              <IntentionGroupIcon
                group={activeGroup}
                className="mt-0.5 size-4 shrink-0 text-foreground"
              />
              <h2 className="min-w-0 break-words text-sm leading-snug font-semibold text-foreground">
                {activeGroup.title}
              </h2>
            </div>
            {filesViewedEnabled ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-micro"
                    variant={activeGroup.allViewed ? "secondary" : "ghost-muted"}
                    aria-label={activeGroup.allViewed ? gt`Unmark group` : gt`Mark group viewed`}
                    onClick={() => onToggleGroupViewed(activeGroup)}
                  />
                }
                label={
                  activeGroup.allViewed
                    ? gt`Mark all files in this group unviewed`
                    : gt`Mark all files in this group viewed`
                }
                side="right"
              >
                <CheckCheckIcon className="size-3.5" />
              </SharedTooltipTrigger>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground tabular-nums">
            {activeGroup.additions > 0 || activeGroup.deletions > 0 ? (
              <PullRequestDiffStat
                additions={activeGroup.additions}
                deletions={activeGroup.deletions}
                className="font-mono"
              />
            ) : null}
            <span>
              {gt`${plural(
                { count: activeGroup.totalFiles },
                {
                  one: part`${{ count: activeGroup.totalFiles }} file`,
                  other: part`${{ count: activeGroup.totalFiles }} files`,
                },
              )}`}
            </span>
            {filesViewedEnabled ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1",
                  activeGroup.allViewed && "text-success-foreground",
                )}
              >
                <ViewedProgressRing
                  viewed={activeGroup.viewedCount}
                  total={activeGroup.totalFiles}
                />
                <span>
                  {activeGroup.viewedCount}/{activeGroup.totalFiles}
                </span>
              </span>
            ) : null}
            {activeGroup.changedCount > 0 ? (
              <span className="text-warning-foreground">
                {gt`${plural(
                  { count: activeGroup.changedCount },
                  {
                    one: part`${{ count: activeGroup.changedCount }} changed`,
                    other: part`${{ count: activeGroup.changedCount }} changed`,
                  },
                )}`}
              </span>
            ) : null}
            {activeGroup.syntheticKind === "new-since-plan" ? (
              <Badge size="sm" variant="warning">
                <T context="files added after last grouping">New</T>
              </Badge>
            ) : activeGroup.kind === "mechanical" ? (
              <Badge size="sm" variant="secondary">
                <T context="mechanical intention group">Mechanical</T>
              </Badge>
            ) : null}
          </div>

          {activeGroup.summary.trim() !== "" ? (
            <p className="break-words text-xs leading-relaxed text-muted-foreground">
              {activeGroup.summary}
            </p>
          ) : null}

          {activeGroup.attention !== null ? (
            <div className="flex min-w-0 items-start gap-1.5 rounded-md border border-warning/30 bg-warning/8 px-2 py-1.5 text-2xs text-warning-foreground">
              <EyeIcon aria-hidden className="mt-0.5 size-3 shrink-0" />
              <span className="min-w-0 break-words leading-snug">
                <strong className="font-medium">
                  {resolve(ATTENTION_LABELS[activeGroup.attention.kind])}:
                </strong>{" "}
                {activeGroup.attention.note}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      <DiffFileTree
        hideHeader
        ariaLabel={
          activeGroup !== null
            ? gt`${{ title: activeGroup.title }} files`
            : gt`Pull request intention group files`
        }
        entries={scopedEntries}
        expansionKey={activeGroup !== null ? `${scopeKey}:${activeGroup.id}` : scopeKey}
        onSelectFile={onSelectFile}
        footer={
          activeGroup !== null && activeGroup.alsoTouches.length > 0 ? (
            <div className="shrink-0 border-t border-border/60 px-2 py-1.5">
              <p className="px-1.5 pb-1 text-3xs font-medium text-muted-foreground">
                <T>Also touches</T>
              </p>
              <ul className="space-y-0.5">
                {activeGroup.alsoTouches.map((touch) => {
                  const { name } = splitPath(touch.path);
                  return (
                    <li key={`touch:${touch.path}:${touch.line ?? 0}`}>
                      <button
                        type="button"
                        onClick={() => onSelectTouch(touch.path, touch.line)}
                        className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-2xs text-muted-foreground/85 outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      >
                        <CornerDownRightIcon aria-hidden className="size-3 shrink-0 opacity-70" />
                        <PierreEntryIcon
                          pathValue={touch.path}
                          kind="file"
                          theme={resolvedTheme}
                          className="size-3.5 shrink-0 opacity-85"
                        />
                        <SharedTooltipTrigger
                          render={
                            <span className="min-w-0 flex-1 truncate font-mono italic">
                              {touch.line !== undefined ? `${name}:${touch.line}` : name}
                            </span>
                          }
                          label={
                            <span className="block max-w-xs whitespace-normal">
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
                          side="right"
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
              {footer}
            </div>
          ) : (
            footer
          )
        }
      />
    </div>
  );
}
