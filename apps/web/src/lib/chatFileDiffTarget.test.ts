import { CheckpointRef, CheckpointScopeId, RunId } from "@t3tools/contracts";
import type { ThreadCheckpointSummary } from "@t3tools/client-runtime/state/thread-checkpoints";
import { describe, expect, it } from "vite-plus/test";

import { resolveChatFileDiffTarget } from "./chatFileDiffTarget";

function makeTurnSummary(
  runId: string,
  turnCount: number,
  files: ReadonlyArray<string>,
  overrides: Partial<ThreadCheckpointSummary> = {},
): ThreadCheckpointSummary {
  return {
    runId: RunId.make(runId),
    checkpointTurnCount: turnCount,
    checkpointRef: CheckpointRef.make(`ref-${runId}`),
    status: "ready",
    files: files.map((path) => ({ path, kind: "modified", additions: 3, deletions: 1 })),
    assistantMessageId: null,
    completedAt: `2026-01-0${turnCount}T00:00:00.000Z`,
    ...overrides,
  };
}

describe("resolveChatFileDiffTarget", () => {
  it("targets the message's own turn diff when that turn modified the file", () => {
    const turn1 = makeTurnSummary("run-1", 1, ["src/app.ts"]);
    const turn2 = makeTurnSummary("run-2", 2, ["src/app.ts", "src/other.ts"]);

    expect(
      resolveChatFileDiffTarget({
        threadRelativePath: "src/app.ts",
        gitRelativePath: "src/app.ts",
        messageTurnId: turn1.runId,
        turnDiffSummaries: [turn1, turn2],
        workingTreePaths: new Set(["src/app.ts"]),
        activeDiffSelection: { kind: "branch", baseRef: null },
        isDiffPanelActive: true,
      }),
    ).toEqual({ kind: "turn", turnId: turn1.runId, filePath: "src/app.ts" });
  });

  it("stays in the active Git diff when reviewing it from the latest message", () => {
    const turn1 = makeTurnSummary("run-1", 1, ["src/app.ts"]);

    expect(
      resolveChatFileDiffTarget({
        threadRelativePath: "src/app.ts",
        gitRelativePath: "src/app.ts",
        messageTurnId: turn1.runId,
        turnDiffSummaries: [turn1],
        workingTreePaths: new Set(["src/app.ts"]),
        activeDiffSelection: { kind: "branch", baseRef: null },
        isDiffPanelActive: true,
      }),
    ).toEqual({ kind: "current-diff", filePath: "src/app.ts" });
  });

  it("opens the turn diff when the diff panel is not currently active", () => {
    const turn1 = makeTurnSummary("run-1", 1, ["src/app.ts"]);

    expect(
      resolveChatFileDiffTarget({
        threadRelativePath: "src/app.ts",
        gitRelativePath: "src/app.ts",
        messageTurnId: turn1.runId,
        turnDiffSummaries: [turn1],
        workingTreePaths: new Set(["src/app.ts"]),
        activeDiffSelection: { kind: "branch", baseRef: null },
        isDiffPanelActive: false,
      }),
    ).toEqual({ kind: "turn", turnId: turn1.runId, filePath: "src/app.ts" });
  });

  it("falls back to working tree changes and earlier turn checkpoints", () => {
    const turn1 = makeTurnSummary("run-1", 1, ["src/committed.ts"]);
    const turn2 = makeTurnSummary("run-2", 2, ["src/test.ts"]);

    expect(
      resolveChatFileDiffTarget({
        threadRelativePath: "src/manual.ts",
        gitRelativePath: "src/manual.ts",
        messageTurnId: turn2.runId,
        turnDiffSummaries: [turn1, turn2],
        workingTreePaths: new Set(["src/manual.ts"]),
        activeDiffSelection: { kind: "unstaged" },
        isDiffPanelActive: false,
      }),
    ).toEqual({ kind: "git", scope: "unstaged", filePath: "src/manual.ts" });

    expect(
      resolveChatFileDiffTarget({
        threadRelativePath: "src/committed.ts",
        gitRelativePath: "src/committed.ts",
        messageTurnId: turn2.runId,
        turnDiffSummaries: [turn1, turn2],
        workingTreePaths: new Set(),
        activeDiffSelection: { kind: "branch", baseRef: null },
        isDiffPanelActive: false,
      }),
    ).toEqual({ kind: "turn", turnId: turn1.runId, filePath: "src/committed.ts" });
  });

  it("matches files in tracked turn repositories and returns null for unmodified files", () => {
    const turn1 = makeTurnSummary("run-1", 1, [], {
      status: "missing",
      repositories: [
        {
          scopeId: CheckpointScopeId.make("repo-api"),
          name: "api",
          repositoryPath: "/work/api",
          cwd: "/work/api",
          relativePath: "api",
          baselineMissing: false,
          files: [{ path: "src/server.ts", kind: "modified", additions: 5, deletions: 0 }],
        },
      ],
    });

    expect(
      resolveChatFileDiffTarget({
        threadRelativePath: "api/src/server.ts",
        gitRelativePath: null,
        absolutePath: "/work/api/src/server.ts",
        messageTurnId: turn1.runId,
        turnDiffSummaries: [turn1],
        activeDiffSelection: { kind: "branch", baseRef: null },
        isDiffPanelActive: false,
      }),
    ).toEqual({ kind: "turn", turnId: turn1.runId, filePath: "api/src/server.ts" });

    expect(
      resolveChatFileDiffTarget({
        threadRelativePath: "README.md",
        gitRelativePath: "README.md",
        messageTurnId: turn1.runId,
        turnDiffSummaries: [turn1],
        workingTreePaths: new Set(),
        activeDiffSelection: { kind: "branch", baseRef: null },
        isDiffPanelActive: false,
      }),
    ).toBeNull();
  });
});
