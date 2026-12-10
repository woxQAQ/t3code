import type { FileDiffMetadata } from "@pierre/diffs";
import type {
  FileTreeBatchOperation,
  FileTreeIconConfig,
  FileTreeRowDecoration,
  FileTreeSortComparator,
  GitStatus,
} from "@pierre/trees";
import { formatDiffCount } from "@t3tools/client-runtime/diff-count";

import { type DiffLineStat, getDiffLineStat, resolveFileDiffPath } from "~/lib/diffRendering";
import { basenameOfPath, getT3PierreIcons, resolvePierreIconForEntry } from "~/pierre-icons";

export interface DiffFileTreeEntry {
  readonly path: string;
  readonly status: GitStatus;
  readonly additions?: number;
  readonly deletions?: number;
}

function toGitStatus(file: FileDiffMetadata): GitStatus {
  switch (file.type) {
    case "new":
      return "added";
    case "deleted":
      return "deleted";
    case "rename-pure":
    case "rename-changed":
      return "renamed";
    case "change":
      return "modified";
  }
}

export function diffFileTreeEntries(
  files: ReadonlyArray<FileDiffMetadata>,
  getFileStat?: (file: FileDiffMetadata, path: string) => DiffLineStat | undefined,
): ReadonlyArray<DiffFileTreeEntry> {
  const entriesByPath = new Map<
    string,
    { status: GitStatus; additions: number; deletions: number }
  >();
  for (const file of files) {
    const path = resolveFileDiffPath(file);
    const status = toGitStatus(file);
    const stat = getFileStat?.(file, path) ?? getDiffLineStat([file]);
    const previous = entriesByPath.get(path);
    if (previous === undefined) {
      entriesByPath.set(path, {
        status,
        additions: stat.additions,
        deletions: stat.deletions,
      });
    } else {
      entriesByPath.set(path, {
        status: previous.status === status ? status : "modified",
        additions: previous.additions + stat.additions,
        deletions: previous.deletions + stat.deletions,
      });
    }
  }
  return [...entriesByPath].map(([path, entry]) => ({
    path,
    status: entry.status,
    additions: entry.additions,
    deletions: entry.deletions,
  }));
}

export function diffFileTreeRowDecoration(
  stat: { readonly additions?: number; readonly deletions?: number } | undefined,
): FileTreeRowDecoration | null {
  if (!stat) return null;
  const additions = stat.additions ?? 0;
  const deletions = stat.deletions ?? 0;
  if (additions <= 0 && deletions <= 0) return null;
  const parts: Array<{ readonly text: string; readonly color: string }> = [];
  if (additions > 0) {
    parts.push({
      text: `+${formatDiffCount(additions)}`,
      color: "var(--diff-addition-foreground)",
    });
  }
  if (deletions > 0) {
    parts.push({
      text: `-${formatDiffCount(deletions)}`,
      color: "var(--diff-deletion-foreground)",
    });
  }
  return {
    text: parts.map((part) => part.text).join(" "),
    parts,
  };
}

// Pierre cannot store a file and a directory at the same path. Give only those
// files an invisible suffix, keeping real paths at the diff/viewer boundary.
export function diffFileTreeModel(paths: ReadonlyArray<string>, theme: "light" | "dark" = "dark") {
  const baseIcons = getT3PierreIcons(theme) as FileTreeIconConfig;
  const directories = new Set(collectDirectoryPaths(paths));
  // Icon overrides match basenames case-insensitively, so aliases must also avoid
  // real names in other directories, including names that already contain the suffix.
  const occupiedNames = new Set(paths.flatMap((path) => path.toLowerCase().split("/")));
  const selectionByModelPath = new Map<string, string>();
  const modelBySelectionPath = new Map<string, string>();
  const byFileName: FileTreeIconConfig["byFileName"] = { ...baseIcons.byFileName };
  const modelPaths = paths.map((path) => {
    if (!directories.has(`${path}/`)) return path;
    let modelPath = path;
    do {
      modelPath += "\u200b";
    } while (occupiedNames.has(basenameOfPath(modelPath).toLowerCase()));
    occupiedNames.add(basenameOfPath(modelPath).toLowerCase());
    selectionByModelPath.set(modelPath, path);
    modelBySelectionPath.set(path, modelPath);
    const icon = resolvePierreIconForEntry(path, "file", undefined, theme);
    if (icon !== null) byFileName[basenameOfPath(modelPath)] = icon;
    return modelPath;
  });
  return {
    paths: modelBySelectionPath.size === 0 ? paths : modelPaths,
    selectionPath: (modelPath: string) => selectionByModelPath.get(modelPath) ?? modelPath,
    modelPath: (path: string) => modelBySelectionPath.get(path) ?? path,
    icons: modelBySelectionPath.size === 0 ? baseIcons : { ...baseIcons, byFileName },
  };
}

export function collectDirectoryPaths(paths: ReadonlyArray<string>): ReadonlyArray<string> {
  const directories = new Set<string>();
  for (const path of paths) {
    const segments = path.split("/");
    let directory = "";
    for (const segment of segments.slice(0, -1)) {
      directory += `${segment}/`;
      directories.add(directory);
    }
  }
  return [...directories];
}

export function compareDiffFileTreeEntries(
  getPositions: () => ReadonlyMap<string, number>,
): FileTreeSortComparator {
  return (left, right) => {
    const positions = getPositions();
    return (
      (positions.get(left.path) ?? Number.MAX_SAFE_INTEGER) -
        (positions.get(right.path) ?? Number.MAX_SAFE_INTEGER) ||
      left.depth - right.depth ||
      left.path.localeCompare(right.path)
    );
  };
}

function pathDepth(path: string): number {
  return path.split("/").filter(Boolean).length;
}

export function buildDiffFileTreeUpdates(
  previousPaths: ReadonlyArray<string>,
  nextPaths: ReadonlyArray<string>,
): FileTreeBatchOperation[] {
  const previousDirectories = new Set(collectDirectoryPaths(previousPaths));
  const nextDirectories = new Set(collectDirectoryPaths(nextPaths));
  const previous = new Set(previousPaths);
  const next = new Set(nextPaths);
  const updates: FileTreeBatchOperation[] = [];

  for (const path of previousPaths) {
    if (!next.has(path)) updates.push({ type: "remove", path });
  }
  const removedDirectories = [...previousDirectories]
    .filter((directory) => !nextDirectories.has(directory))
    .toSorted((left, right) => pathDepth(right) - pathDepth(left));
  for (const directory of removedDirectories) {
    updates.push({ type: "remove", path: directory, recursive: true });
  }

  const addedDirectories = [...nextDirectories]
    .filter((directory) => !previousDirectories.has(directory))
    .toSorted((left, right) => pathDepth(left) - pathDepth(right));
  for (const directory of addedDirectories) updates.push({ type: "add", path: directory });
  for (const path of nextPaths) {
    if (!previous.has(path)) updates.push({ type: "add", path });
  }

  return updates;
}
