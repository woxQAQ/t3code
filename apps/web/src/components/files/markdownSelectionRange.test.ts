import { describe, expect, it } from "vite-plus/test";

import { resolveMarkdownSelectionRange, stripMarkdownLineSyntax } from "./markdownSelectionRange";

describe("stripMarkdownLineSyntax", () => {
  it("strips heading, list, quote, and inline markdown formatting", () => {
    expect(stripMarkdownLineSyntax("## Architecture Overview")).toBe("architecture overview");
    expect(stripMarkdownLineSyntax("- [x] Keep `rangeLabel` in **sync**")).toBe(
      "keep rangelabel in sync",
    );
    expect(stripMarkdownLineSyntax("> See [design doc](./design.md) for details")).toBe(
      "see design doc for details",
    );
    expect(stripMarkdownLineSyntax("| Column A | Column B |")).toBe("column a column b");
    expect(stripMarkdownLineSyntax("| --- | --- |")).toBe("");
    expect(stripMarkdownLineSyntax("```ts")).toBe("");
  });
});

describe("resolveMarkdownSelectionRange", () => {
  const chunk0 = [
    "# Title",
    "",
    "First paragraph with **bold** words",
    "continuing onto the second line.",
    "",
    "- [ ] First task item",
    "- [x] Second task item",
  ].join("\n");

  const chunk1 = [
    "## Details",
    "",
    "| Name | Value |",
    "| --- | --- |",
    "| alpha | 1 |",
    "| beta | 2 |",
    "",
    "Final summary line.",
  ].join("\n");

  const chunks = [
    { text: chunk0, startLine: 1, endLine: 7 },
    { text: chunk1, startLine: 8, endLine: 15 },
  ];

  it("maps a wrapped single-paragraph rendered selection to exact source lines", () => {
    const resolved = resolveMarkdownSelectionRange({
      chunks,
      startChunkIndex: 0,
      endChunkIndex: 0,
      selectedText: "First paragraph with bold words continuing onto the second line.",
    });

    expect(resolved).toEqual({
      startLine: 3,
      endLine: 4,
      excerpt: "First paragraph with **bold** words\ncontinuing onto the second line.",
      exact: true,
    });
  });

  it("maps a multi-block selection spanning heading through task list", () => {
    const resolved = resolveMarkdownSelectionRange({
      chunks,
      startChunkIndex: 0,
      endChunkIndex: 0,
      selectedText: "Title\n\nFirst paragraph with bold words\nSecond task item",
    });

    expect(resolved).toEqual({
      startLine: 1,
      endLine: 7,
      excerpt: chunk0,
      exact: true,
    });
  });

  it("maps a cross-chunk selection spanning into a table", () => {
    const resolved = resolveMarkdownSelectionRange({
      chunks,
      startChunkIndex: 0,
      endChunkIndex: 1,
      selectedText: "Second task item\nDetails\nalpha 1",
    });

    expect(resolved).toEqual({
      startLine: 7,
      endLine: 12,
      excerpt: [
        "- [x] Second task item",
        "## Details",
        "",
        "| Name | Value |",
        "| --- | --- |",
        "| alpha | 1 |",
      ].join("\n"),
      exact: true,
    });
  });

  it("falls back to chunk bounds and selected text when no line matches", () => {
    const resolved = resolveMarkdownSelectionRange({
      chunks,
      startChunkIndex: 1,
      endChunkIndex: 1,
      selectedText: "rendered-only-svg-label",
    });

    expect(resolved).toEqual({
      startLine: 8,
      endLine: 15,
      excerpt: "rendered-only-svg-label",
      exact: false,
    });
  });

  it("uses lineRangeHint to disambiguate duplicate text and preserve code block syntax", () => {
    const repeatedChunk = [
      "## Setup",
      "",
      "Run `pnpm install` first.",
      "",
      "## Troubleshooting",
      "",
      "Run `pnpm install` first.",
      "",
      "```bash",
      "# comment line",
      "- flag line",
      "```",
    ].join("\n");

    const secondParagraph = resolveMarkdownSelectionRange({
      chunks: [{ text: repeatedChunk, startLine: 1, endLine: 12 }],
      startChunkIndex: 0,
      endChunkIndex: 0,
      selectedText: "pnpm install",
      lineRangeHint: { startLine: 7, endLine: 7 },
    });
    expect(secondParagraph).toEqual({
      startLine: 7,
      endLine: 7,
      excerpt: "Run `pnpm install` first.",
      exact: true,
    });

    const codeLine = resolveMarkdownSelectionRange({
      chunks: [{ text: repeatedChunk, startLine: 1, endLine: 12 }],
      startChunkIndex: 0,
      endChunkIndex: 0,
      selectedText: "# comment line",
      lineRangeHint: { startLine: 9, endLine: 12, isCodeBlock: true },
    });
    expect(codeLine).toEqual({
      startLine: 10,
      endLine: 10,
      excerpt: "# comment line",
      exact: true,
    });
  });
});
