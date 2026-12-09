import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import type { RunId } from "@t3tools/contracts";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";

import type { DiffPanelSelection } from "../diffPanelStore";

export type ChatFileDiffTarget =
  | {
      readonly kind: "turn";
      readonly turnId: RunId;
      readonly filePath: string;
    }
  | {
      readonly kind: "git";
      readonly scope: "branch" | "unstaged";
      readonly filePath: string;
    }
  | {
      readonly kind: "current-diff";
      readonly filePath: string;
    };

export interface ResolveChatFileDiffTargetInput {
  /** Normalized POSIX path relative to the thread folder, when inside the thread workspace. */
  readonly threadRelativePath: string | null;
  /** Normalized POSIX path relative to the Git repository root, when inside a Git repository. */
  readonly gitRelativePath: string | null;
  /** Absolute host path for matching tracked repositories outside the thread folder. */
  readonly absolutePath?: string | null;
  /** The run/turn that produced the message containing this link, if any. */
  readonly messageTurnId?: RunId | null;
  readonly turnDiffSummaries: ReadonlyArray<ThreadCheckpointSummary>;
  /** Working-tree changed paths relative to the Git repository root, when loaded. */
  readonly workingTreePaths?: ReadonlySet<string> | null;
  /** Paths currently shown in an already-loaded Git diff preview, when available. */
  readonly loadedGitDiffPaths?: ReadonlySet<string> | null;
  readonly activeDiffSelection: DiffPanelSelection;
  readonly isDiffPanelActive: boolean;
}

function normalizeDiffPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const normalized = path.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  return normalized.length > 0 && normalized !== "." ? normalized : null;
}

function orderTurnSummariesNewestFirst(
  summaries: ReadonlyArray<ThreadCheckpointSummary>,
): ReadonlyArray<ThreadCheckpointSummary> {
  return summaries.toSorted((left, right) => {
    if (left.checkpointTurnCount !== right.checkpointTurnCount) {
      return right.checkpointTurnCount - left.checkpointTurnCount;
    }
    return right.completedAt.localeCompare(left.completedAt);
  });
}

function matchTurnSummaryFile(
  summary: ThreadCheckpointSummary,
  threadRelativePath: string | null,
  absolutePath: string | null | undefined,
): string | null {
  if (
    summary.status === "ready" &&
    threadRelativePath !== null &&
    summary.files.some((file) => normalizeDiffPath(file.path) === threadRelativePath)
  ) {
    return (
      summary.files.find((file) => normalizeDiffPath(file.path) === threadRelativePath)?.path ??
      threadRelativePath
    );
  }

  if (summary.repositories === undefined) return null;
  for (const repository of summary.repositories) {
    if (repository.baselineMissing) continue;
    const repoPrefix = normalizeDiffPath(repository.relativePath);
    for (const file of repository.files) {
      const normalizedFile = normalizeDiffPath(file.path);
      if (normalizedFile === null) continue;
      const prefixed = repoPrefix !== null ? `${repoPrefix}/${normalizedFile}` : normalizedFile;
      if (threadRelativePath !== null && prefixed === threadRelativePath) {
        return prefixed;
      }
      if (
        absolutePath &&
        workspaceRelativeFilePath(absolutePath, repository.cwd) === normalizedFile
      ) {
        return prefixed;
      }
    }
  }
  return null;
}

export function resolveChatFileDiffTarget(
  input: ResolveChatFileDiffTargetInput,
): ChatFileDiffTarget | null {
  const threadRelativePath = normalizeDiffPath(input.threadRelativePath);
  const gitRelativePath = normalizeDiffPath(input.gitRelativePath);
  if (threadRelativePath === null && gitRelativePath === null && !input.absolutePath) {
    return null;
  }

  const orderedTurns = orderTurnSummariesNewestFirst(input.turnDiffSummaries);
  const latestTurn = orderedTurns[0];
  const messageTurn =
    input.messageTurnId != null
      ? orderedTurns.find((summary) => summary.runId === input.messageTurnId)
      : undefined;

  const isViewingGitDiff =
    input.isDiffPanelActive &&
    (input.activeDiffSelection.kind === "branch" ||
      input.activeDiffSelection.kind === "unstaged" ||
      input.activeDiffSelection.kind === "commit");

  const inLoadedGitDiff =
    gitRelativePath !== null && input.loadedGitDiffPaths?.has(gitRelativePath) === true;
  const inWorkingTree =
    gitRelativePath !== null && input.workingTreePaths?.has(gitRelativePath) === true;

  const isLatestOrUnscopedMessage =
    input.messageTurnId == null ||
    messageTurn === undefined ||
    latestTurn === undefined ||
    messageTurn.runId === latestTurn.runId;

  if (
    isViewingGitDiff &&
    isLatestOrUnscopedMessage &&
    gitRelativePath !== null &&
    (inLoadedGitDiff || (input.activeDiffSelection.kind !== "commit" && inWorkingTree))
  ) {
    return { kind: "current-diff", filePath: gitRelativePath };
  }

  if (messageTurn !== undefined) {
    const matched = matchTurnSummaryFile(messageTurn, threadRelativePath, input.absolutePath);
    if (matched !== null) {
      return { kind: "turn", turnId: messageTurn.runId, filePath: matched };
    }
  }

  if (isViewingGitDiff && inLoadedGitDiff && gitRelativePath !== null) {
    return { kind: "current-diff", filePath: gitRelativePath };
  }

  if (inWorkingTree && gitRelativePath !== null) {
    return {
      kind: "git",
      scope: input.activeDiffSelection.kind === "unstaged" ? "unstaged" : "branch",
      filePath: gitRelativePath,
    };
  }

  const candidateTurns =
    messageTurn !== undefined
      ? [
          ...orderedTurns.filter(
            (summary) =>
              summary.runId !== messageTurn.runId &&
              summary.checkpointTurnCount <= messageTurn.checkpointTurnCount,
          ),
          ...orderedTurns.filter(
            (summary) => summary.checkpointTurnCount > messageTurn.checkpointTurnCount,
          ),
        ]
      : orderedTurns;

  for (const summary of candidateTurns) {
    const matched = matchTurnSummaryFile(summary, threadRelativePath, input.absolutePath);
    if (matched !== null) {
      return { kind: "turn", turnId: summary.runId, filePath: matched };
    }
  }

  return null;
}
