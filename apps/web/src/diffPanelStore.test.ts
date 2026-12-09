import { EnvironmentId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  collectStaleReviewCollapsedKeys,
  getDiffFileReviewedRange,
  isDiffFileReviewStale,
  isDiffFileReviewed,
} from "./lib/diffReviewed";
import {
  resolveToolCallDiffTarget,
  selectThreadDiffFileReveal,
  selectThreadGitRepositoryPath,
  useDiffPanelSessionStore,
  useDiffPanelStore,
} from "./diffPanelStore";

describe("diffPanelStore", () => {
  beforeEach(() => {
    useDiffPanelStore.setState({
      byThreadKey: {},
      fileRevealByThreadKey: {},
      branchBaseRefByThreadKey: {},
      gitRepositoryPathByThreadKey: {},
    });
    useDiffPanelSessionStore.setState({
      collapsedFileKeysByScopeKey: {},
      knownFileKeysByScopeKey: {},
      reviewedFilesByScopeKey: {},
      reviewCollapsedRevisionsByScopeKey: {},
    });
  });

  it("keeps a tool call selection independent of checkpoints and allows returning to Git changes", () => {
    const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
    const target = {
      threadId: ThreadId.make("child"),
      itemId: TurnItemId.make("edit"),
      revision: "1",
    };
    const store = useDiffPanelStore.getState();
    store.selectToolCall(ref, target);
    store.reconcileTurnSelection(ref, []);
    expect(useDiffPanelStore.getState().byThreadKey[scopedThreadKey(ref)]).toEqual({
      kind: "tool-call",
      ...target,
    });
    store.selectGitScope(ref, "branch");
    expect(useDiffPanelStore.getState().byThreadKey[scopedThreadKey(ref)]).toEqual({
      kind: "branch",
      baseRef: null,
    });
  });

  it("refreshes a live tool-call target when its source item completes", () => {
    const target = {
      threadId: ThreadId.make("child"),
      itemId: TurnItemId.make("edit"),
      revision: "live",
    };
    const now = DateTime.makeUnsafe("2026-10-28T00:00:00Z");
    const row = {
      position: 0,
      visibility: "local" as const,
      sourceThreadId: target.threadId,
      sourceItemId: target.itemId,
      item: {
        id: target.itemId,
        threadId: target.threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running" as const,
        title: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "file_change" as const,
        fileName: "a.ts",
      },
    };
    expect(resolveToolCallDiffTarget(target, [row])).toBe(target);
    const completed = {
      ...row,
      item: { ...row.item, status: "completed" as const, completedAt: now },
    };
    expect(resolveToolCallDiffTarget(target, [completed])).toEqual({
      ...target,
      revision: DateTime.formatIso(now),
    });
    expect(
      resolveToolCallDiffTarget(target, [{ ...completed, sourceThreadId: ThreadId.make("other") }]),
    ).toBe(target);
    expect(resolveToolCallDiffTarget(target, [])).toBe(target);
  });

  it("retains fold choices when a panel consumer returns with fresh defaults", () => {
    const scopeKey = "environment-1:thread-1:branch";
    const defaults = new Set(["src/app.ts", "src/index.ts"]);
    useDiffPanelSessionStore
      .getState()
      .updateCollapsedFileKeys(scopeKey, [...defaults], defaults, (current) => {
        const next = new Set(current);
        next.delete("src/app.ts");
        return next;
      });

    expect(useDiffPanelSessionStore.getState().collapsedFileKeysByScopeKey[scopeKey]).toEqual(
      new Set(["src/index.ts"]),
    );

    useDiffPanelSessionStore
      .getState()
      .updateCollapsedFileKeys(scopeKey, [...defaults], new Set(), (current) => {
        const next = new Set(current);
        next.delete("src/index.ts");
        return next;
      });
    expect(useDiffPanelSessionStore.getState().collapsedFileKeysByScopeKey[scopeKey]).toEqual(
      new Set(),
    );

    useDiffPanelSessionStore
      .getState()
      .updateCollapsedFileKeys(scopeKey, [...defaults], defaults, (current) => current);
    expect(useDiffPanelSessionStore.getState().collapsedFileKeysByScopeKey[scopeKey]).toEqual(
      new Set(),
    );
    expect(defaults).toEqual(new Set(["src/app.ts", "src/index.ts"]));
  });

  it("keeps a thread's Git repository until another checkout is chosen or the thread is removed", () => {
    const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
    const other = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("other") };
    const repository = (threadRef: typeof ref) =>
      selectThreadGitRepositoryPath(useDiffPanelStore.getState(), threadRef);
    const store = useDiffPanelStore.getState();
    store.selectGitRepository(ref, "/work/api");
    expect(repository(ref)).toBe("/work/api");
    expect(repository(other)).toBeNull();
    store.selectGitRepository(ref, null);
    expect(repository(ref)).toBeNull();

    store.selectCommit(ref, "abc123", "/work/web");
    expect(repository(ref)).toBe("/work/web");
    store.selectCommit(ref, "def456", null);
    expect(repository(ref)).toBeNull();

    store.selectGitRepository(other, "/work/api");
    store.removeThread(other);
    expect(repository(other)).toBeNull();
  });

  it("tracks session file and line reveal targets across turn and git scopes", () => {
    const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
    const store = useDiffPanelStore.getState();

    store.selectTurn(ref, RunId.make("run-1"), "src/app.ts", { line: 42, endLine: 58 });
    expect(selectThreadDiffFileReveal(useDiffPanelStore.getState(), ref)).toEqual({
      filePath: "src/app.ts",
      line: 42,
      endLine: 58,
      revealRequestId: 1,
    });

    store.revealFile(ref, { filePath: "src/app.ts", line: 90 });
    expect(selectThreadDiffFileReveal(useDiffPanelStore.getState(), ref)).toEqual({
      filePath: "src/app.ts",
      line: 90,
      revealRequestId: 2,
    });

    store.selectGitScope(ref, "unstaged", { filePath: "src/next.ts", line: 12 });
    expect(useDiffPanelStore.getState().byThreadKey[scopedThreadKey(ref)]).toEqual({
      kind: "unstaged",
    });
    expect(selectThreadDiffFileReveal(useDiffPanelStore.getState(), ref)).toEqual({
      filePath: "src/next.ts",
      line: 12,
      revealRequestId: 3,
    });

    store.selectGitScope(ref, "branch");
    expect(selectThreadDiffFileReveal(useDiffPanelStore.getState(), ref)).toBeNull();
  });

  it("tracks reviewed files, auto-folds on toggle, and unfolds stale reviewed edits", () => {
    const scopeKey = "environment-1:thread-1:branch";
    const fileKeys = ["a.ts", "b.ts", "c.ts"];
    const defaults = new Set<string>();
    const session = useDiffPanelSessionStore.getState();

    // Mark a.ts reviewed at rev-1 -> reviewed and auto-collapsed.
    session.setReviewedFiles(
      scopeKey,
      [{ fileKey: "a.ts", reviewed: true, revision: "rev-1" }],
      fileKeys,
      defaults,
    );
    let current = useDiffPanelSessionStore.getState();
    expect(isDiffFileReviewed(current.reviewedFilesByScopeKey[scopeKey], "a.ts", "rev-1")).toBe(
      true,
    );
    expect(current.collapsedFileKeysByScopeKey[scopeKey]).toEqual(new Set(["a.ts"]));

    // Manually expanding a reviewed file keeps its reviewed mark.
    session.updateCollapsedFileKeys(scopeKey, fileKeys, defaults, (collapsed) => {
      const next = new Set(collapsed);
      next.delete("a.ts");
      return next;
    });
    current = useDiffPanelSessionStore.getState();
    expect(isDiffFileReviewed(current.reviewedFilesByScopeKey[scopeKey], "a.ts", "rev-1")).toBe(
      true,
    );
    expect(current.collapsedFileKeysByScopeKey[scopeKey]).toEqual(new Set());

    // Mark b.ts reviewed at rev-1, then edit b.ts to rev-2 -> becomes stale and unfolds.
    session.setReviewedFiles(
      scopeKey,
      [{ fileKey: "b.ts", reviewed: true, revision: "rev-1" }],
      fileKeys,
      defaults,
    );
    current = useDiffPanelSessionStore.getState();
    expect(isDiffFileReviewed(current.reviewedFilesByScopeKey[scopeKey], "b.ts", "rev-2")).toBe(
      false,
    );
    expect(isDiffFileReviewStale(current.reviewedFilesByScopeKey[scopeKey], "b.ts", "rev-2")).toBe(
      true,
    );
    const staleCollapsed = collectStaleReviewCollapsedKeys(
      current.reviewCollapsedRevisionsByScopeKey[scopeKey],
      new Map([
        ["a.ts", "rev-1"],
        ["b.ts", "rev-2"],
        ["c.ts", "rev-1"],
      ]),
    );
    expect(staleCollapsed).toEqual(new Set(["b.ts"]));

    // Manually collapsing a stale file sticks instead of reverting to expanded.
    session.updateCollapsedFileKeys(
      scopeKey,
      fileKeys,
      defaults,
      (collapsed) => {
        expect(collapsed.has("b.ts")).toBe(false);
        const next = new Set(collapsed);
        next.add("b.ts");
        return next;
      },
      staleCollapsed,
    );
    current = useDiffPanelSessionStore.getState();
    expect(current.collapsedFileKeysByScopeKey[scopeKey]?.has("b.ts")).toBe(true);
    expect(
      collectStaleReviewCollapsedKeys(
        current.reviewCollapsedRevisionsByScopeKey[scopeKey],
        new Map([["b.ts", "rev-2"]]),
      ),
    ).toEqual(new Set());

    // Unmarking reviewed expands and removes the mark.
    session.setReviewedFiles(
      scopeKey,
      [{ fileKey: "a.ts", reviewed: false, revision: "rev-1" }],
      fileKeys,
      defaults,
    );
    current = useDiffPanelSessionStore.getState();
    expect(isDiffFileReviewed(current.reviewedFilesByScopeKey[scopeKey], "a.ts", "rev-1")).toBe(
      false,
    );
    expect(current.collapsedFileKeysByScopeKey[scopeKey]?.has("a.ts")).toBe(false);

    // Shift-click range helper covers inclusive slices in either direction.
    const items = fileKeys.map((fileKey) => ({ fileKey }));
    expect(getDiffFileReviewedRange(items, "c.ts", "a.ts")).toEqual(items);
    expect(getDiffFileReviewedRange(items, "a.ts", "b.ts")).toEqual(items.slice(0, 2));
    expect(getDiffFileReviewedRange(items, "b.ts", null)).toEqual([items[1]]);
  });
});
