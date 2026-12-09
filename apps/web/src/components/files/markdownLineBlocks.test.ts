import { describe, expect, it } from "vite-plus/test";

import {
  extractMarkdownSourceBlocks,
  findMarkdownCommentAnchor,
  mapMarkdownDomBlocksToLines,
  type MarkdownDomBlock,
} from "./markdownLineBlocks";

function fakeElement(id: string): HTMLElement {
  return { id } as unknown as HTMLElement;
}

describe("extractMarkdownSourceBlocks", () => {
  it("extracts headings, paragraphs, lists, quotes, code fences, tables, and rules with 1-based line ranges", () => {
    const markdown = [
      "---",
      "title: Example",
      "---",
      "# Overview",
      "",
      "First paragraph line 1",
      "First paragraph line 2",
      "",
      "- Item one",
      "- Item two",
      "  - Nested 2a",
      "",
      "> [!NOTE]",
      "> Alert body line",
      "",
      "```ts",
      "const a = 1;",
      "const b = 2;",
      "```",
      "",
      "| Name | Value |",
      "| --- | --- |",
      "| alpha | 1 |",
      "| beta | 2 |",
      "",
      "---",
      "",
      "Closing line.",
    ].join("\n");

    const blocks = extractMarkdownSourceBlocks(markdown, 1, { skipFrontmatter: true });

    expect(blocks).toEqual([
      { kind: "heading", startLine: 4, endLine: 4, normalizedText: "overview" },
      {
        kind: "paragraph",
        startLine: 6,
        endLine: 7,
        normalizedText: "first paragraph line 1 first paragraph line 2",
      },
      { kind: "list-item", startLine: 9, endLine: 9, normalizedText: "item one" },
      { kind: "list-item", startLine: 10, endLine: 10, normalizedText: "item two" },
      { kind: "list-item", startLine: 11, endLine: 11, normalizedText: "nested 2a" },
      { kind: "paragraph", startLine: 14, endLine: 14, normalizedText: "alert body line" },
      { kind: "code", startLine: 16, endLine: 19, normalizedText: "const a = 1; const b = 2;" },
      { kind: "table-row", startLine: 21, endLine: 22, normalizedText: "name value" },
      { kind: "table-row", startLine: 23, endLine: 23, normalizedText: "alpha 1" },
      { kind: "table-row", startLine: 24, endLine: 24, normalizedText: "beta 2" },
      { kind: "hr", startLine: 26, endLine: 26, normalizedText: "" },
      { kind: "paragraph", startLine: 28, endLine: 28, normalizedText: "closing line." },
    ]);
  });
});

describe("mapMarkdownDomBlocksToLines & findMarkdownCommentAnchor", () => {
  it("aligns duplicate paragraphs monotonically and prefers deepest nested block", () => {
    const markdown = [
      "# Title",
      "",
      "Repeated text.",
      "",
      "- Parent",
      "  - Child one",
      "  - Child two",
      "",
      "Repeated text.",
    ].join("\n");
    const sourceBlocks = extractMarkdownSourceBlocks(markdown, 1);

    const h1 = fakeElement("h1");
    const p1 = fakeElement("p1");
    const liParent = fakeElement("li-parent");
    const liChild1 = fakeElement("li-child-1");
    const liChild2 = fakeElement("li-child-2");
    const p2 = fakeElement("p2");

    const domBlocks: MarkdownDomBlock[] = [
      { element: h1, kind: "heading", normalizedText: "title", depth: 0 },
      { element: p1, kind: "paragraph", normalizedText: "repeated text.", depth: 0 },
      {
        element: liParent,
        kind: "list-item",
        normalizedText: "parent",
        speechRange: { startLine: 5, endLine: 7 },
        depth: 1,
      },
      {
        element: liChild1,
        kind: "list-item",
        normalizedText: "child one",
        speechRange: { startLine: 6, endLine: 6 },
        depth: 3,
      },
      {
        element: liChild2,
        kind: "list-item",
        normalizedText: "child two",
        speechRange: { startLine: 7, endLine: 7 },
        depth: 3,
      },
      { element: p2, kind: "paragraph", normalizedText: "repeated text.", depth: 0 },
    ];

    const mapped = mapMarkdownDomBlocksToLines(domBlocks, sourceBlocks);

    expect(findMarkdownCommentAnchor(mapped, 1)?.element).toBe(h1);
    expect(findMarkdownCommentAnchor(mapped, 3)?.element).toBe(p1);
    // Blank line 4 falls back to the preceding block (p1) rather than jumping to the end.
    expect(findMarkdownCommentAnchor(mapped, 4)?.element).toBe(p1);
    expect(findMarkdownCommentAnchor(mapped, 5)?.element).toBe(liParent);
    expect(findMarkdownCommentAnchor(mapped, 5)?.ownEndLine).toBe(5);
    expect(findMarkdownCommentAnchor(mapped, 6)?.element).toBe(liChild1);
    expect(findMarkdownCommentAnchor(mapped, 7)?.element).toBe(liChild2);
    expect(findMarkdownCommentAnchor(mapped, 9)?.element).toBe(p2);
  });
});
