import type {
  ReconciledIntentionGroup,
  ReconciledIntentionPlan,
} from "@t3tools/client-runtime/pull-request-intentions";
import type { PullRequestReviewGuideAttention } from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  CheckCheckIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CornerDownRightIcon,
  EyeIcon,
  FileIcon,
  FilterIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TooltipPath } from "../ui/tooltip";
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

export function PullRequestIntentionTree({
  reconciled,
  activeGroupId,
  focusedGroupId,
  filesViewedEnabled,
  scopeKey,
  onSelectGroup,
  onToggleFocusGroup,
  onToggleGroupViewed,
  onSelectFile,
  onSelectTouch,
  footer,
}: {
  readonly reconciled: ReconciledIntentionPlan;
  readonly activeGroupId: string | null;
  readonly focusedGroupId: string | null;
  readonly filesViewedEnabled: boolean;
  readonly scopeKey: string;
  readonly onSelectGroup: (group: ReconciledIntentionGroup) => void;
  readonly onToggleFocusGroup: (groupId: string | null) => void;
  readonly onToggleGroupViewed: (group: ReconciledIntentionGroup) => void;
  readonly onSelectFile: (path: string) => void;
  readonly onSelectTouch: (path: string, line?: number) => void;
  readonly footer?: ReactNode;
}) {
  const gt = useGT();
  const resolve = useMessages();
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
        className="flex h-10 min-h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-background px-2 text-xs text-muted-foreground"
        data-surface-subheader
      >
        <span className="px-1 font-medium text-foreground">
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

                  <button
                    type="button"
                    onClick={() => onSelectGroup(group)}
                    className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    <div className="flex items-center gap-1.5">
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
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100">
                    {reconciled.groups.length > 1 ? (
                      <SharedTooltipTrigger
                        render={
                          <Button
                            type="button"
                            size="icon-micro"
                            variant={isFocused ? "secondary" : "ghost-muted"}
                            aria-label={isFocused ? gt`Show all groups` : gt`Focus only this group`}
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
                        label={group.allViewed ? gt`Mark group unviewed` : gt`Mark group viewed`}
                        side="left"
                      >
                        <CheckCheckIcon className="size-3" />
                      </SharedTooltipTrigger>
                    ) : null}
                  </div>
                </div>

                {expanded ? (
                  <ul className="mt-0.5 space-y-0.5 pl-5 pr-1 pb-1">
                    {group.files.map((file) => {
                      const { name, dir } = splitPath(file.path);
                      return (
                        <li key={file.path}>
                          <button
                            type="button"
                            onClick={() => onSelectFile(file.path)}
                            className="flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-xs text-muted-foreground outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          >
                            <FileIcon
                              aria-hidden
                              className={cn("size-3 shrink-0", !file.loaded && "opacity-50")}
                            />
                            <SharedTooltipTrigger
                              render={
                                <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                                  <span
                                    className={cn(
                                      "truncate font-mono text-2xs",
                                      file.viewed && !file.stale
                                        ? "text-muted-foreground"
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
