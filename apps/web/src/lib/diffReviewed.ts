export function isDiffFileReviewStale(
  reviewedFiles: ReadonlyMap<string, string | null> | undefined,
  fileKey: string,
  currentRevision: string | null,
): boolean {
  if (!reviewedFiles?.has(fileKey)) return false;
  const storedRevision = reviewedFiles.get(fileKey) ?? null;
  return storedRevision !== null && currentRevision !== null && storedRevision !== currentRevision;
}

export function isDiffFileReviewed(
  reviewedFiles: ReadonlyMap<string, string | null> | undefined,
  fileKey: string,
  currentRevision: string | null,
): boolean {
  return (
    reviewedFiles?.has(fileKey) === true &&
    !isDiffFileReviewStale(reviewedFiles, fileKey, currentRevision)
  );
}

/** Files auto-collapsed by marking reviewed whose content has changed since then. */
export function collectStaleReviewCollapsedKeys(
  reviewCollapsedRevisions: ReadonlyMap<string, string | null> | undefined,
  currentRevisionByFileKey: ReadonlyMap<string, string | null>,
): ReadonlySet<string> {
  if (!reviewCollapsedRevisions || reviewCollapsedRevisions.size === 0) {
    return EMPTY_KEY_SET;
  }
  const stale = new Set<string>();
  for (const [fileKey, collapsedRevision] of reviewCollapsedRevisions) {
    const currentRevision = currentRevisionByFileKey.get(fileKey) ?? null;
    if (
      collapsedRevision !== null &&
      currentRevision !== null &&
      collapsedRevision !== currentRevision
    ) {
      stale.add(fileKey);
    }
  }
  return stale.size === 0 ? EMPTY_KEY_SET : stale;
}

export function getDiffFileReviewedRange<T extends { readonly fileKey: string }>(
  files: ReadonlyArray<T>,
  fileKey: string,
  anchorFileKey: string | null,
): ReadonlyArray<T> {
  const index = files.findIndex((file) => file.fileKey === fileKey);
  if (index === -1) return [];
  const anchorIndex =
    anchorFileKey === null ? -1 : files.findIndex((file) => file.fileKey === anchorFileKey);
  if (anchorIndex === -1) return files.slice(index, index + 1);
  return files.slice(Math.min(index, anchorIndex), Math.max(index, anchorIndex) + 1);
}

const EMPTY_KEY_SET: ReadonlySet<string> = new Set();
