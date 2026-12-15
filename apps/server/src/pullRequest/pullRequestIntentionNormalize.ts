import type {
  PullRequestDiffAnnotation,
  PullRequestDiffResult,
  PullRequestIntentionFile,
  PullRequestIntentionGroup,
  PullRequestIntentionTouch,
} from "@t3tools/contracts";
import type {
  PullRequestFileAnnotationsGenerationResult,
  PullRequestIntentionFileInput,
  PullRequestIntentionsGenerationResult,
} from "@t3tools/provider-core/server/textGeneration";
import { classifyChangedFile } from "@t3tools/shared/changedFileKind";
import { unquoteGitPatchPath } from "@t3tools/shared/gitPatchPath";
import { bucketFallbackPaths } from "@t3tools/shared/pullRequestIntentions";

import { HUNK_HEADER, headerPath } from "./pullRequestReviewGuideNormalize.ts";

const TOTAL_INTENTION_DIFF_BUDGET_CHARS = 48_000;
const PER_FILE_INTENTION_DIFF_BUDGET_CHARS = 2_000;

export interface ParsedIntentionDiffFile {
  readonly path: string;
  readonly previousPath: string | null;
  readonly status: "added" | "modified" | "deleted" | "renamed";
  readonly additions: number;
  readonly deletions: number;
  readonly maxNewLine: number;
  readonly patchSection: string;
  readonly isBinaryOrOmitted: boolean;
}

const DIFF_HEADER = "diff --git ";

function stripPrefix(path: string, prefix: string): string | null {
  return path.startsWith(prefix) ? path.slice(prefix.length) : null;
}

function quotedEnd(rest: string): number {
  for (let at = 1; at < rest.length; at += 1) {
    const ch = rest.charAt(at);
    if (ch === "\\") {
      at += 1;
      continue;
    }
    if (ch === '"') return at;
  }
  return -1;
}

function parseGitHeaderPaths(rest: string): readonly [string | null, string | null] {
  if (rest.startsWith('"')) {
    const end = quotedEnd(rest);
    if (end === -1 || rest.charAt(end + 1) !== " ") return [null, null];
    return [
      stripPrefix(unquoteGitPatchPath(rest.slice(0, end + 1)), "a/"),
      stripPrefix(unquoteGitPatchPath(rest.slice(end + 2)), "b/"),
    ];
  }
  if (rest.endsWith('"')) {
    const opens = rest.indexOf('"');
    if (opens < 1 || rest.charAt(opens - 1) !== " ") return [null, null];
    return [
      stripPrefix(unquoteGitPatchPath(rest.slice(0, opens - 1)), "a/"),
      stripPrefix(unquoteGitPatchPath(rest.slice(opens)), "b/"),
    ];
  }
  if (!rest.startsWith("a/")) return [null, null];
  const splits: number[] = [];
  for (let at = rest.indexOf(" b/"); at !== -1; at = rest.indexOf(" b/", at + 1)) splits.push(at);
  const chosen =
    splits.find((at) => rest.slice(2, at) === rest.slice(at + 3)) ??
    (splits.length === 1 ? splits[0] : undefined);
  return chosen === undefined ? [null, null] : [rest.slice(2, chosen), rest.slice(chosen + 3)];
}

/**
 * Extracts every changed file (path, previousPath, status, line counts, new-side max line,
 * and raw patch section) from paged `PullRequestDiffResult` slices and `omittedFileStats`.
 */
export function parsePullRequestDiffForIntentions(
  slices: ReadonlyArray<Pick<PullRequestDiffResult, "patch" | "omittedFileStats">>,
): ReadonlyArray<ParsedIntentionDiffFile> {
  const byPath = new Map<string, ParsedIntentionDiffFile>();

  for (const slice of slices) {
    const lines = slice.patch.split(/\r?\n/);
    let currentLines: string[] = [];
    let oldPath: string | null = null;
    let newPath: string | null = null;
    let isNew = false;
    let isDeleted = false;
    let isRenamed = false;
    let isBinary = false;
    let additions = 0;
    let deletions = 0;
    let maxNewLine = 0;
    let inHunks = false;

    const flush = () => {
      const path = isDeleted ? oldPath : (newPath ?? oldPath);
      if (path !== null && path.length > 0 && !byPath.has(path)) {
        const status: ParsedIntentionDiffFile["status"] = isDeleted
          ? "deleted"
          : isNew
            ? "added"
            : isRenamed || (oldPath !== null && newPath !== null && oldPath !== newPath)
              ? "renamed"
              : "modified";
        const previousPath =
          status === "renamed" && oldPath !== null && oldPath !== path ? oldPath : null;
        byPath.set(path, {
          path,
          previousPath,
          status,
          additions,
          deletions,
          maxNewLine,
          patchSection: currentLines.join("\n"),
          isBinaryOrOmitted: isBinary || !inHunks,
        });
      }
      currentLines = [];
      oldPath = null;
      newPath = null;
      isNew = false;
      isDeleted = false;
      isRenamed = false;
      isBinary = false;
      additions = 0;
      deletions = 0;
      maxNewLine = 0;
      inHunks = false;
    };

    for (const line of lines) {
      if (line.startsWith(DIFF_HEADER)) {
        flush();
        const [hdrOld, hdrNew] = parseGitHeaderPaths(line.slice(DIFF_HEADER.length));
        oldPath = hdrOld;
        newPath = hdrNew;
        currentLines.push(line);
        continue;
      }
      if (currentLines.length === 0) continue;
      currentLines.push(line);
      if (!inHunks) {
        if (line.startsWith("@@")) {
          inHunks = true;
          const match = HUNK_HEADER.exec(line);
          if (match !== null) {
            const start = Number(match[3]);
            const count = match[4] === undefined ? 1 : Number(match[4]);
            const end = count === 0 ? start : start + count - 1;
            if (end > maxNewLine) maxNewLine = end;
          }
        } else if (line.startsWith("new file mode")) {
          isNew = true;
        } else if (line.startsWith("deleted file mode")) {
          isDeleted = true;
        } else if (line.startsWith("rename from ")) {
          isRenamed = true;
          oldPath = unquoteGitPatchPath(line.slice("rename from ".length));
        } else if (line.startsWith("rename to ")) {
          isRenamed = true;
          newPath = unquoteGitPatchPath(line.slice("rename to ".length));
        } else if (line.startsWith("--- ")) {
          const parsed = headerPath(line, "a/");
          if (parsed !== null) oldPath = parsed;
        } else if (line.startsWith("+++ ")) {
          const parsed = headerPath(line, "b/");
          if (line.trim() === "+++ /dev/null") {
            isDeleted = true;
          } else if (parsed !== null) {
            newPath = parsed;
          }
        } else if (line.startsWith("Binary files ") || line === "GIT binary patch") {
          isBinary = true;
        }
      } else {
        if (line.startsWith("@@")) {
          const match = HUNK_HEADER.exec(line);
          if (match !== null) {
            const start = Number(match[3]);
            const count = match[4] === undefined ? 1 : Number(match[4]);
            const end = count === 0 ? start : start + count - 1;
            if (end > maxNewLine) maxNewLine = end;
          }
        } else if (line.startsWith("+") && !line.startsWith("+++ ")) {
          additions += 1;
        } else if (line.startsWith("-") && !line.startsWith("--- ")) {
          deletions += 1;
        }
      }
    }
    flush();

    for (const omitted of slice.omittedFileStats ?? []) {
      const existing = byPath.get(omitted.path);
      if (existing === undefined) {
        byPath.set(omitted.path, {
          path: omitted.path,
          previousPath: null,
          status: "modified",
          additions: Math.max(0, Math.round(omitted.additions)),
          deletions: Math.max(0, Math.round(omitted.deletions)),
          maxNewLine: 0,
          patchSection: "",
          isBinaryOrOmitted: true,
        });
      } else if (existing.additions === 0 && existing.deletions === 0) {
        byPath.set(omitted.path, {
          ...existing,
          additions: Math.max(0, Math.round(omitted.additions)),
          deletions: Math.max(0, Math.round(omitted.deletions)),
          isBinaryOrOmitted: true,
        });
      }
    }
  }

  return [...byPath.values()];
}

function isCoreDiffCandidate(file: ParsedIntentionDiffFile): boolean {
  if (file.isBinaryOrOmitted || file.patchSection.trim() === "") return false;
  const kind = classifyChangedFile(file.path);
  return kind === "code" || kind === "docs";
}

function clipSection(section: string, maxChars: number): string {
  if (section.length <= maxChars) return section;
  return `${section.slice(0, maxChars)}\n... [truncated for grouping budget]`;
}

/**
 * Builds the 100%-complete file manifest and bounded diff hunk payload (`<= 48 KB` total,
 * `<= 2 KB` per core file). During incremental anchor updates, unchanged files omit diff hunks.
 */
export function buildIntentionPromptPayload(
  files: ReadonlyArray<ParsedIntentionDiffFile>,
  options?: {
    readonly changedPathsSincePrevious?: ReadonlySet<string> | null | undefined;
    readonly totalBudgetChars?: number | undefined;
    readonly perFileBudgetChars?: number | undefined;
  },
): {
  readonly fileInputs: ReadonlyArray<PullRequestIntentionFileInput>;
  readonly diffPatch: string;
} {
  const totalBudget = options?.totalBudgetChars ?? TOTAL_INTENTION_DIFF_BUDGET_CHARS;
  const perFileBudget = options?.perFileBudgetChars ?? PER_FILE_INTENTION_DIFF_BUDGET_CHARS;
  const changedSet = options?.changedPathsSincePrevious ?? null;

  const fileInputs: PullRequestIntentionFileInput[] = files.map((file) => ({
    path: file.path,
    ...(file.previousPath === null ? {} : { previousPath: file.previousPath }),
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    ...(changedSet !== null && changedSet.has(file.path) ? { changedSincePreviousPlan: true } : {}),
  }));

  const parts: string[] = [];
  let used = 0;

  // Prioritize changed/new files first, then remaining core source files.
  const orderedForBudget = [...files].sort((left, right) => {
    const leftChanged = changedSet === null || changedSet.has(left.path) ? 0 : 1;
    const rightChanged = changedSet === null || changedSet.has(right.path) ? 0 : 1;
    if (leftChanged !== rightChanged) return leftChanged - rightChanged;
    const leftKind = classifyChangedFile(left.path) === "code" ? 0 : 1;
    const rightKind = classifyChangedFile(right.path) === "code" ? 0 : 1;
    return leftKind - rightKind;
  });

  for (const file of orderedForBudget) {
    if (!isCoreDiffCandidate(file)) continue;
    if (changedSet !== null && !changedSet.has(file.path)) continue;
    const remaining = totalBudget - used;
    if (remaining < 200) break;
    const snippet = clipSection(file.patchSection, Math.min(perFileBudget, remaining));
    parts.push(snippet);
    used += snippet.length + 2;
  }

  return { fileInputs, diffPatch: parts.join("\n\n") };
}

function normalizeSlugId(raw: string, fallback: string, used: Set<string>): string {
  const cleaned =
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || fallback;
  let candidate = cleaned;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${cleaned}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function trimmedOrUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function findMatchingSourceGroupIndex(
  testPath: string,
  groups: ReadonlyArray<{ readonly files: ReadonlyArray<{ readonly path: string }> }>,
): number {
  const fileName = testPath.split("/").at(-1) ?? "";
  const stem = fileName.replace(
    /\.(?:test|spec|e2e|eval|stories|mocks?|fixtures?|stubs?|fakes?)\..*$/i,
    "",
  );
  if (stem.length === 0 || stem === fileName) return -1;
  const dir = testPath.slice(0, testPath.lastIndexOf("/") + 1);

  const checkPrefix = (prefix: string, sameDirOnly: boolean): number => {
    for (let index = 0; index < groups.length; index += 1) {
      for (const file of groups[index]!.files) {
        if (classifyChangedFile(file.path) !== "code") continue;
        const fileDir = file.path.slice(0, file.path.lastIndexOf("/") + 1);
        if (sameDirOnly && fileDir !== dir) continue;
        const candidateName = file.path.split("/").at(-1) ?? "";
        const dot = candidateName.lastIndexOf(".");
        const candidateBase = dot > 0 ? candidateName.slice(0, dot) : candidateName;
        if (candidateBase === prefix) return index;
      }
    }
    return -1;
  };

  for (let prefix = stem; ;) {
    const sameDir = checkPrefix(prefix, true);
    if (sameDir !== -1) return sameDir;
    const anyDir = checkPrefix(prefix, false);
    if (anyDir !== -1) return anyDir;
    const dot = prefix.lastIndexOf(".");
    if (dot <= 0) return -1;
    prefix = prefix.slice(0, dot);
  }
}

/** Drops hallucinated paths, deduplicates primary ownership, validates touches, and ensures 100% file coverage. */
export function normalizeIntentionGroups(
  generated: PullRequestIntentionsGenerationResult,
  validFiles: ReadonlyArray<Pick<ParsedIntentionDiffFile, "path" | "maxNewLine">>,
): ReadonlyArray<PullRequestIntentionGroup> {
  const validByPath = new Map(validFiles.map((file) => [file.path, file] as const));
  const assigned = new Set<string>();
  const usedIds = new Set<string>();
  const groups: Array<{
    id: string;
    title: string;
    summary: string;
    kind: PullRequestIntentionGroup["kind"];
    attention: PullRequestIntentionGroup["attention"];
    files: PullRequestIntentionFile[];
    alsoTouches: PullRequestIntentionTouch[];
  }> = [];

  for (const rawGroup of generated.groups) {
    const title = rawGroup.title.trim();
    if (title.length === 0) continue;

    const files: PullRequestIntentionFile[] = [];
    for (const rawFile of rawGroup.files) {
      if (!validByPath.has(rawFile.path) || assigned.has(rawFile.path)) continue;
      assigned.add(rawFile.path);
      const note = trimmedOrUndefined(rawFile.note);
      files.push(note === undefined ? { path: rawFile.path } : { path: rawFile.path, note });
    }
    if (files.length === 0) continue;

    const ownedInGroup = new Set(files.map((file) => file.path));
    const seenTouches = new Set<string>();
    const alsoTouches: PullRequestIntentionTouch[] = [];
    for (const rawTouch of rawGroup.alsoTouches) {
      const target = validByPath.get(rawTouch.path);
      if (
        target === undefined ||
        ownedInGroup.has(rawTouch.path) ||
        seenTouches.has(rawTouch.path)
      ) {
        continue;
      }
      seenTouches.add(rawTouch.path);
      const line =
        rawTouch.line !== null &&
        Number.isInteger(rawTouch.line) &&
        rawTouch.line >= 1 &&
        (target.maxNewLine === 0 || rawTouch.line <= target.maxNewLine + 200)
          ? rawTouch.line
          : undefined;
      const note = trimmedOrUndefined(rawTouch.note);
      alsoTouches.push({
        path: rawTouch.path,
        ...(line === undefined ? {} : { line }),
        ...(note === undefined ? {} : { note }),
      });
    }

    const attention =
      rawGroup.attention !== null && rawGroup.attention.note.trim().length > 0
        ? { kind: rawGroup.attention.kind, note: rawGroup.attention.note.trim() }
        : null;

    groups.push({
      id: normalizeSlugId(rawGroup.id.trim() || title, `group-${groups.length + 1}`, usedIds),
      title,
      summary: rawGroup.summary.trim(),
      kind: rawGroup.kind,
      attention,
      files,
      alsoTouches,
    });
  }

  // Deterministically place any omitted valid files (pair tests with owning source first).
  const stillMissing: string[] = [];
  for (const file of validFiles) {
    if (assigned.has(file.path)) continue;
    const kind = classifyChangedFile(file.path);
    if (kind === "tests" || (kind === "mocks" && !file.path.toLowerCase().endsWith(".snap"))) {
      const sourceGroupIdx = findMatchingSourceGroupIndex(file.path, groups);
      if (sourceGroupIdx !== -1) {
        assigned.add(file.path);
        groups[sourceGroupIdx]!.files.push({ path: file.path });
        continue;
      }
    }
    stillMissing.push(file.path);
  }

  for (const bucket of bucketFallbackPaths(stillMissing)) {
    const id = normalizeSlugId(bucket.id, bucket.id, usedIds);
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

  return groups;
}

const MAX_FILE_ANNOTATION_DIFF_CHARS = 32_000;
const MAX_FILE_DIFF_ANNOTATIONS = 5;

function hashPatchSection(patchSection: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < patchSection.length; i += 1) {
    const code = patchSection.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export interface PreparedNumberedFileDiff {
  readonly numberedDiff: string;
  readonly patchHash: string;
  readonly validNewLines: ReadonlySet<number>;
  readonly validOldLines: ReadonlySet<number>;
  readonly changedNewLines: ReadonlySet<number>;
  readonly changedOldLines: ReadonlySet<number>;
}

/**
 * Prefixes every hunk line with its exact `[new:L<n>]` / `[old:L<n>]` coordinates so the model
 * never has to compute line offsets manually, and records the valid anchor sets for validation.
 */
export function prepareNumberedDiffForAnnotations(
  patchSection: string,
  maxChars = MAX_FILE_ANNOTATION_DIFF_CHARS,
): PreparedNumberedFileDiff {
  const validNewLines = new Set<number>();
  const validOldLines = new Set<number>();
  const changedNewLines = new Set<number>();
  const changedOldLines = new Set<number>();
  const outputLines: string[] = [];
  let usedChars = 0;
  let truncated = false;
  let inHunks = false;
  let oldLine = 0;
  let newLine = 0;

  const pushOutput = (text: string): boolean => {
    const nextLength = usedChars + text.length + 1;
    if (nextLength > maxChars) {
      truncated = true;
      return false;
    }
    outputLines.push(text);
    usedChars = nextLength;
    return true;
  };

  for (const line of patchSection.split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      const match = HUNK_HEADER.exec(line);
      if (match === null) continue;
      inHunks = true;
      oldLine = Number(match[1]);
      newLine = Number(match[3]);
      if (!pushOutput(line)) break;
      continue;
    }
    if (!inHunks) continue;

    if (line.startsWith("+") && !line.startsWith("+++ ")) {
      const formatted = `[new:L${newLine}] ${line}`;
      if (!pushOutput(formatted)) break;
      validNewLines.add(newLine);
      changedNewLines.add(newLine);
      newLine += 1;
    } else if (line.startsWith("-") && !line.startsWith("--- ")) {
      const formatted = `[old:L${oldLine}] ${line}`;
      if (!pushOutput(formatted)) break;
      validOldLines.add(oldLine);
      changedOldLines.add(oldLine);
      oldLine += 1;
    } else if (line.startsWith(" ")) {
      const formatted = `[old:L${oldLine} new:L${newLine}] ${line}`;
      if (!pushOutput(formatted)) break;
      validOldLines.add(oldLine);
      validNewLines.add(newLine);
      oldLine += 1;
      newLine += 1;
    } else if (line.startsWith("\\")) {
      if (!pushOutput(line)) break;
    }
  }

  if (truncated) {
    outputLines.push("... [remaining hunks truncated for annotation budget]");
  }

  return {
    numberedDiff: outputLines.join("\n"),
    patchHash: hashPatchSection(patchSection),
    validNewLines,
    validOldLines,
    changedNewLines,
    changedOldLines,
  };
}

/**
 * Drops out-of-hunk or hallucinated line anchors, deduplicates per line, caps density, and sorts
 * annotations in top-to-bottom reading order.
 */
export function normalizeFileDiffAnnotations(
  generated: PullRequestFileAnnotationsGenerationResult,
  prepared: Pick<
    PreparedNumberedFileDiff,
    "validNewLines" | "validOldLines" | "changedNewLines" | "changedOldLines"
  >,
  fileStatus: ParsedIntentionDiffFile["status"],
): ReadonlyArray<PullRequestDiffAnnotation> {
  const seen = new Set<string>();
  const normalized: PullRequestDiffAnnotation[] = [];

  for (const raw of generated.annotations) {
    if (normalized.length >= MAX_FILE_DIFF_ANNOTATIONS) break;
    const title = raw.title.trim();
    if (title.length === 0 || !Number.isInteger(raw.line) || raw.line < 1) continue;

    let side: PullRequestDiffAnnotation["side"] | null = null;
    if (raw.side === "new" && prepared.validNewLines.has(raw.line)) {
      side = "new";
    } else if (raw.side === "old" && prepared.validOldLines.has(raw.line)) {
      side = "old";
    } else if (
      raw.side === "new" &&
      (fileStatus === "deleted" || prepared.changedOldLines.has(raw.line)) &&
      prepared.validOldLines.has(raw.line)
    ) {
      side = "old";
    } else if (
      raw.side === "old" &&
      prepared.changedNewLines.has(raw.line) &&
      prepared.validNewLines.has(raw.line)
    ) {
      side = "new";
    }
    if (side === null) continue;

    const anchorKey = `${side}:${raw.line}`;
    if (seen.has(anchorKey)) continue;
    seen.add(anchorKey);

    normalized.push({
      side,
      line: raw.line,
      kind: raw.kind,
      title,
      body: raw.body.trim(),
    });
  }

  return normalized.toSorted((left, right) =>
    left.line !== right.line
      ? left.line - right.line
      : left.side === right.side
        ? 0
        : left.side === "old"
          ? -1
          : 1,
  );
}
