import type { CodeViewScrollTarget, FileDiffMetadata } from "@pierre/diffs";
import { describe, expect, it, vi } from "vite-plus/test";

import { createCodeViewFileReveal } from "./useCodeViewFileReveal";

function viewer(initialItems: ReadonlyArray<string>) {
  const items = new Set(initialItems);
  const scrolls: CodeViewScrollTarget[] = [];
  const collapsed = new Set<string>();
  return {
    items,
    collapsed,
    scrolls,
    getInstance: () => ({}),
    getItem: (id: string) => (items.has(id) ? { collapsed: collapsed.has(id) } : undefined),
    scrollTo: (target: CodeViewScrollTarget) => scrolls.push(target),
  };
}

describe("createCodeViewFileReveal", () => {
  it("scrolls at once to a file the viewer holds", () => {
    const reveal = createCodeViewFileReveal();
    const view = viewer(["a"]);
    reveal.attach(view);

    reveal.request("a");

    expect(view.scrolls).toEqual([{ type: "item", id: "a", align: "start" }]);
    const range = { start: 12, side: "deletions", end: 15, endSide: "additions" } as const;
    view.collapsed.add("a");
    reveal.request("a", range);
    expect(view.scrolls).toHaveLength(1);
    view.collapsed.delete("a");
    reveal.flush();
    expect(view.scrolls.at(-1)).toEqual({ type: "range", id: "a", range, align: "center" });
  });

  it("applies a reveal asked before the viewer mounted once it holds the file", () => {
    const reveal = createCodeViewFileReveal();
    const view = viewer([]);

    reveal.request("a");
    reveal.attach(view);
    expect(view.scrolls).toEqual([]);

    view.items.add("a");
    reveal.flush();
    expect(view.scrolls).toEqual([{ type: "item", id: "a", align: "start" }]);
  });

  it("falls back to scrolling the file header instead of expanding a partial diff without loadDiffFiles", () => {
    const reveal = createCodeViewFileReveal();
    const scrolls: CodeViewScrollTarget[] = [];
    const expandHunk = vi.fn(() => {
      throw new Error("FileDiff: loadDiffFiles is required to load full files for a partial diff");
    });
    const partialDiff = {
      isPartial: true,
      hunks: [
        {
          additionStart: 10,
          additionCount: 5,
          deletionStart: 10,
          deletionCount: 5,
        },
      ],
    } as unknown as FileDiffMetadata;
    reveal.attach({
      getInstance: () => ({
        getRenderedItems: () => [
          {
            id: "a",
            instance: {
              options: {},
              getDiffForSearch: () => partialDiff,
              expandHunk,
              getLinePosition: () => undefined,
            },
          },
        ],
      }),
      getItem: (id) => (id === "a" ? { collapsed: false } : undefined),
      scrollTo: (target) => scrolls.push(target),
    });

    reveal.request("a", { start: 50, end: 50, side: "additions", endSide: "additions" });

    expect(expandHunk).not.toHaveBeenCalled();
    expect(scrolls).toEqual([{ type: "item", id: "a", align: "start" }]);
  });
});
