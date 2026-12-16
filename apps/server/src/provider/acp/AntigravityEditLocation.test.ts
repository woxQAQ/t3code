import { describe, expect, it } from "vite-plus/test";

import {
  ANTIGRAVITY_EDIT_DIFF_OMITTED,
  antigravityEditPatch,
  antigravityFullFileEditPatch,
} from "./AntigravityEditLocation.ts";

const path = "/workspace/app.ts";
const file = Array.from({ length: 20 }, (_, i) =>
  i === 9
    ? "const target = 10;"
    : i === 14
      ? "const other = 15;"
      : `const line${i + 1} = ${i + 1};`,
).join("\n");
const replace = { TargetContent: "const target = 10;", ReplacementContent: "const target = 100;" };
const header = `--- ${path}\n+++ ${path}\n`;

describe("antigravityEditPatch", () => {
  it("finds the target inside the announced search range, in either argument casing", () => {
    const expected = `${header}@@ -10,1 +10,1 @@\n-const target = 10;\n+const target = 100;\n`;
    const readPreEditFile = () => file;
    for (const rawInput of [
      { ...replace, StartLine: 5, EndLine: 20 },
      {
        target_content: replace.TargetContent,
        replacement_content: replace.ReplacementContent,
        start_line: 5,
        end_line: 20,
      },
      {
        replacement_chunks: [
          {
            target_content: replace.TargetContent,
            replacement_content: replace.ReplacementContent,
            start_line: 5,
            end_line: 20,
          },
        ],
      },
      {
        Target: replace.TargetContent,
        Replacement: replace.ReplacementContent,
        StartLine: 5,
        EndLine: 20,
      },
      {
        target: replace.TargetContent,
        replacement: replace.ReplacementContent,
        start_line: 5,
        end_line: 20,
      },
      {
        Edits: [
          {
            Target: replace.TargetContent,
            Replacement: replace.ReplacementContent,
            StartLine: 5,
            EndLine: 20,
          },
        ],
      },
      // Like the runtime, a present PascalCase value wins, and a 0 line means unspecified.
      { ...replace, target_content: "const other = 15;", StartLine: 5, EndLine: 0 },
    ]) {
      expect(antigravityEditPatch({ path, rawInput, readPreEditFile })).toBe(expected);
    }
    for (const rawInput of [replace, { ReplacementChunks: [replace] }]) {
      expect(
        antigravityEditPatch({ path, rawInput, locations: [{ path, line: 5 }], readPreEditFile }),
      ).toBe(expected);
    }
    // A hunk replaces whole lines, so a match inside a line is not a placement.
    expect(
      antigravityEditPatch({
        path,
        rawInput: { TargetContent: "10", ReplacementContent: "100" },
        readPreEditFile,
      }),
    ).toMatch(/ snippet, line unknown$/m);
    // The range start is not the target's line: without the file, or outside the range, it stays unplaced.
    const snippet = `${header}@@ -1,1 +1,1 @@ snippet, line unknown\n-const target = 10;\n+const target = 100;\n`;
    expect(
      antigravityEditPatch({ path, rawInput: { ...replace, StartLine: 5, EndLine: 20 } }),
    ).toBe(snippet);
    expect(
      antigravityEditPatch({
        path,
        rawInput: { ...replace, StartLine: 11, EndLine: 20 },
        readPreEditFile,
      }),
    ).toBe(snippet);
  });

  it("places each replacement chunk and shifts later chunks by earlier line changes", () => {
    for (const rawInput of [
      {
        ReplacementChunks: [
          {
            TargetContent: "const other = 15;\n",
            ReplacementContent: "const other = 150;\n",
            StartLine: 15,
            EndLine: 15,
          },
          {
            TargetContent: "const target = 10;\n",
            ReplacementContent: "const target = 100;\nconst added = 1;\n",
            StartLine: 10,
            EndLine: 10,
          },
        ],
      },
      {
        Path: path,
        Edits: [
          {
            Target: "const other = 15;\n",
            Replacement: "const other = 150;\n",
          },
          {
            Target: "const target = 10;\n",
            Replacement: "const target = 100;\nconst added = 1;\n",
          },
        ],
      },
    ]) {
      expect(antigravityEditPatch({ path, rawInput, readPreEditFile: () => file })).toBe(
        [
          header.trimEnd(),
          "@@ -10,1 +10,2 @@",
          "-const target = 10;",
          "+const target = 100;",
          "+const added = 1;",
          "@@ -15,1 +16,1 @@",
          "-const other = 15;",
          "+const other = 150;",
          "",
        ].join("\n"),
      );
    }
  });

  it("omits the preview once an edit exceeds the shared diff budget", () => {
    const lines = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => `${prefix} ${index} ${"x".repeat(8)}`).join("\n");
    // A 7,000-line wholesale replacement, as one chunk.
    expect(
      antigravityEditPatch({
        path,
        rawInput: {
          TargetContent: lines("old", 7_000),
          ReplacementContent: lines("new", 7_000),
          StartLine: 1,
        },
      }),
    ).toBe(ANTIGRAVITY_EDIT_DIFF_OMITTED);
    // Chunks that each fit, but not together.
    const chunk = (start: number) => ({
      TargetContent: lines(`old-${start}`, 300),
      ReplacementContent: lines(`new-${start}`, 300),
      StartLine: start,
    });
    expect(
      antigravityEditPatch({
        path,
        rawInput: { ReplacementChunks: [chunk(1), chunk(1_000)] },
      }),
    ).toBe(ANTIGRAVITY_EDIT_DIFF_OMITTED);
    // Text over the size limit is not diffed at all.
    expect(
      antigravityEditPatch({
        path,
        rawInput: {
          TargetContent: "a".repeat(200_000),
          ReplacementContent: "b".repeat(100_000),
          StartLine: 1,
        },
      }),
    ).toBe(ANTIGRAVITY_EDIT_DIFF_OMITTED);
    expect(antigravityEditPatch({ path, rawInput: { ReplacementChunks: [chunk(1)] } })).toMatch(
      /^@@ -1,300 \+1,300 @@/m,
    );
  });

  it("diffs full before/after file contents past 8 KiB with exact line numbers and bounds oversized patches", () => {
    const largeBefore = `${Array.from({ length: 1_000 }, (_, i) => `export const row${i + 1} = "${"x".repeat(24)}";`).join("\n")}\n`;
    const largeAfter = largeBefore
      .replace(
        'export const row400 = "xxxxxxxxxxxxxxxxxxxxxxxx";',
        'export const row400 = "updated-400";',
      )
      .replace(
        'export const row900 = "xxxxxxxxxxxxxxxxxxxxxxxx";',
        'export const row900 = "updated-900";',
      );
    expect(largeBefore.length).toBeGreaterThan(32_000);
    const patch = antigravityFullFileEditPatch({
      path,
      oldText: largeBefore,
      newText: largeAfter,
    });
    expect(patch).toContain("@@ -397,7 +397,7 @@");
    expect(patch).toContain('+export const row400 = "updated-400";');
    expect(patch).toContain("@@ -897,7 +897,7 @@");
    expect(patch).toContain('+export const row900 = "updated-900";');
    expect(
      antigravityFullFileEditPatch({
        path,
        oldText: null,
        newText: "export const created = true;\n",
      }),
    ).toBe(`--- /dev/null\n+++ ${path}\n@@ -0,0 +1,1 @@\n+export const created = true;\n`);
    expect(
      antigravityFullFileEditPatch({
        path,
        oldText: null,
        newText: "x".repeat(40_000),
      }),
    ).toBe(ANTIGRAVITY_EDIT_DIFF_OMITTED);
  });
});
