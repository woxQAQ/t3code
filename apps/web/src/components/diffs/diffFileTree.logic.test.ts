import { describe, expect, it } from "vite-plus/test";

import { buildDiffFileTreeUpdates, diffFileTreeRowDecoration } from "./diffFileTree.logic";

describe("buildDiffFileTreeUpdates", () => {
  it("adds a new file's directories before the file", () => {
    expect(buildDiffFileTreeUpdates(["README.md"], ["README.md", "src/lib/a.ts"])).toEqual([
      { type: "add", path: "src/" },
      { type: "add", path: "src/lib/" },
      { type: "add", path: "src/lib/a.ts" },
    ]);
  });
});

describe("diffFileTreeRowDecoration", () => {
  it("formats additions and deletions with diff foreground colors", () => {
    expect(diffFileTreeRowDecoration({ additions: 12, deletions: 3 })).toEqual({
      text: "+12 -3",
      parts: [
        { text: "+12", color: "var(--diff-addition-foreground)" },
        { text: "-3", color: "var(--diff-deletion-foreground)" },
      ],
    });
  });

  it("omits zero counts and returns null when there are no line changes", () => {
    expect(diffFileTreeRowDecoration({ additions: 5, deletions: 0 })).toEqual({
      text: "+5",
      parts: [{ text: "+5", color: "var(--diff-addition-foreground)" }],
    });
    expect(diffFileTreeRowDecoration({ additions: 0, deletions: 4 })).toEqual({
      text: "-4",
      parts: [{ text: "-4", color: "var(--diff-deletion-foreground)" }],
    });
    expect(diffFileTreeRowDecoration({ additions: 0, deletions: 0 })).toBeNull();
    expect(diffFileTreeRowDecoration(undefined)).toBeNull();
  });
});
