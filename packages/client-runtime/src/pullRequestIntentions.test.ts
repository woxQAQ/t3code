import {
  ProviderInstanceId,
  type PullRequestIntentionPlan,
  type PullRequestReviewGuide,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHeuristicIntentionGroups,
  classifyIntentionRule,
  guideStopGroupId,
  NEW_SINCE_PLAN_GROUP_ID,
  orderFilesByIntention,
  projectIntentionGroupsFromGuide,
  reconcileIntentionGroups,
  selectBestIntentionPlan,
} from "./pullRequestIntentions.ts";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5-mini",
};

const sampleGuide = (
  headSha: string,
  generatedAt = "2026-12-15T00:00:00.000Z",
): PullRequestReviewGuide => ({
  headSha,
  generatedAt,
  modelSelection,
  stops: [
    {
      title: "RPC contracts",
      summary: "Adds the new RPC methods.",
      attention: { kind: "contract", note: "Check backward compatibility." },
      excerpts: [
        {
          path: "packages/contracts/src/rpc.ts",
          side: "new",
          start: 42,
          end: 52,
          caption: "Add RPC",
        },
      ],
      files: [{ path: "packages/contracts/src/feature.ts", note: "Schemas" }],
      notes: [],
      questions: [],
    },
    {
      title: "Server handler",
      summary: "Wires the new handler and uses shared RPC definitions.",
      attention: null,
      excerpts: [
        {
          path: "packages/contracts/src/rpc.ts",
          side: "new",
          start: 90,
          end: 98,
          caption: "Group registration",
        },
        { path: "apps/server/src/ws.ts", side: "new", start: 120, end: 135, caption: "WS handler" },
      ],
      files: [],
      notes: [],
      questions: [],
    },
    {
      title: "Lockfiles",
      summary: "Updated lockfile.",
      attention: null,
      excerpts: [],
      files: [{ path: "pnpm-lock.yaml" }],
      notes: [],
      questions: [],
    },
  ],
});

const sampleFastPlan = (
  headSha: string,
  generatedAt = "2026-12-15T01:00:00.000Z",
): PullRequestIntentionPlan => ({
  headSha,
  generatedAt,
  source: "fast",
  modelSelection,
  groups: [
    {
      id: "contracts",
      title: "Contracts",
      summary: "Wire schemas.",
      kind: "core",
      attention: null,
      files: [
        { path: "packages/contracts/src/feature.ts", note: "Schemas" },
        { path: "packages/contracts/src/rpc.ts" },
      ],
      alsoTouches: [],
    },
    {
      id: "server",
      title: "Server handler",
      summary: "Implements handler.",
      kind: "core",
      attention: null,
      files: [{ path: "apps/server/src/ws.ts" }],
      alsoTouches: [{ path: "packages/contracts/src/rpc.ts", line: 90, note: "Registers RPC" }],
    },
  ],
});

describe("pullRequestIntentions", () => {
  it("projects ReviewGuide stops into primary-ownership groups plus alsoTouches", () => {
    const projected = projectIntentionGroupsFromGuide(sampleGuide("sha-a"), [
      "packages/contracts/src/rpc.ts",
      "packages/contracts/src/feature.ts",
      "apps/server/src/ws.ts",
      "pnpm-lock.yaml",
      "docs/readme.md",
    ]);

    expect(projected.source).toBe("guide");
    expect(projected.groups.map((group) => group.id)).toEqual([
      guideStopGroupId(0),
      guideStopGroupId(1),
      guideStopGroupId(2),
      "docs",
    ]);
    expect(projected.groups[0]!.files.map((file) => file.path)).toEqual([
      "packages/contracts/src/rpc.ts",
      "packages/contracts/src/feature.ts",
    ]);
    expect(projected.groups[1]!.files.map((file) => file.path)).toEqual(["apps/server/src/ws.ts"]);
    expect(projected.groups[1]!.alsoTouches).toEqual([
      { path: "packages/contracts/src/rpc.ts", line: 90, note: "Group registration" },
    ]);
    expect(projected.groups[2]!.kind).toBe("mechanical");
    expect(projected.groups[3]!.files.map((file) => file.path)).toEqual(["docs/readme.md"]);
  });

  it("enforces freshness priority: guide@current > fast@current > newer(guide@old, fast@old) > null", () => {
    const guideA = sampleGuide("sha-a", "2026-12-15T01:00:00.000Z");
    const guideB = sampleGuide("sha-b", "2026-12-15T03:00:00.000Z");
    const fastA = sampleFastPlan("sha-a", "2026-12-15T02:00:00.000Z");
    const fastB = sampleFastPlan("sha-b", "2026-12-15T02:30:00.000Z");

    // Fresh guide@B beats fresh fast@B.
    expect(
      selectBestIntentionPlan({ guide: guideB, storedPlan: fastB, currentHeadSha: "sha-b" })
        ?.source,
    ).toBe("guide");

    // Fresh fast@B beats stale guide@A.
    const fastOverStaleGuide = selectBestIntentionPlan({
      guide: guideA,
      storedPlan: fastB,
      currentHeadSha: "sha-b",
    });
    expect(fastOverStaleGuide?.source).toBe("fast");
    expect(fastOverStaleGuide?.headSha).toBe("sha-b");

    // When both are stale, the newer timestamp wins.
    const newerStale = selectBestIntentionPlan({
      guide: guideA,
      storedPlan: fastA,
      currentHeadSha: "sha-c",
    });
    expect(newerStale?.source).toBe("fast");
  });

  it("classifies files into deterministic rule groups with first-match priority", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["src/index.ts", "code"],
      ["src/config.ts", "code"],
      ["apps/web/src/i18n/messages.ts", "code"],
      ["src/foo.test.ts", "tests"],
      ["src/__tests__/foo.ts", "tests"],
      ["test/foo.ts", "tests"],
      ["pkg/server_test.go", "tests"],
      ["app/test_views.py", "tests"],
      ["src/Button.stories.tsx", "tests"],
      ["src/__snapshots__/foo.ts.snap", "tests"],
      ["e2e/login.ts", "tests"],
      ["src/fixtures/pr.json", "tests"],
      ["README.md", "docs"],
      ["docs/guide.mdx", "docs"],
      // Specific docs rule wins over .github config catch-all.
      [".github/CONTRIBUTING.md", "docs"],
      ["package.json", "deps"],
      ["packages/web/package.json", "deps"],
      ["pnpm-workspace.yaml", "deps"],
      ["Cargo.toml", "deps"],
      ["go.mod", "deps"],
      ["requirements.txt", "deps"],
      // Lockfiles and generated output land in generated, not deps or config.
      ["pnpm-lock.yaml", "generated"],
      ["Cargo.lock", "generated"],
      ["dist/bundle.js", "generated"],
      ["schema.generated.ts", "generated"],
      ["server/apps/api/drizzle/meta/0031_snapshot.json", "generated"],
      ["server/apps/api/drizzle/meta/_journal.json", "generated"],
      [".eslintrc.json", "config"],
      [".github/workflows/ci.yml", "config"],
      ["tsconfig.json", "config"],
      ["Dockerfile", "config"],
      ["vite.config.ts", "config"],
      ["apps/web/src/i18n/translations/zh.json", "i18n"],
      ["packages/app/locales/de.json", "i18n"],
      // Binary assets land in other regardless of directory.
      ["docs/logo.png", "other"],
      ["public/font.woff2", "other"],
    ];

    for (const [path, expected] of cases) {
      expect(classifyIntentionRule(path), path).toBe(expected);
    }
    expect(classifyIntentionRule("docs/custom.dat", { isBinary: true })).toBe("other");
  });

  it("builds flat rule-based fallback groups without splitting Code by directory", () => {
    const groups = buildHeuristicIntentionGroups([
      {
        path: "apps/server/src/billing/service.ts",
        additionLines: ['import { Invoice } from "../../../../packages/contracts/src/billing";'],
        deletionLines: [],
      },
      {
        path: "packages/contracts/src/billing.ts",
        additionLines: ["export const Invoice = {};"],
        deletionLines: [],
      },
      {
        path: "apps/web/src/components/InvoiceBadge.tsx",
        additionLines: ["export function InvoiceBadge() { return null; }"],
        deletionLines: [],
      },
      {
        path: "apps/server/src/billing/service.test.ts",
        additionLines: ['import { run } from "./service";'],
        deletionLines: [],
      },
      {
        path: ".github/workflows/ci.yml",
        additionLines: ["name: CI"],
        deletionLines: [],
      },
      {
        path: "package.json",
        additionLines: ['"name": "app"'],
        deletionLines: [],
      },
      {
        path: "docs/billing.md",
        additionLines: ["# Billing"],
        deletionLines: [],
      },
      {
        path: "apps/web/src/i18n/translations/zh.json",
        additionLines: ['"a": "b"'],
        deletionLines: [],
      },
      {
        path: "pnpm-lock.yaml",
        additionLines: ["lockfileVersion: 9"],
        deletionLines: [],
      },
      {
        path: "docs/diagram.png",
        additionLines: [],
        deletionLines: [],
      },
    ]);

    expect(groups.map((group) => [group.id, group.kind])).toEqual([
      ["rule-code", "core"],
      ["rule-tests", "supporting"],
      ["rule-config", "supporting"],
      ["rule-deps", "supporting"],
      ["rule-docs", "supporting"],
      ["rule-i18n", "mechanical"],
      ["rule-generated", "mechanical"],
      ["rule-other", "mechanical"],
    ]);
    // All source files across different directories stay in one Code group, ordered by imports.
    const codePaths = groups[0]!.files.map((file) => file.path);
    expect(codePaths).toHaveLength(3);
    expect(codePaths.indexOf("packages/contracts/src/billing.ts")).toBeLessThan(
      codePaths.indexOf("apps/server/src/billing/service.ts"),
    );
    expect(codePaths).toContain("apps/web/src/components/InvoiceBadge.tsx");
    expect(groups[7]!.files.map((file) => file.path)).toEqual(["docs/diagram.png"]);
  });

  it("reconciles multi-round pushes: follows renames, prepends new files, drops reverted files, tracks changed state", () => {
    const plan = sampleFastPlan("sha-old-1234567");
    const reconciled = reconcileIntentionGroups({
      plan,
      currentHeadSha: "sha-new-9876543",
      currentFiles: [
        // Renamed from feature.ts -> featureV2.ts (should inherit into "contracts")
        {
          path: "packages/contracts/src/featureV2.ts",
          previousPath: "packages/contracts/src/feature.ts",
          additions: 10,
          deletions: 2,
          viewed: true,
          stale: true,
        },
        // Unchanged & viewed
        {
          path: "packages/contracts/src/rpc.ts",
          additions: 4,
          deletions: 0,
          viewed: true,
          stale: false,
        },
        // Brand new file added in new push (should appear at top in synthetic group)
        {
          path: "apps/web/src/newPanel.tsx",
          additions: 40,
          deletions: 0,
          viewed: false,
          stale: false,
        },
        // Note: apps/server/src/ws.ts was reverted, so "server" group becomes empty and hides.
      ],
    });

    expect(reconciled.stale).toBe(true);
    expect(reconciled.addedSincePlanCount).toBe(1);
    expect(reconciled.changedSincePlanCount).toBe(1);
    expect(reconciled.groups.map((group) => group.id)).toEqual([
      NEW_SINCE_PLAN_GROUP_ID,
      "contracts",
    ]);
    expect(reconciled.groups[0]!.syntheticKind).toBe("new-since-plan");
    expect(reconciled.groups[0]!.files.map((file) => file.path)).toEqual([
      "apps/web/src/newPanel.tsx",
    ]);
    const contracts = reconciled.groups[1]!;
    expect(contracts.files.map((file) => file.path)).toEqual([
      "packages/contracts/src/featureV2.ts",
      "packages/contracts/src/rpc.ts",
    ]);
    expect(contracts.files[0]!.renamedFrom).toBe("packages/contracts/src/feature.ts");
    expect(contracts.viewedCount).toBe(1);
    expect(contracts.changedCount).toBe(1);
    expect(contracts.allViewed).toBe(false);
  });

  it("keeps unloaded server-planned files visible when diff slices are partial", () => {
    const plan = sampleFastPlan("sha-a");
    const reconciled = reconcileIntentionGroups({
      plan,
      currentHeadSha: "sha-a",
      isPartialList: true,
      currentFiles: [{ path: "packages/contracts/src/feature.ts", additions: 5, deletions: 0 }],
    });

    expect(reconciled.groups).toHaveLength(2);
    expect(reconciled.groups[0]!.files[0]!.loaded).toBe(true);
    expect(reconciled.groups[0]!.files[1]!.loaded).toBe(false);
    expect(reconciled.groups[1]!.files[0]!.loaded).toBe(false);
  });

  it("orders files by intention group and filters cleanly when focused on a single group", () => {
    const plan = sampleFastPlan("sha-a");
    const diffFiles = [
      { path: "apps/server/src/ws.ts", additionLines: [], deletionLines: [] },
      { path: "packages/contracts/src/rpc.ts", additionLines: [], deletionLines: [] },
      { path: "packages/contracts/src/feature.ts", additionLines: [], deletionLines: [] },
    ];
    const reconciled = reconcileIntentionGroups({
      plan,
      currentHeadSha: "sha-a",
      currentFiles: diffFiles.map((file) => ({ path: file.path })),
    });

    const orderedAll = orderFilesByIntention(diffFiles, reconciled, (file) => file.path);
    expect(orderedAll.map((file) => file.path)).toEqual([
      "packages/contracts/src/feature.ts",
      "packages/contracts/src/rpc.ts",
      "apps/server/src/ws.ts",
    ]);

    const focused = orderFilesByIntention(diffFiles, reconciled, (file) => file.path, "server");
    expect(focused.map((file) => file.path)).toEqual(["apps/server/src/ws.ts"]);
  });

  it("omits hidden paths from reconciled groups, stats, touches, and partial-list placeholders", () => {
    const plan: PullRequestIntentionPlan = {
      ...sampleFastPlan("sha-a"),
      groups: [
        {
          id: "freezer",
          title: "Require freezer capability in snapshot manifests",
          summary: "Gates snapshots on freezer capability.",
          kind: "core",
          attention: null,
          files: [
            { path: "internal/store/snapshot/manifest.go" },
            { path: "internal/store/snapshot/snapshot_test.go" },
          ],
          alsoTouches: [{ path: "internal/sandbox/vm_test.go", note: "Test helper" }],
        },
        {
          id: "tests-only",
          title: "Unit tests",
          summary: "Only tests.",
          kind: "supporting",
          attention: null,
          files: [{ path: "internal/sandbox/vm_test.go" }],
          alsoTouches: [],
        },
      ],
    };

    const reconciled = reconcileIntentionGroups({
      plan,
      currentHeadSha: "sha-a",
      isPartialList: true,
      isPathHidden: (path) => path.endsWith("_test.go"),
      currentFiles: [
        { path: "internal/store/snapshot/manifest.go", additions: 11, deletions: 0 },
        { path: "internal/store/snapshot/snapshot_test.go", additions: 4, deletions: 3 },
      ],
    });

    expect(reconciled.groups.map((group) => group.id)).toEqual(["freezer"]);
    expect(reconciled.groups[0]!.totalFiles).toBe(1);
    expect(reconciled.groups[0]!.additions).toBe(11);
    expect(reconciled.groups[0]!.deletions).toBe(0);
    expect(reconciled.groups[0]!.files.map((file) => file.path)).toEqual([
      "internal/store/snapshot/manifest.go",
    ]);
    expect(reconciled.groups[0]!.alsoTouches).toEqual([]);
  });
});
