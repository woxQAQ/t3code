import type { Element, Root, RootContent } from "hast";
import { describe, expect, it } from "vite-plus/test";

import { wordsHast } from "~/markdown/wordsHast";
import { computeMarkdownDiff } from "./markdownDiff";

const parseMarkdown = (source: string): Root =>
  wordsHast(source, {
    math: true,
    breaks: false,
    escapeHtml: false,
    insights: false,
    extensions: {},
  });

function collectTagText(node: RootContent, tagName: string, out: string[] = []): string[] {
  if (node.type !== "element") return out;
  if (node.tagName === tagName) {
    out.push(extractText(node));
    return out;
  }
  for (const child of node.children) collectTagText(child, tagName, out);
  return out;
}

function extractText(node: RootContent): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return "";
  return node.children.map(extractText).join("");
}

describe("computeMarkdownDiff", () => {
  it("produces word-level inline ins/del diffs for modified English and Chinese prose", () => {
    const oldContents = [
      "# Overview",
      "",
      "The fast fox jumps over the lazy dog.",
      "",
      "今天我们在桌面端新增了源码预览功能。",
    ].join("\n");
    const newContents = [
      "# Overview",
      "",
      "The quick brown fox jumps over the lazy dog.",
      "",
      "今天我们在桌面端新增了 Markdown 渲染预览功能。",
    ].join("\n");

    const doc = computeMarkdownDiff({
      oldContents,
      newContents,
      changeType: "change",
      parseMarkdown,
    });

    expect(doc.totalChanges).toBe(2);
    const modifiedBlocks = doc.sections
      .filter((s) => s.kind === "block" && s.block.kind === "modified-inline")
      .map((s) => (s.kind === "block" && s.block.kind === "modified-inline" ? s.block.node : null))
      .filter((n): n is Element => n !== null);
    expect(modifiedBlocks).toHaveLength(2);

    expect(collectTagText(modifiedBlocks[0]!, "del")).toEqual(["fast"]);
    expect(collectTagText(modifiedBlocks[0]!, "ins")).toEqual(["quick brown"]);

    expect(collectTagText(modifiedBlocks[1]!, "del")).toEqual(["源码"]);
    expect(collectTagText(modifiedBlocks[1]!, "ins")).toEqual([" Markdown 渲染"]);
  });

  it("falls back to deleted + added blocks when a paragraph is completely rewritten", () => {
    const doc = computeMarkdownDiff({
      oldContents: "Alpha beta gamma delta.",
      newContents: "Completely unrelated replacement sentence here.",
      changeType: "change",
      parseMarkdown,
    });

    const kinds = doc.sections.map((s) => (s.kind === "block" ? s.block.kind : s.kind));
    expect(kinds).toEqual(["deleted", "added"]);
  });

  it("pairs modified tables and code fences as Before/After modified-block entries", () => {
    const oldContents = [
      "| Col | Val |",
      "| --- | --- |",
      "| a   | 1   |",
      "",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");
    const newContents = [
      "| Col | Val |",
      "| --- | --- |",
      "| a   | 2   |",
      "",
      "```ts",
      "const x = 2;",
      "```",
    ].join("\n");

    const doc = computeMarkdownDiff({
      oldContents,
      newContents,
      changeType: "change",
      parseMarkdown,
    });

    const kinds = doc.sections.map((s) => (s.kind === "block" ? s.block.kind : s.kind));
    expect(kinds).toEqual(["modified-block", "modified-block"]);
  });

  it("diffs list items individually inside a modified list", () => {
    const oldContents = ["- First item", "- Second item", "- Third item"].join("\n");
    const newContents = [
      "- First item",
      "- Second updated item",
      "- Third item",
      "- Fourth item",
    ].join("\n");

    const doc = computeMarkdownDiff({
      oldContents,
      newContents,
      changeType: "change",
      parseMarkdown,
    });

    expect(doc.sections).toHaveLength(1);
    const first = doc.sections[0]!;
    expect(first.kind).toBe("block");
    if (first.kind !== "block" || first.block.kind !== "modified-inline") {
      throw new Error("Expected modified-inline list");
    }
    const items = first.block.node.children.filter(
      (c): c is Element => c.type === "element" && c.tagName === "li",
    );
    expect(items).toHaveLength(4);
    expect(items[0]!.properties.dataMdDiffItem).toBeUndefined();
    expect(items[1]!.properties.dataMdDiffItem).toBe("modified");
    expect(collectTagText(items[1]!, "ins")).toEqual(["updated "]);
    expect(items[2]!.properties.dataMdDiffItem).toBeUndefined();
    expect(items[3]!.properties.dataMdDiffItem).toBe("add");
  });

  it("folds long contiguous unchanged runs while keeping surrounding context blocks", () => {
    const paragraphs = Array.from({ length: 10 }, (_, idx) => `Paragraph number ${idx + 1}.`);
    const oldContents = paragraphs.join("\n\n");
    const nextParagraphs = [...paragraphs];
    nextParagraphs[0] = "Paragraph number 1 edited.";
    nextParagraphs[9] = "Paragraph number 10 edited.";
    const newContents = nextParagraphs.join("\n\n");

    const doc = computeMarkdownDiff({
      oldContents,
      newContents,
      changeType: "change",
      parseMarkdown,
    });

    expect(doc.collapsedSectionCount).toBe(1);
    const summary = doc.sections.map((s) =>
      s.kind === "collapsed" ? `collapsed:${s.blocks.length}` : s.block.kind,
    );
    // Block 0 modified, block 1 context, blocks 2..7 collapsed (6 blocks), block 8 context, block 9 modified.
    expect(summary).toEqual([
      "modified-inline",
      "unchanged",
      "collapsed:6",
      "unchanged",
      "modified-inline",
    ]);
  });

  it("extracts and diffs leading YAML frontmatter separately from the body", () => {
    const oldContents = ["---", "title: Draft", "status: wip", "---", "", "Body text."].join("\n");
    const newContents = ["---", "title: Final", "status: wip", "---", "", "Body text."].join("\n");

    const doc = computeMarkdownDiff({
      oldContents,
      newContents,
      changeType: "change",
      parseMarkdown,
    });

    expect(doc.frontmatter?.kind).toBe("modified");
    expect(
      doc.frontmatter?.lines.some((l) => l.kind === "deleted" && l.text === "title: Draft"),
    ).toBe(true);
    expect(
      doc.frontmatter?.lines.some((l) => l.kind === "added" && l.text === "title: Final"),
    ).toBe(true);
  });

  it("renders new and deleted files without folding", () => {
    const added = computeMarkdownDiff({
      oldContents: "",
      newContents: "# Hello\n\nParagraph 1.\n\nParagraph 2.\n\nParagraph 3.",
      changeType: "new",
      parseMarkdown,
    });
    expect(added.collapsedSectionCount).toBe(0);
    expect(added.sections.every((s) => s.kind === "block" && s.block.kind === "added")).toBe(true);

    const deleted = computeMarkdownDiff({
      oldContents: "# Bye\n\nGone.",
      newContents: "",
      changeType: "deleted",
      parseMarkdown,
    });
    expect(deleted.collapsedSectionCount).toBe(0);
    expect(deleted.sections.every((s) => s.kind === "block" && s.block.kind === "deleted")).toBe(
      true,
    );
  });
});
