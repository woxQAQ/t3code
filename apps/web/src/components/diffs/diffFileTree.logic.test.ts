import { describe, expect, it } from "vite-plus/test";

import {
  buildDiffFileTreeUpdates,
  collectDirectoryPaths,
  diffFileTreeModel,
  diffFileTreeRowDecoration,
} from "./diffFileTree.logic";

describe("buildDiffFileTreeUpdates", () => {
  it("adds a new file's directories before the file", () => {
    expect(buildDiffFileTreeUpdates(["README.md"], ["README.md", "src/lib/a.ts"])).toEqual([
      { type: "add", path: "src/" },
      { type: "add", path: "src/lib/" },
      { type: "add", path: "src/lib/a.ts" },
    ]);
  });

  it("removes a gone file's directories after the file, deepest first", () => {
    expect(buildDiffFileTreeUpdates(["README.md", "src/lib/a.ts"], ["README.md"])).toEqual([
      { type: "remove", path: "src/lib/a.ts" },
      { type: "remove", path: "src/lib/", recursive: true },
      { type: "remove", path: "src/", recursive: true },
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

describe("collectDirectoryPaths", () => {
  it("lists each parent directory once, in first-seen order", () => {
    expect(collectDirectoryPaths(["README.md", "src/lib/a.ts", "src/b.ts", "docs/x.md"])).toEqual([
      "src/",
      "src/lib/",
      "docs/",
    ]);
  });
});

describe("diffFileTreeModel", () => {
  it("keeps conflict-free paths as they are", () => {
    const paths = ["src/a.ts", "README.md"];
    expect(diffFileTreeModel(paths).paths).toBe(paths);
  });

  it("aliases a file that shares a directory's path away from names in other directories", () => {
    const model = diffFileTreeModel(["docs", "docs/a.md", "lib/DOCS\u200b"]);
    expect(model.paths[0]).toBe("docs\u200b\u200b");
    expect(model.selectionPath("docs\u200b\u200b")).toBe("docs");
  });
});
