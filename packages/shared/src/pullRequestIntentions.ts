import type {
  PullRequestIntentionFile,
  PullRequestIntentionGroup,
  PullRequestIntentionGroupKind,
  PullRequestIntentionPlan,
  PullRequestIntentionTouch,
  PullRequestReviewGuide,
  PullRequestReviewGuideStop,
} from "@t3tools/contracts";

import { classifyChangedFile, type ChangedFileKind } from "./changedFileKind.ts";

export function guideStopGroupId(index: number): string {
  return `guide-stop-${index + 1}`;
}

export interface FallbackIntentionBucket {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly kind: PullRequestIntentionGroupKind;
  readonly paths: ReadonlyArray<string>;
}

const FALLBACK_BUCKETS: ReadonlyArray<{
  readonly kind: ChangedFileKind;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly groupKind: PullRequestIntentionGroupKind;
}> = [
  {
    kind: "code",
    id: "other-changes",
    title: "Other changes",
    summary: "Additional source changes not placed in an earlier group.",
    groupKind: "supporting",
  },
  {
    kind: "tests",
    id: "additional-tests",
    title: "Additional tests",
    summary: "Test files not placed in an earlier group.",
    groupKind: "supporting",
  },
  {
    kind: "mocks",
    id: "fixtures-and-snapshots",
    title: "Fixtures & snapshots",
    summary: "Test fixtures, mocks, and snapshots.",
    groupKind: "mechanical",
  },
  {
    kind: "docs",
    id: "documentation",
    title: "Documentation",
    summary: "Documentation and prose updates.",
    groupKind: "supporting",
  },
  {
    kind: "generated",
    id: "generated-and-lockfiles",
    title: "Generated & lockfiles",
    summary: "Generated output and dependency lockfiles.",
    groupKind: "mechanical",
  },
];

export function bucketFallbackPaths(
  paths: ReadonlyArray<string>,
): ReadonlyArray<FallbackIntentionBucket> {
  if (paths.length === 0) return [];
  const byKind = new Map<ChangedFileKind, string[]>();
  for (const path of paths) {
    const kind = classifyChangedFile(path);
    const list = byKind.get(kind);
    if (list === undefined) byKind.set(kind, [path]);
    else list.push(path);
  }
  const buckets: FallbackIntentionBucket[] = [];
  for (const spec of FALLBACK_BUCKETS) {
    const grouped = byKind.get(spec.kind);
    if (grouped === undefined || grouped.length === 0) continue;
    buckets.push({
      id: spec.id,
      title: spec.title,
      summary: spec.summary,
      kind: spec.groupKind,
      paths: grouped,
    });
  }
  return buckets;
}

function inferGuideStopKind(
  stop: PullRequestReviewGuideStop,
  ownedPaths: ReadonlyArray<string>,
): PullRequestIntentionGroupKind {
  if (ownedPaths.length > 0) {
    const kinds = ownedPaths.map(classifyChangedFile);
    if (kinds.every((kind) => kind === "generated" || kind === "mocks")) {
      return "mechanical";
    }
    if (
      stop.excerpts.length === 0 &&
      kinds.every((kind) => kind === "generated" || kind === "mocks" || kind === "docs")
    ) {
      return "mechanical";
    }
    if (stop.attention === null && stop.excerpts.length === 0 && stop.title === "Other files") {
      return "mechanical";
    }
    if (kinds.every((kind) => kind === "docs" || kind === "tests" || kind === "mocks")) {
      return "supporting";
    }
  }
  return stop.attention !== null || stop.excerpts.length > 0 ? "core" : "supporting";
}

function trimmedOrUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Projects a persisted `PullRequestReviewGuide` into a `PullRequestIntentionPlan` (0ms, 0 tokens).
 * Primary ownership goes to the first stop that excerpts or lists a file; later stops referencing
 * the same file record it in `alsoTouches`.
 */
export function projectIntentionGroupsFromGuide(
  guide: PullRequestReviewGuide,
  changedPaths?: ReadonlyArray<string>,
): PullRequestIntentionPlan {
  const validSet = changedPaths === undefined ? null : new Set(changedPaths);
  const owned = new Set<string>();
  const groups: PullRequestIntentionGroup[] = [];

  guide.stops.forEach((stop, index) => {
    const files: PullRequestIntentionFile[] = [];
    const seenInGroup = new Set<string>();
    const alsoTouches: PullRequestIntentionTouch[] = [];
    const seenTouches = new Set<string>();

    const noteByPath = new Map<string, string>();
    for (const file of stop.files) {
      const note = trimmedOrUndefined(file.note);
      if (note !== undefined && !noteByPath.has(file.path)) noteByPath.set(file.path, note);
    }

    const addReference = (
      path: string,
      options: { readonly line?: number; readonly note?: string },
    ) => {
      if (validSet !== null && !validSet.has(path)) return;
      if (seenInGroup.has(path)) return;
      if (!owned.has(path)) {
        owned.add(path);
        seenInGroup.add(path);
        const note = trimmedOrUndefined(options.note ?? noteByPath.get(path));
        files.push(note === undefined ? { path } : { path, note });
        return;
      }
      if (seenTouches.has(path)) return;
      seenTouches.add(path);
      const note = trimmedOrUndefined(options.note ?? noteByPath.get(path));
      alsoTouches.push({
        path,
        ...(options.line !== undefined && options.line > 0 ? { line: options.line } : {}),
        ...(note === undefined ? {} : { note }),
      });
    };

    for (const excerpt of stop.excerpts) {
      addReference(excerpt.path, {
        ...(excerpt.side === "new" ? { line: excerpt.start } : {}),
        ...(excerpt.caption.trim() !== "" ? { note: excerpt.caption } : {}),
      });
    }
    for (const file of stop.files) {
      addReference(file.path, file.note === undefined ? {} : { note: file.note });
    }

    if (files.length === 0) return;
    groups.push({
      id: guideStopGroupId(index),
      title: stop.title,
      summary: stop.summary,
      kind: inferGuideStopKind(
        stop,
        files.map((file) => file.path),
      ),
      attention: stop.attention,
      files,
      alsoTouches,
    });
  });

  if (changedPaths !== undefined) {
    const missing = changedPaths.filter((path) => !owned.has(path));
    const existingIds = new Set(groups.map((group) => group.id));
    for (const bucket of bucketFallbackPaths(missing)) {
      let id = bucket.id;
      let suffix = 2;
      while (existingIds.has(id)) {
        id = `${bucket.id}-${suffix}`;
        suffix += 1;
      }
      existingIds.add(id);
      groups.push({
        id,
        title: bucket.title,
        summary: bucket.summary,
        kind: bucket.kind,
        attention: null,
        files: bucket.paths.map((path) => ({ path })),
        alsoTouches: [],
      });
    }
  }

  return {
    headSha: guide.headSha,
    generatedAt: guide.generatedAt,
    source: "guide",
    modelSelection: guide.modelSelection,
    groups,
  };
}

/**
 * Freshness-first priority across Guide and Fast plans:
 * `guide@current > fast@current > newer(guide@old, fast@old) > null`.
 */
export function selectBestIntentionPlan(input: {
  readonly guide: PullRequestReviewGuide | null;
  readonly storedPlan: PullRequestIntentionPlan | null;
  readonly currentHeadSha: string | null;
  readonly changedPaths?: ReadonlyArray<string>;
}): PullRequestIntentionPlan | null {
  const { guide, storedPlan, currentHeadSha, changedPaths } = input;
  const projectedGuide =
    guide === null ? null : projectIntentionGroupsFromGuide(guide, changedPaths);

  if (currentHeadSha !== null) {
    if (projectedGuide !== null && projectedGuide.headSha === currentHeadSha) {
      return projectedGuide;
    }
    if (storedPlan !== null && storedPlan.headSha === currentHeadSha) {
      return storedPlan;
    }
  }

  if (projectedGuide === null) return storedPlan;
  if (storedPlan === null) return projectedGuide;

  const guideTime = Date.parse(projectedGuide.generatedAt);
  const storedTime = Date.parse(storedPlan.generatedAt);
  if (Number.isFinite(guideTime) && Number.isFinite(storedTime)) {
    return storedTime > guideTime ? storedPlan : projectedGuide;
  }
  return projectedGuide;
}
