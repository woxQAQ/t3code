import type {
  PullRequestIntentionGroup,
  PullRequestIntentionGroupKind,
  PullRequestIntentionPlan,
  PullRequestIntentionTouch,
  PullRequestReviewGuideAttention,
} from "@t3tools/contracts";
import {
  bucketFallbackPaths,
  classifyIntentionRule,
  guideStopGroupId,
  INTENTION_RULE_ORDER,
  INTENTION_RULE_SPECS,
  projectIntentionGroupsFromGuide,
  selectBestIntentionPlan,
  type IntentionRuleKey,
} from "@t3tools/shared/pullRequestIntentions";
import { mFallback, msg, type M } from "gt-i18n";

import { orderByImportsAndTier } from "./diffFileOrder.ts";

export {
  classifyIntentionRule,
  guideStopGroupId,
  projectIntentionGroupsFromGuide,
  selectBestIntentionPlan,
};
export type { IntentionRuleKey };

export type IntentionGroupSource = "guide" | "fast" | "heuristic";

export interface OrderableIntentionDiffFile {
  readonly path: string;
  readonly previousPath?: string | null | undefined;
  readonly additionLines: ReadonlyArray<string>;
  readonly deletionLines: ReadonlyArray<string>;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly isBinary?: boolean | undefined;
}

export interface ReconcileFileDescriptor {
  readonly path: string;
  readonly previousPath?: string | null | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly viewed?: boolean | undefined;
  readonly stale?: boolean | undefined;
}

export interface ReconciledIntentionFile {
  readonly path: string;
  readonly note?: string | undefined;
  readonly loaded: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly viewed: boolean;
  readonly stale: boolean;
  readonly addedSincePlan: boolean;
  readonly renamedFrom?: string | undefined;
}

export interface ReconciledIntentionGroup {
  readonly id: string;
  readonly index: number;
  readonly title: string;
  readonly summary: string;
  readonly kind: PullRequestIntentionGroupKind;
  readonly attention: PullRequestReviewGuideAttention | null;
  readonly syntheticKind: "new-since-plan" | "fallback" | null;
  readonly files: ReadonlyArray<ReconciledIntentionFile>;
  readonly alsoTouches: ReadonlyArray<PullRequestIntentionTouch>;
  readonly totalFiles: number;
  readonly viewedCount: number;
  readonly changedCount: number;
  readonly additions: number;
  readonly deletions: number;
  readonly allViewed: boolean;
}

export interface ReconciledIntentionPlan {
  readonly source: IntentionGroupSource;
  readonly planHeadSha: string | null;
  readonly currentHeadSha: string | null;
  readonly stale: boolean;
  readonly addedSincePlanCount: number;
  readonly changedSincePlanCount: number;
  readonly groups: ReadonlyArray<ReconciledIntentionGroup>;
  readonly groupByPath: ReadonlyMap<string, ReconciledIntentionGroup>;
  readonly fileNoteByPath: ReadonlyMap<string, string>;
}

export const NEW_SINCE_PLAN_GROUP_ID = "__new_since_plan__";

function localizedRuleCopy(
  key: IntentionRuleKey,
  resolve: M,
): { readonly title: string; readonly summary: string } {
  switch (key) {
    case "code":
      return {
        title: resolve(msg("Code")),
        summary: resolve(msg("Source code changes.")),
      };
    case "tests":
      return {
        title: resolve(msg("Tests")),
        summary: resolve(msg("Tests, fixtures, mocks, and snapshots.")),
      };
    case "config":
      return {
        title: resolve(msg("Config")),
        summary: resolve(msg("Build, CI, and tooling configuration.")),
      };
    case "deps":
      return {
        title: resolve(msg("Dependencies")),
        summary: resolve(msg("Dependency manifests and workspace setup.")),
      };
    case "docs":
      return {
        title: resolve(msg("Docs")),
        summary: resolve(msg("Documentation updates.")),
      };
    case "i18n":
      return {
        title: resolve(msg("Translations")),
        summary: resolve(msg("Localization and translation catalog updates.")),
      };
    case "generated":
      return {
        title: resolve(msg("Generated")),
        summary: resolve(msg("Lockfiles and generated output.")),
      };
    case "other":
      return {
        title: resolve(msg("Other")),
        summary: resolve(msg("Binary assets and other non-source files.")),
      };
  }
}

/**
 * Layer 4 pure-code fallback (0ms, no model): partitions changed files into flat,
 * deterministic role groups (Code, Tests, Config, Dependencies, Docs, Translations,
 * Generated, Other) without splitting by directory.
 */
export function buildHeuristicIntentionGroups(
  files: ReadonlyArray<OrderableIntentionDiffFile>,
  resolve: M = mFallback,
): ReadonlyArray<PullRequestIntentionGroup> {
  if (files.length === 0) return [];

  const uniqueFiles: OrderableIntentionDiffFile[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (!seen.has(file.path)) {
      seen.add(file.path);
      uniqueFiles.push(file);
    }
  }

  const filesByRule = new Map<IntentionRuleKey, OrderableIntentionDiffFile[]>();
  for (const file of uniqueFiles) {
    const key = classifyIntentionRule(file.path, { isBinary: file.isBinary });
    const list = filesByRule.get(key);
    if (list === undefined) filesByRule.set(key, [file]);
    else list.push(file);
  }

  const groups: PullRequestIntentionGroup[] = [];
  for (const key of INTENTION_RULE_ORDER) {
    const matched = filesByRule.get(key);
    if (matched === undefined || matched.length === 0) continue;
    const spec = INTENTION_RULE_SPECS[key];
    const copy = localizedRuleCopy(key, resolve);
    const ordered = key === "code" ? orderByImportsAndTier(matched, (file) => file.path) : matched;
    groups.push({
      id: `rule-${spec.id}`,
      title: copy.title,
      summary: copy.summary,
      kind: spec.kind,
      attention: null,
      files: ordered.map((file) => ({ path: file.path })),
      alsoTouches: [],
    });
  }

  return groups;
}

function localizedFallbackBucket(
  ruleKey: IntentionRuleKey,
  resolve: M,
): { readonly title: string; readonly summary: string } {
  if (ruleKey === "code") {
    return {
      title: resolve(msg("Other changes")),
      summary: resolve(msg("Additional source changes not placed in an earlier group.")),
    };
  }
  return localizedRuleCopy(ruleKey, resolve);
}

/**
 * Reconciles a plan or heuristic groups against current diff files (0ms): follows renames,
 * drops reverted files, keeps unloaded paged files clickable, and surfaces new files at top when stale.
 */
export function reconcileIntentionGroups(input: {
  readonly plan: PullRequestIntentionPlan | null;
  readonly heuristicGroups?: ReadonlyArray<PullRequestIntentionGroup>;
  readonly currentFiles: ReadonlyArray<ReconcileFileDescriptor>;
  readonly currentHeadSha?: string | null | undefined;
  readonly isPartialList?: boolean | undefined;
  readonly isPathHidden?: ((path: string) => boolean) | undefined;
  readonly isPathViewed?: ((path: string) => boolean) | undefined;
  readonly isPathStale?: ((path: string) => boolean) | undefined;
  readonly omittedStatsByPath?:
    | ReadonlyMap<string, { readonly additions: number; readonly deletions: number }>
    | undefined;
  readonly resolve?: M | undefined;
}): ReconciledIntentionPlan {
  const {
    plan,
    heuristicGroups = [],
    currentFiles,
    currentHeadSha = null,
    isPartialList = false,
    isPathHidden,
    isPathViewed,
    isPathStale,
    omittedStatsByPath,
    resolve = mFallback,
  } = input;

  const source: IntentionGroupSource = plan === null ? "heuristic" : plan.source;
  const planHeadSha = plan?.headSha ?? null;
  const stale = plan !== null && currentHeadSha !== null && plan.headSha !== currentHeadSha;
  const rawGroups = plan === null ? heuristicGroups : plan.groups;

  const currentByPath = new Map<string, ReconcileFileDescriptor>();
  const currentByPreviousPath = new Map<string, ReconcileFileDescriptor>();
  for (const file of currentFiles) {
    if (!currentByPath.has(file.path)) currentByPath.set(file.path, file);
    if (
      file.previousPath &&
      file.previousPath !== file.path &&
      !currentByPreviousPath.has(file.previousPath)
    ) {
      currentByPreviousPath.set(file.previousPath, file);
    }
  }

  const viewedOf = (path: string, descriptor?: ReconcileFileDescriptor) =>
    descriptor?.viewed ?? isPathViewed?.(path) ?? false;
  const staleOf = (path: string, descriptor?: ReconcileFileDescriptor) =>
    descriptor?.stale ?? isPathStale?.(path) ?? false;

  const assigned = new Set<string>();
  const renamedTargets = new Map<string, string>();
  const intermediateGroups: Array<{
    readonly id: string;
    readonly title: string;
    readonly summary: string;
    readonly kind: PullRequestIntentionGroupKind;
    readonly attention: PullRequestReviewGuideAttention | null;
    readonly syntheticKind: "new-since-plan" | "fallback" | null;
    readonly files: ReconciledIntentionFile[];
    readonly alsoTouches: ReadonlyArray<PullRequestIntentionTouch>;
  }> = [];

  for (const group of rawGroups) {
    const resolvedFiles: ReconciledIntentionFile[] = [];
    for (const plannedFile of group.files) {
      const exact = currentByPath.get(plannedFile.path);
      if (exact !== undefined) {
        if (isPathHidden?.(exact.path) === true || assigned.has(exact.path)) continue;
        assigned.add(exact.path);
        const omitted = omittedStatsByPath?.get(exact.path);
        resolvedFiles.push({
          path: exact.path,
          ...(plannedFile.note === undefined ? {} : { note: plannedFile.note }),
          loaded: true,
          additions: exact.additions ?? omitted?.additions ?? 0,
          deletions: exact.deletions ?? omitted?.deletions ?? 0,
          viewed: viewedOf(exact.path, exact),
          stale: staleOf(exact.path, exact),
          addedSincePlan: false,
        });
        continue;
      }

      const renamed = currentByPreviousPath.get(plannedFile.path);
      if (renamed !== undefined) {
        renamedTargets.set(plannedFile.path, renamed.path);
        if (isPathHidden?.(renamed.path) === true || assigned.has(renamed.path)) continue;
        assigned.add(renamed.path);
        const omitted = omittedStatsByPath?.get(renamed.path);
        resolvedFiles.push({
          path: renamed.path,
          ...(plannedFile.note === undefined ? {} : { note: plannedFile.note }),
          loaded: true,
          additions: renamed.additions ?? omitted?.additions ?? 0,
          deletions: renamed.deletions ?? omitted?.deletions ?? 0,
          viewed: viewedOf(renamed.path, renamed),
          stale: staleOf(renamed.path, renamed),
          addedSincePlan: false,
          renamedFrom: plannedFile.path,
        });
        continue;
      }

      // While paged diff slices are still loading, keep server-planned files visible in the tree.
      if (
        isPartialList &&
        !assigned.has(plannedFile.path) &&
        isPathHidden?.(plannedFile.path) !== true
      ) {
        assigned.add(plannedFile.path);
        const omitted = omittedStatsByPath?.get(plannedFile.path);
        resolvedFiles.push({
          path: plannedFile.path,
          ...(plannedFile.note === undefined ? {} : { note: plannedFile.note }),
          loaded: false,
          additions: omitted?.additions ?? 0,
          deletions: omitted?.deletions ?? 0,
          viewed: viewedOf(plannedFile.path),
          stale: staleOf(plannedFile.path),
          addedSincePlan: false,
        });
      }
    }

    if (resolvedFiles.length === 0) continue;

    const ownedInGroup = new Set(resolvedFiles.map((file) => file.path));
    const seenTouchPaths = new Set<string>();
    const touches: PullRequestIntentionTouch[] = [];
    for (const touch of group.alsoTouches) {
      const targetPath = currentByPath.has(touch.path)
        ? touch.path
        : (renamedTargets.get(touch.path) ??
          currentByPreviousPath.get(touch.path)?.path ??
          (isPartialList ? touch.path : null));
      if (
        targetPath === null ||
        isPathHidden?.(targetPath) === true ||
        ownedInGroup.has(targetPath) ||
        seenTouchPaths.has(targetPath)
      ) {
        continue;
      }
      seenTouchPaths.add(targetPath);
      touches.push({
        path: targetPath,
        ...(touch.line === undefined ? {} : { line: touch.line }),
        ...(touch.note === undefined ? {} : { note: touch.note }),
      });
    }

    intermediateGroups.push({
      id: group.id,
      title: group.title,
      summary: group.summary,
      kind: group.kind,
      attention: group.attention,
      syntheticKind: null,
      files: resolvedFiles,
      alsoTouches: touches,
    });
  }

  const unassigned = currentFiles.filter(
    (file) => !assigned.has(file.path) && isPathHidden?.(file.path) !== true,
  );
  let addedSincePlanCount = 0;

  if (unassigned.length > 0) {
    if (stale && planHeadSha !== null) {
      addedSincePlanCount = unassigned.length;
      const newGroupFiles: ReconciledIntentionFile[] = unassigned.map((file) => {
        const omitted = omittedStatsByPath?.get(file.path);
        return {
          path: file.path,
          loaded: true,
          additions: file.additions ?? omitted?.additions ?? 0,
          deletions: file.deletions ?? omitted?.deletions ?? 0,
          viewed: viewedOf(file.path, file),
          stale: staleOf(file.path, file),
          addedSincePlan: true,
        };
      });
      intermediateGroups.unshift({
        id: NEW_SINCE_PLAN_GROUP_ID,
        title: resolve(msg`New since ${{ sha: planHeadSha.slice(0, 7) }}`),
        summary: resolve(
          msg`Files added after the last grouping at ${{ sha: planHeadSha.slice(0, 7) }}. Update groups to place them.`,
        ),
        kind: "core",
        attention: null,
        syntheticKind: "new-since-plan",
        files: newGroupFiles,
        alsoTouches: [],
      });
    } else {
      const existingIds = new Set(intermediateGroups.map((group) => group.id));
      for (const bucket of bucketFallbackPaths(unassigned.map((file) => file.path))) {
        let id = bucket.id;
        let suffix = 2;
        while (existingIds.has(id)) {
          id = `${bucket.id}-${suffix}`;
          suffix += 1;
        }
        existingIds.add(id);
        const copy = localizedFallbackBucket(bucket.ruleKey, resolve);
        const files: ReconciledIntentionFile[] = bucket.paths.map((path) => {
          const descriptor = currentByPath.get(path);
          const omitted = omittedStatsByPath?.get(path);
          return {
            path,
            loaded: true,
            additions: descriptor?.additions ?? omitted?.additions ?? 0,
            deletions: descriptor?.deletions ?? omitted?.deletions ?? 0,
            viewed: viewedOf(path, descriptor),
            stale: staleOf(path, descriptor),
            addedSincePlan: false,
          };
        });
        intermediateGroups.push({
          id,
          title: copy.title,
          summary: copy.summary,
          kind: bucket.kind,
          attention: null,
          syntheticKind: "fallback",
          files,
          alsoTouches: [],
        });
      }
    }
  }

  const groupByPath = new Map<string, ReconciledIntentionGroup>();
  const fileNoteByPath = new Map<string, string>();
  let changedSincePlanCount = 0;

  const groups: ReconciledIntentionGroup[] = intermediateGroups.map((group, index) => {
    let viewedCount = 0;
    let changedCount = 0;
    let additions = 0;
    let deletions = 0;
    for (const file of group.files) {
      if (file.viewed && !file.stale) viewedCount += 1;
      if (file.stale) changedCount += 1;
      additions += file.additions;
      deletions += file.deletions;
      if (file.note !== undefined) fileNoteByPath.set(file.path, file.note);
    }
    changedSincePlanCount += changedCount;
    const finalized: ReconciledIntentionGroup = {
      id: group.id,
      index,
      title: group.title,
      summary: group.summary,
      kind: group.kind,
      attention: group.attention,
      syntheticKind: group.syntheticKind,
      files: group.files,
      alsoTouches: group.alsoTouches,
      totalFiles: group.files.length,
      viewedCount,
      changedCount,
      additions,
      deletions,
      allViewed: group.files.length > 0 && viewedCount === group.files.length && changedCount === 0,
    };
    for (const file of group.files) {
      groupByPath.set(file.path, finalized);
    }
    return finalized;
  });

  return {
    source,
    planHeadSha,
    currentHeadSha,
    stale,
    addedSincePlanCount,
    changedSincePlanCount,
    groups,
    groupByPath,
    fileNoteByPath,
  };
}

/**
 * Orders diff items by intention group index, preserving dependency-topological & paired-test
 * review order (`orderDiffFilesForReview`) within each group. Optionally focuses a single group.
 */
export function orderFilesByIntention<
  F extends {
    readonly additionLines: ReadonlyArray<string>;
    readonly deletionLines: ReadonlyArray<string>;
  },
>(
  files: ReadonlyArray<F>,
  reconciled: ReconciledIntentionPlan,
  pathOf: (file: F) => string,
  focusedGroupId?: string | null,
): ReadonlyArray<F> {
  const focusedGroup =
    focusedGroupId != null
      ? reconciled.groups.find((group) => group.id === focusedGroupId)
      : undefined;

  if (focusedGroup !== undefined) {
    const allowed = new Set(focusedGroup.files.map((file) => file.path));
    return orderByImportsAndTier(
      files.filter((file) => allowed.has(pathOf(file))),
      pathOf,
    );
  }

  const byGroupIndex = new Map<number, F[]>();
  const unmatched: F[] = [];

  for (const file of files) {
    const group = reconciled.groupByPath.get(pathOf(file));
    if (group === undefined) {
      unmatched.push(file);
    } else {
      const bucket = byGroupIndex.get(group.index);
      if (bucket === undefined) byGroupIndex.set(group.index, [file]);
      else bucket.push(file);
    }
  }

  const ordered: F[] = [];
  for (let index = 0; index < reconciled.groups.length; index += 1) {
    const bucket = byGroupIndex.get(index);
    if (bucket === undefined || bucket.length === 0) continue;
    ordered.push(...orderByImportsAndTier(bucket, pathOf));
  }
  if (unmatched.length > 0) {
    ordered.push(...orderByImportsAndTier(unmatched, pathOf));
  }
  return ordered;
}
