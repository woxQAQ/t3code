import type {
  PullRequestIntentionGroup,
  PullRequestIntentionGroupKind,
  PullRequestIntentionPlan,
  PullRequestIntentionTouch,
  PullRequestReviewGuideAttention,
} from "@t3tools/contracts";
import { classifyChangedFile } from "@t3tools/shared/changedFileKind";
import {
  bucketFallbackPaths,
  guideStopGroupId,
  projectIntentionGroupsFromGuide,
  selectBestIntentionPlan,
} from "@t3tools/shared/pullRequestIntentions";
import { mFallback, msg, type M } from "gt-i18n";

import {
  extractDiffFileImports,
  findTestedSourcePath,
  orderDiffFilesForReview,
} from "./diffFileOrder.ts";

export { guideStopGroupId, projectIntentionGroupsFromGuide, selectBestIntentionPlan };

export type IntentionGroupSource = "guide" | "fast" | "heuristic";

export interface OrderableIntentionDiffFile {
  readonly path: string;
  readonly previousPath?: string | null | undefined;
  readonly additionLines: ReadonlyArray<string>;
  readonly deletionLines: ReadonlyArray<string>;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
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

const LAYER_RANK_PATTERNS: ReadonlyArray<readonly [RegExp, number]> = [
  [/^packages\/contracts\//, 0],
  [/^packages\/shared\//, 1],
  [/^packages\/[^/]*core\//, 2],
  [/^packages\/provider-/, 3],
  [/^packages\/source-control-/, 3],
  [/^apps\/server\//, 4],
  [/^packages\/client-runtime\//, 5],
  [/^apps\/web\//, 6],
  [/^apps\/desktop\//, 7],
];

function pathLayerRank(path: string): number {
  for (const [pattern, rank] of LAYER_RANK_PATTERNS) {
    if (pattern.test(path)) return rank;
  }
  return 5;
}

function areaKey(path: string): string {
  const parts = path.split("/");
  if (parts.length <= 1) return "__root__";
  if ((parts[0] === "packages" || parts[0] === "apps") && parts.length >= 3) {
    if (parts[2] === "src" && parts.length >= 5) {
      return `${parts[0]}/${parts[1]}/${parts[3]}`;
    }
    return `${parts[0]}/${parts[1]}`;
  }
  return parts.length >= 3 ? `${parts[0]}/${parts[1]}` : parts[0]!;
}

function humanizeSegment(segment: string): string {
  return segment
    .replace(/[-_]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim();
}

function heuristicGroupTitle(paths: ReadonlyArray<string>, resolve: M): string {
  if (paths.length === 0) return resolve(msg("Other changes"));
  const areas = [...new Set(paths.map(areaKey))];
  if (areas.length === 1) {
    const area = areas[0]!;
    if (area === "__root__") return resolve(msg("Configuration & root files"));
    const segments = area.split("/");
    const last = segments.at(-1) ?? area;
    const parent = segments.length >= 2 ? segments.at(-2) : null;
    if (parent && parent !== "packages" && parent !== "apps") {
      return `${humanizeSegment(parent)}: ${humanizeSegment(last)}`;
    }
    const label = humanizeSegment(last);
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  const topStems = new Map<string, number>();
  for (const path of paths) {
    const name = (path.split("/").at(-1) ?? "").replace(/\.[^.]+$/, "");
    const clean = name.replace(/\.(logic|browser|integration|test|spec)$/i, "");
    if (clean.length >= 3 && clean !== "index") {
      topStems.set(clean, (topStems.get(clean) ?? 0) + 1);
    }
  }
  const sharedStem = [...topStems.entries()].sort((a, b) => b[1] - a[1])[0];
  if (sharedStem && sharedStem[1] >= 2) {
    const label = humanizeSegment(sharedStem[0]);
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  const firstArea = areas.sort((a, b) => pathLayerRank(`${a}/x`) - pathLayerRank(`${b}/x`))[0]!;
  if (firstArea === "__root__") return resolve(msg("Configuration & root files"));
  const label = humanizeSegment(firstArea.split("/").at(-1) ?? firstArea);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function slugifyId(input: string, existing: Set<string>): string {
  const base =
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "group";
  let candidate = base;
  let index = 2;
  while (existing.has(candidate)) {
    candidate = `${base}-${index}`;
    index += 1;
  }
  existing.add(candidate);
  return candidate;
}

/**
 * Layer 4 pure-code fallback (0ms, no model): clusters changed files by intra-PR JS/TS import
 * connectivity, pairs matching tests with their source, and places docs and generated/lockfiles
 * in dedicated trailing groups.
 */
export function buildHeuristicIntentionGroups(
  files: ReadonlyArray<OrderableIntentionDiffFile>,
  resolve: M = mFallback,
): ReadonlyArray<PullRequestIntentionGroup> {
  if (files.length === 0) return [];

  const uniquePaths: string[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (!seen.has(file.path)) {
      seen.add(file.path);
      uniquePaths.push(file.path);
    }
  }

  const codePaths: string[] = [];
  const testPaths: string[] = [];
  const mockPaths: string[] = [];
  const docsPaths: string[] = [];
  const generatedPaths: string[] = [];

  for (const path of uniquePaths) {
    const kind = classifyChangedFile(path);
    if (kind === "generated" || (kind === "mocks" && path.toLowerCase().endsWith(".snap"))) {
      generatedPaths.push(path);
    } else if (kind === "docs") {
      docsPaths.push(path);
    } else if (kind === "tests") {
      testPaths.push(path);
    } else if (kind === "mocks") {
      mockPaths.push(path);
    } else {
      codePaths.push(path);
    }
  }

  // Build undirected connected components over code files from intra-PR import edges.
  const imports = extractDiffFileImports(files, (file) => file.path);
  const codeSet = new Set(codePaths);
  const adjacency = new Map<string, Set<string>>();
  for (const path of codePaths) adjacency.set(path, new Set());
  for (const [from, targets] of imports) {
    if (!codeSet.has(from)) continue;
    for (const target of targets) {
      if (!codeSet.has(target)) continue;
      adjacency.get(from)!.add(target);
      adjacency.get(target)!.add(from);
    }
  }

  const visited = new Set<string>();
  const connectedComponents: string[][] = [];
  const isolated: string[] = [];
  for (const path of codePaths) {
    if (visited.has(path)) continue;
    const component: string[] = [];
    const queue = [path];
    visited.add(path);
    while (queue.length > 0) {
      const current = queue.shift()!;
      component.push(current);
      for (const neighbor of adjacency.get(current) ?? []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push(neighbor);
        }
      }
    }
    if (component.length > 1) connectedComponents.push(component);
    else isolated.push(component[0]!);
  }

  // Cluster isolated code files by shared package/directory area so they don't explode into 1-file groups.
  const isolatedByArea = new Map<string, string[]>();
  for (const path of isolated) {
    const key = areaKey(path);
    const list = isolatedByArea.get(key);
    if (list === undefined) isolatedByArea.set(key, [path]);
    else list.push(path);
  }
  const codeClusters: Array<{ paths: string[]; isConnected: boolean }> = [
    ...connectedComponents.map((paths) => ({ paths, isConnected: true })),
    ...[...isolatedByArea.values()].map((paths) => ({ paths, isConnected: false })),
  ];

  // Attach test & mock files to the cluster owning the source file they verify.
  const clusterIndexBySource = new Map<string, number>();
  codeClusters.forEach((cluster, index) => {
    for (const path of cluster.paths) clusterIndexBySource.set(path, index);
  });

  const orphanTests: string[] = [];
  for (const testPath of testPaths) {
    const source = findTestedSourcePath(testPath, codePaths);
    const targetIndex = source === null ? undefined : clusterIndexBySource.get(source);
    if (targetIndex !== undefined) codeClusters[targetIndex]!.paths.push(testPath);
    else orphanTests.push(testPath);
  }

  const orphanMocks: string[] = [];
  for (const mockPath of mockPaths) {
    const source = findTestedSourcePath(mockPath, codePaths);
    const targetIndex = source === null ? undefined : clusterIndexBySource.get(source);
    if (targetIndex !== undefined) codeClusters[targetIndex]!.paths.push(mockPath);
    else orphanMocks.push(mockPath);
  }

  // Sort clusters in review reading order (contracts -> shared -> server -> client -> web).
  codeClusters.sort((left, right) => {
    const leftRank = Math.min(...left.paths.map(pathLayerRank));
    const rightRank = Math.min(...right.paths.map(pathLayerRank));
    if (leftRank !== rightRank) return leftRank - rightRank;
    if (left.paths.length !== right.paths.length) return right.paths.length - left.paths.length;
    return (left.paths[0] ?? "").localeCompare(right.paths[0] ?? "");
  });

  // Merge tiny trailing clusters if there are too many small groups (> 6 code clusters).
  const MAX_CODE_CLUSTERS = 6;
  if (codeClusters.length > MAX_CODE_CLUSTERS) {
    const kept = codeClusters.slice(0, MAX_CODE_CLUSTERS - 1);
    const overflow = codeClusters.slice(MAX_CODE_CLUSTERS - 1).flatMap((cluster) => cluster.paths);
    kept.push({ paths: overflow, isConnected: false });
    codeClusters.length = 0;
    codeClusters.push(...kept);
  }

  const usedIds = new Set<string>();
  const groups: PullRequestIntentionGroup[] = [];

  for (const cluster of codeClusters) {
    const title = heuristicGroupTitle(cluster.paths, resolve);
    const id = slugifyId(`heuristic-${title}`, usedIds);
    const summary = cluster.isConnected
      ? resolve(msg("Connected source files and paired tests grouped by import dependencies."))
      : resolve(msg("Related changes grouped by module area."));
    groups.push({
      id,
      title,
      summary,
      kind: cluster.paths.every((path) => areaKey(path) === "__root__") ? "supporting" : "core",
      attention: null,
      files: cluster.paths.map((path) => ({ path })),
      alsoTouches: [],
    });
  }

  if (orphanTests.length > 0) {
    groups.push({
      id: slugifyId("heuristic-tests", usedIds),
      title: resolve(msg("Tests")),
      summary: resolve(msg("Standalone test files without a matching changed source file.")),
      kind: "supporting",
      attention: null,
      files: orphanTests.map((path) => ({ path })),
      alsoTouches: [],
    });
  }

  if (docsPaths.length > 0) {
    groups.push({
      id: slugifyId("heuristic-docs", usedIds),
      title: resolve(msg("Documentation")),
      summary: resolve(msg("Documentation and Markdown updates.")),
      kind: "supporting",
      attention: null,
      files: docsPaths.map((path) => ({ path })),
      alsoTouches: [],
    });
  }

  const mechanicalPaths = [...orphanMocks, ...generatedPaths];
  if (mechanicalPaths.length > 0) {
    groups.push({
      id: slugifyId("heuristic-mechanical", usedIds),
      title: resolve(msg("Generated, snapshots & lockfiles")),
      summary: resolve(msg("Lockfiles, generated output, fixtures, and snapshots.")),
      kind: "mechanical",
      attention: null,
      files: mechanicalPaths.map((path) => ({ path })),
      alsoTouches: [],
    });
  }

  return groups;
}

function localizedFallbackBucket(
  bucketId: string,
  fallbackTitle: string,
  fallbackSummary: string,
  resolve: M,
): { readonly title: string; readonly summary: string } {
  switch (bucketId) {
    case "other-changes":
      return {
        title: resolve(msg("Other changes")),
        summary: resolve(msg("Additional source changes not placed in an earlier group.")),
      };
    case "additional-tests":
      return {
        title: resolve(msg("Additional tests")),
        summary: resolve(msg("Test files not placed in an earlier group.")),
      };
    case "fixtures-and-snapshots":
      return {
        title: resolve(msg("Fixtures & snapshots")),
        summary: resolve(msg("Test fixtures, mocks, and snapshots.")),
      };
    case "documentation":
      return {
        title: resolve(msg("Documentation")),
        summary: resolve(msg("Documentation and prose updates.")),
      };
    case "generated-and-lockfiles":
      return {
        title: resolve(msg("Generated & lockfiles")),
        summary: resolve(msg("Generated output and dependency lockfiles.")),
      };
    default:
      return { title: fallbackTitle, summary: fallbackSummary };
  }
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
        if (assigned.has(exact.path)) continue;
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
        if (assigned.has(renamed.path)) continue;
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
      if (isPartialList && !assigned.has(plannedFile.path)) {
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
      if (targetPath === null || ownedInGroup.has(targetPath) || seenTouchPaths.has(targetPath)) {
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

  const unassigned = currentFiles.filter((file) => !assigned.has(file.path));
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
        const copy = localizedFallbackBucket(bucket.id, bucket.title, bucket.summary, resolve);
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
    return orderDiffFilesForReview(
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
    ordered.push(...orderDiffFilesForReview(bucket, pathOf));
  }
  if (unmatched.length > 0) {
    ordered.push(...orderDiffFilesForReview(unmatched, pathOf));
  }
  return ordered;
}
