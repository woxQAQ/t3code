export type DiffReviewedScopeRecord = Readonly<Record<string, string | null>>;

export function isDiffFileReviewStale(
  reviewedFiles: DiffReviewedScopeRecord | undefined,
  fileKey: string,
  currentRevision: string | null,
): boolean {
  if (!reviewedFiles || !Object.hasOwn(reviewedFiles, fileKey)) return false;
  const storedRevision = reviewedFiles[fileKey] ?? null;
  return storedRevision !== null && currentRevision !== null && storedRevision !== currentRevision;
}

export function isDiffFileReviewed(
  reviewedFiles: DiffReviewedScopeRecord | undefined,
  fileKey: string,
  currentRevision: string | null,
): boolean {
  return (
    reviewedFiles !== undefined &&
    Object.hasOwn(reviewedFiles, fileKey) &&
    !isDiffFileReviewStale(reviewedFiles, fileKey, currentRevision)
  );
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
