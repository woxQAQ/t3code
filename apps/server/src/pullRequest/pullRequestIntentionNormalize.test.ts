import { describe, expect, it } from "vite-plus/test";

import {
  buildIntentionPromptPayload,
  normalizeFileDiffAnnotations,
  normalizeIntentionGroups,
  parsePullRequestDiffForIntentions,
  prepareNumberedDiffForAnnotations,
} from "./pullRequestIntentionNormalize.ts";

describe("pullRequestIntentionNormalize", () => {
  it("parses added, modified, renamed, deleted, and omitted files from paged diff slices", () => {
    const parsed = parsePullRequestDiffForIntentions([
      {
        patch: [
          "diff --git a/src/added.ts b/src/added.ts",
          "new file mode 100644",
          "--- /dev/null",
          "+++ b/src/added.ts",
          "@@ -0,0 +1,2 @@",
          "+export const a = 1;",
          "+export const b = 2;",
          "diff --git a/src/oldName.ts b/src/newName.ts",
          "similarity index 90%",
          "rename from src/oldName.ts",
          "rename to src/newName.ts",
          "--- a/src/oldName.ts",
          "+++ b/src/newName.ts",
          "@@ -1,2 +1,2 @@",
          "-old()",
          "+renamed()",
          "diff --git a/src/gone.ts b/src/gone.ts",
          "deleted file mode 100644",
          "--- a/src/gone.ts",
          "+++ /dev/null",
          "@@ -1 +0,0 @@",
          "-removed()",
        ].join("\n"),
        omittedFileStats: [{ path: "assets/large.bin", additions: 120, deletions: 0 }],
      },
    ]);

    expect(
      parsed.map((file) => [
        file.path,
        file.status,
        file.previousPath,
        file.additions,
        file.deletions,
      ]),
    ).toEqual([
      ["src/added.ts", "added", null, 2, 0],
      ["src/newName.ts", "renamed", "src/oldName.ts", 1, 1],
      ["src/gone.ts", "deleted", null, 0, 1],
      ["assets/large.bin", "modified", null, 120, 0],
    ]);
  });

  it("enforces diff budgets while keeping 100% of file metadata and skipping unchanged files on incremental updates", () => {
    const files = parsePullRequestDiffForIntentions([
      {
        patch: [
          "diff --git a/src/coreA.ts b/src/coreA.ts",
          "--- a/src/coreA.ts",
          "+++ b/src/coreA.ts",
          "@@ -1 +1,2 @@",
          `+${"a".repeat(600)}`,
          "diff --git a/src/coreB.ts b/src/coreB.ts",
          "--- a/src/coreB.ts",
          "+++ b/src/coreB.ts",
          "@@ -1 +1,2 @@",
          "+export const updated = true;",
          "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
          "--- a/pnpm-lock.yaml",
          "+++ b/pnpm-lock.yaml",
          "@@ -1 +1,2 @@",
          "+lockfile: 9",
        ].join("\n"),
      },
    ]);

    const incremental = buildIntentionPromptPayload(files, {
      changedPathsSincePrevious: new Set(["src/coreB.ts"]),
      perFileBudgetChars: 300,
      totalBudgetChars: 1000,
    });

    expect(incremental.fileInputs.map((file) => file.path)).toEqual([
      "src/coreA.ts",
      "src/coreB.ts",
      "pnpm-lock.yaml",
    ]);
    expect(incremental.diffPatch).toContain("src/coreB.ts");
    expect(incremental.diffPatch).not.toContain("src/coreA.ts");
    expect(incremental.diffPatch).not.toContain("pnpm-lock.yaml");
  });

  it("drops hallucinations, deduplicates primary ownership, validates touches, and guarantees 100% file coverage", () => {
    const normalized = normalizeIntentionGroups(
      {
        groups: [
          {
            id: "Core API",
            title: "Core API",
            summary: "Adds service.",
            kind: "core",
            attention: { kind: "contract", note: "Check schema." },
            files: [
              { path: "src/service.ts", note: "Main service" },
              { path: "/etc/passwd", note: "Hallucinated" },
            ],
            alsoTouches: [],
          },
          {
            id: "UI Wiring",
            title: "UI Wiring",
            summary: "Connects UI.",
            kind: "core",
            attention: { kind: "risk", note: "   " },
            files: [
              // Duplicate of group 1: must be dropped from primary ownership here
              { path: "src/service.ts", note: "Duplicate" },
              { path: "src/ui.tsx", note: "Button" },
            ],
            alsoTouches: [
              { path: "src/service.ts", line: 12, note: "Calls export" },
              { path: "src/ui.tsx", line: 4, note: "Self touch must drop" },
              { path: "src/nonexistent.ts", line: 1, note: "Hallucinated touch" },
              { path: "src/service.ts", line: 99999, note: "Out-of-bounds line" },
            ],
          },
          {
            id: "empty",
            title: "Only hallucinations",
            summary: "",
            kind: "supporting",
            attention: null,
            files: [{ path: "src/fake.ts", note: "" }],
            alsoTouches: [],
          },
        ],
      },
      [
        { path: "src/service.ts", maxNewLine: 50 },
        { path: "src/service.test.ts", maxNewLine: 80 },
        { path: "src/ui.tsx", maxNewLine: 40 },
        { path: "pnpm-lock.yaml", maxNewLine: 200 },
      ],
    );

    expect(normalized.map((group) => group.id)).toEqual(["core-api", "ui-wiring", "generated"]);
    // Omitted test paired with its owning source group!
    expect(normalized[0]!.files.map((file) => file.path)).toEqual([
      "src/service.ts",
      "src/service.test.ts",
    ]);
    // Blank attention note stripped to null, duplicate primary removed, valid alsoTouches kept.
    expect(normalized[1]!.attention).toBeNull();
    expect(normalized[1]!.files.map((file) => file.path)).toEqual(["src/ui.tsx"]);
    expect(normalized[1]!.alsoTouches).toEqual([
      { path: "src/service.ts", line: 12, note: "Calls export" },
    ]);
    // Omitted lockfile deterministically bucketed at tail.
    expect(normalized[2]!.kind).toBe("mechanical");
    expect(normalized[2]!.files.map((file) => file.path)).toEqual(["pnpm-lock.yaml"]);
  });

  it("prefixes diff hunks with explicit line coordinates and drops hallucinated annotation lines", () => {
    const patchSection = [
      "diff --git a/src/cache.ts b/src/cache.ts",
      "--- a/src/cache.ts",
      "+++ b/src/cache.ts",
      "@@ -10,4 +10,5 @@ export function readCache() {",
      " const key = makeKey();",
      "-if (!key) return null;",
      "+if (!key) return undefined;",
      "+metrics.inc('miss');",
      " return store.get(key);",
      " }",
    ].join("\n");

    const prepared = prepareNumberedDiffForAnnotations(patchSection);
    expect(prepared.numberedDiff).toContain("[old:L10 new:L10]  const key = makeKey();");
    expect(prepared.numberedDiff).toContain("[old:L11] -if (!key) return null;");
    expect(prepared.numberedDiff).toContain("[new:L11] +if (!key) return undefined;");
    expect(prepared.numberedDiff).toContain("[new:L12] +metrics.inc('miss');");
    expect(prepared.numberedDiff).toContain("[old:L12 new:L13]  return store.get(key);");
    expect(prepared.patchHash).toMatch(/^[0-9a-f]{16}$/);

    const annotations = normalizeFileDiffAnnotations(
      {
        annotations: [
          {
            side: "new",
            line: 12,
            kind: "flow",
            title: "Records cache miss metric",
            body: "Tracks misses after the guard.",
          },
          // Duplicate line on same side should be dropped.
          {
            side: "new",
            line: 12,
            kind: "why",
            title: "Duplicate anchor",
            body: "Should not appear.",
          },
          // Out-of-hunk line must be dropped rather than snapped.
          {
            side: "new",
            line: 999,
            kind: "risk",
            title: "Hallucinated line",
            body: "Outside diff hunks.",
          },
          // Earlier line should sort before line 12.
          {
            side: "old",
            line: 11,
            kind: "contract",
            title: "Return value changed from null to undefined",
            body: "Callers checking === null need adjustment.",
          },
          // Blank title must be dropped.
          {
            side: "new",
            line: 11,
            kind: "why",
            title: "   ",
            body: "Empty title",
          },
        ],
      },
      prepared,
      "modified",
    );

    expect(annotations).toEqual([
      {
        side: "old",
        line: 11,
        kind: "contract",
        title: "Return value changed from null to undefined",
        body: "Callers checking === null need adjustment.",
      },
      {
        side: "new",
        line: 12,
        kind: "flow",
        title: "Records cache miss metric",
        body: "Tracks misses after the guard.",
      },
    ]);
  });

  it("caps file annotations at 5 and maps deleted-file anchors to the old side", () => {
    const deletedPatch = [
      "diff --git a/src/legacy.ts b/src/legacy.ts",
      "deleted file mode 100644",
      "--- a/src/legacy.ts",
      "+++ /dev/null",
      "@@ -1,6 +1,0 @@",
      "-line1();",
      "-line2();",
      "-line3();",
      "-line4();",
      "-line5();",
      "-line6();",
    ].join("\n");

    const prepared = prepareNumberedDiffForAnnotations(deletedPatch);
    const annotations = normalizeFileDiffAnnotations(
      {
        annotations: [1, 2, 3, 4, 5, 6].map((line) => ({
          side: "new" as const,
          line,
          kind: "why" as const,
          title: `Note ${line}`,
          body: `Removed step ${line}.`,
        })),
      },
      prepared,
      "deleted",
    );

    expect(annotations).toHaveLength(5);
    expect(annotations.every((entry) => entry.side === "old")).toBe(true);
    expect(annotations.map((entry) => entry.line)).toEqual([1, 2, 3, 4, 5]);
  });
});
