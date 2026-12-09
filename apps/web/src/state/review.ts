import { createReviewEnvironmentAtoms } from "@t3tools/client-runtime/state/review";
import type { ReviewDiffPreviewSource } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

export const reviewEnvironment = createReviewEnvironmentAtoms(connectionAtomRuntime);

/** Reads changed file paths from an already-loaded diff preview without triggering a fetch. */
export function readLoadedDiffPreviewPaths(
  target: Parameters<typeof reviewEnvironment.diffPreview>[0],
  sourceKind: ReviewDiffPreviewSource["kind"],
): ReadonlySet<string> | null {
  const atom = reviewEnvironment.diffPreview(target);
  if (!appAtomRegistry.getNodes().has(atom)) return null;
  const result = AsyncResult.getOrElse(appAtomRegistry.get(atom), () => null);
  const source = result?.sources.find((candidate) => candidate.kind === sourceKind);
  if (!source?.files) return null;
  return new Set(source.files.map((file) => file.path));
}
