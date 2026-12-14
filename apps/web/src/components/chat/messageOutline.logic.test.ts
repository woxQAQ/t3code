import { describe, expect, it } from "vite-plus/test";
import {
  buildMessageOutlineItems,
  buildMessageOutlineTree,
  resolveActiveOutlineHeadingIndex,
  resolveHeadingScrollOffset,
  shouldShowMessageOutline,
} from "./messageOutline.logic";

describe("messageOutline.logic", () => {
  it("gates outline visibility on heading count and height ratio", () => {
    expect(
      shouldShowMessageOutline({ headingCount: 2, messageHeight: 2000, viewportHeight: 800 }),
    ).toBe(false);
    expect(
      shouldShowMessageOutline({ headingCount: 4, messageHeight: 1200, viewportHeight: 800 }),
    ).toBe(false);
    expect(
      shouldShowMessageOutline({ headingCount: 3, messageHeight: 1201, viewportHeight: 800 }),
    ).toBe(true);
    expect(
      shouldShowMessageOutline({ headingCount: 5, messageHeight: 1500, viewportHeight: 0 }),
    ).toBe(false);
  });

  it("nests skipped heading levels without inserting missing intermediate depths", () => {
    const items = buildMessageOutlineItems([
      { level: 2, label: "Architecture" },
      { level: 4, label: "Database" },
      { level: 4, label: "Cache" },
      { level: 2, label: "Deployment" },
    ]);

    expect(items.map((item) => [item.label, item.depth])).toEqual([
      ["Architecture", 0],
      ["Database", 1],
      ["Cache", 1],
      ["Deployment", 0],
    ]);

    const tree = buildMessageOutlineTree(items);
    expect(tree).toHaveLength(2);
    expect(tree[0]?.item.label).toBe("Architecture");
    expect(tree[0]?.children.map((child) => child.item.label)).toEqual(["Database", "Cache"]);
    expect(tree[1]?.item.label).toBe("Deployment");
    expect(tree[1]?.children).toEqual([]);
  });

  it("disambiguates duplicate headings and handles out-of-order top levels", () => {
    const items = buildMessageOutlineItems([
      { level: 3, label: "Notes" },
      { level: 1, label: "Summary" },
      { level: 2, label: "Details" },
      { level: 2, label: "Details" },
    ]);

    expect(items.map((item) => ({ id: item.id, depth: item.depth }))).toEqual([
      { id: "3:Notes:0", depth: 0 },
      { id: "1:Summary:0", depth: 0 },
      { id: "2:Details:0", depth: 1 },
      { id: "2:Details:1", depth: 1 },
    ]);
  });

  it("resolves active heading index from cached heading offsets", () => {
    const headingTops = [0, 240, 620, 1180];

    expect(resolveActiveOutlineHeadingIndex({ headingTops, scrollPosition: -40 })).toBe(0);
    expect(resolveActiveOutlineHeadingIndex({ headingTops, scrollPosition: 0 })).toBe(0);
    expect(resolveActiveOutlineHeadingIndex({ headingTops, scrollPosition: 239 })).toBe(0);
    expect(resolveActiveOutlineHeadingIndex({ headingTops, scrollPosition: 240 })).toBe(1);
    expect(resolveActiveOutlineHeadingIndex({ headingTops, scrollPosition: 900 })).toBe(2);
    expect(resolveActiveOutlineHeadingIndex({ headingTops, scrollPosition: 1500 })).toBe(3);
    expect(
      resolveActiveOutlineHeadingIndex({
        headingTops,
        scrollPosition: 700,
        atBottom: true,
        lastHeadingVisible: true,
      }),
    ).toBe(3);
    expect(resolveActiveOutlineHeadingIndex({ headingTops: [], scrollPosition: 100 })).toBe(-1);
  });

  it("clamps heading scroll offsets within scrollable bounds", () => {
    expect(
      resolveHeadingScrollOffset({
        scrollTop: 400,
        scrollHeight: 2000,
        clientHeight: 800,
        scrollViewportTop: 50,
        headingTop: 10,
        topOffset: 28,
      }),
    ).toBe(332);

    expect(
      resolveHeadingScrollOffset({
        scrollTop: 20,
        scrollHeight: 2000,
        clientHeight: 800,
        scrollViewportTop: 50,
        headingTop: 10,
        topOffset: 28,
      }),
    ).toBe(0);

    expect(
      resolveHeadingScrollOffset({
        scrollTop: 1100,
        scrollHeight: 2000,
        clientHeight: 800,
        scrollViewportTop: 50,
        headingTop: 500,
        topOffset: 28,
      }),
    ).toBe(1200);
  });
});
