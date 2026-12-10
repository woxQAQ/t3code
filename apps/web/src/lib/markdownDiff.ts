import { diffArrays, diffLines } from "diff";
import type { Element, ElementContent, Properties, Root, RootContent, Text } from "hast";
import { splitMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";

export type MarkdownDiffChangeType =
  | "new"
  | "deleted"
  | "change"
  | "rename-pure"
  | "rename-changed";

export interface FrontmatterDiffLine {
  readonly kind: "unchanged" | "added" | "deleted";
  readonly text: string;
}

export interface FrontmatterDiff {
  readonly kind: "added" | "deleted" | "modified";
  readonly lines: ReadonlyArray<FrontmatterDiffLine>;
}

export type MarkdownDiffBlock =
  | {
      readonly id: string;
      readonly kind: "unchanged";
      readonly node: Element;
    }
  | {
      readonly id: string;
      readonly kind: "added";
      readonly node: Element;
    }
  | {
      readonly id: string;
      readonly kind: "deleted";
      readonly node: Element;
    }
  | {
      readonly id: string;
      readonly kind: "modified-inline";
      readonly node: Element;
    }
  | {
      readonly id: string;
      readonly kind: "modified-block";
      readonly oldNode: Element;
      readonly newNode: Element;
    };

export type MarkdownDiffSection =
  | {
      readonly kind: "block";
      readonly block: MarkdownDiffBlock;
    }
  | {
      readonly kind: "collapsed";
      readonly id: string;
      readonly blocks: ReadonlyArray<Extract<MarkdownDiffBlock, { readonly kind: "unchanged" }>>;
    };

export interface MarkdownDiffDocument {
  readonly frontmatter: FrontmatterDiff | null;
  readonly sections: ReadonlyArray<MarkdownDiffSection>;
  readonly totalChanges: number;
  readonly collapsedSectionCount: number;
}

export interface ComputeMarkdownDiffOptions {
  readonly oldContents: string;
  readonly newContents: string;
  readonly changeType: MarkdownDiffChangeType;
  readonly parseMarkdown: (source: string) => Root;
  readonly contextBlocks?: number;
  readonly minCollapsedBlocks?: number;
}

const DEFAULT_CONTEXT_BLOCKS = 1;
const DEFAULT_MIN_COLLAPSED_BLOCKS = 2;
const MIN_INLINE_SIMILARITY = 0.25;
const MAX_INLINE_TOKENS = 1500;
const PROSE_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6"]);
const LIST_TAGS = new Set(["ul", "ol"]);
const INLINE_WRAPPER_TAGS = new Set([
  "a",
  "strong",
  "b",
  "em",
  "i",
  "del",
  "s",
  "ins",
  "code",
  "kbd",
  "mark",
  "sup",
  "sub",
  "span",
  "small",
  "abbr",
]);
const ATOMIC_INLINE_TAGS = new Set(["img", "svg", "br", "input"]);

const WORD_SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "word" })
    : null;
const FALLBACK_TOKEN_RE =
  /(\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+)/gu;

function segmentWords(value: string): string[] {
  if (value.length === 0) return [];
  if (WORD_SEGMENTER !== null) {
    const parts: string[] = [];
    for (const seg of WORD_SEGMENTER.segment(value)) {
      if (seg.segment.length > 0) parts.push(seg.segment);
    }
    return parts;
  }
  return value.match(FALLBACK_TOKEN_RE) ?? [value];
}

function serializeProperties(props: Properties | undefined): string {
  if (!props) return "";
  const keys = Object.keys(props)
    .filter((key) => !key.startsWith("dataSpeech") && key !== "id")
    .toSorted();
  if (keys.length === 0) return "";
  return keys
    .map((key) => {
      const value = props[key];
      if (value === undefined || value === null || value === false) return "";
      return `${key}=${Array.isArray(value) ? value.join(",") : String(value)}`;
    })
    .filter(Boolean)
    .join(";");
}

function nodeFingerprint(node: RootContent): string {
  if (node.type === "text") return `T:${node.value}`;
  if (node.type !== "element") return node.type;
  const props = serializeProperties(node.properties);
  const children = node.children.map(nodeFingerprint).join("|");
  return `E:${node.tagName}[${props}](${children})`;
}

function extractPlainText(node: RootContent): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return "";
  let text = "";
  for (const child of node.children) {
    text += extractPlainText(child);
  }
  return text;
}

function extractTopLevelBlocks(root: Root): Element[] {
  const blocks: Element[] = [];
  for (const child of root.children) {
    if (child.type === "element") {
      blocks.push(child);
    } else if (child.type === "text" && child.value.trim().length > 0) {
      blocks.push({
        type: "element",
        tagName: "p",
        properties: {},
        children: [child],
      });
    }
  }
  return blocks;
}

function containsComplexChild(element: Element): boolean {
  for (const child of element.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "img" || child.tagName === "table" || child.tagName === "pre") {
      return true;
    }
    if (child.tagName === "span" && hasClass(child, "katex-display")) {
      return true;
    }
    if (containsComplexChild(child)) return true;
  }
  return false;
}

function hasClass(element: Element, name: string): boolean {
  const className: unknown = element.properties?.className;
  if (Array.isArray(className)) return className.includes(name);
  if (typeof className === "string") return className.split(/\s+/).includes(name);
  return false;
}

function isSimpleProseBlock(element: Element): boolean {
  if (PROSE_TAGS.has(element.tagName)) {
    return !containsComplexChild(element);
  }
  return false;
}

function isSimpleBlockquote(element: Element): boolean {
  if (element.tagName !== "blockquote") return false;
  const childElements = element.children.filter((c): c is Element => c.type === "element");
  return childElements.length > 0 && childElements.every(isSimpleProseBlock);
}

interface InlineWrapper {
  readonly tagName: string;
  readonly properties: Properties;
  readonly sig: string;
}

type InlineToken =
  | {
      readonly kind: "text";
      readonly text: string;
      readonly wrappers: ReadonlyArray<InlineWrapper>;
      readonly key: string;
    }
  | {
      readonly kind: "atomic";
      readonly node: Element;
      readonly wrappers: ReadonlyArray<InlineWrapper>;
      readonly key: string;
    };

function flattenInlineChildren(
  children: ReadonlyArray<ElementContent>,
  wrappers: ReadonlyArray<InlineWrapper> = [],
  out: InlineToken[] = [],
): InlineToken[] | null {
  for (const child of children) {
    if (out.length > MAX_INLINE_TOKENS) return null;
    if (child.type === "text") {
      if (child.value.length === 0) continue;
      const wrapperSig = wrappers.map((w) => w.sig).join(">");
      for (const word of segmentWords(child.value)) {
        out.push({
          kind: "text",
          text: word,
          wrappers,
          key: `t:${wrapperSig}:${word}`,
        });
      }
      continue;
    }
    if (child.type !== "element") continue;
    if (ATOMIC_INLINE_TAGS.has(child.tagName) || hasClass(child, "katex")) {
      const wrapperSig = wrappers.map((w) => w.sig).join(">");
      out.push({
        kind: "atomic",
        node: child,
        wrappers,
        key: `a:${wrapperSig}:${nodeFingerprint(child)}`,
      });
      continue;
    }
    if (INLINE_WRAPPER_TAGS.has(child.tagName)) {
      const nextWrapper: InlineWrapper = {
        tagName: child.tagName,
        properties: { ...child.properties },
        sig: `${child.tagName}[${serializeProperties(child.properties)}]`,
      };
      if (flattenInlineChildren(child.children, [...wrappers, nextWrapper], out) === null) {
        return null;
      }
      continue;
    }
    // Unexpected block child inside inline container — bail out to block comparison.
    return null;
  }
  return out;
}

function wrapWithInlineWrappers(
  content: ElementContent,
  wrappers: ReadonlyArray<InlineWrapper>,
): ElementContent {
  let current: ElementContent = content;
  for (let i = wrappers.length - 1; i >= 0; i -= 1) {
    const wrapper = wrappers[i]!;
    current = {
      type: "element",
      tagName: wrapper.tagName,
      properties: { ...wrapper.properties },
      children: [current],
    };
  }
  return current;
}

function sameWrappers(
  left: ReadonlyArray<InlineWrapper>,
  right: ReadonlyArray<InlineWrapper>,
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i]!.sig !== right[i]!.sig) return false;
  }
  return true;
}

function tokensToHastChildren(tokens: ReadonlyArray<InlineToken>): ElementContent[] {
  const result: ElementContent[] = [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (token.kind === "atomic") {
      result.push(wrapWithInlineWrappers(token.node, token.wrappers));
      index += 1;
      continue;
    }
    let text = token.text;
    let next = index + 1;
    while (next < tokens.length) {
      const candidate = tokens[next]!;
      if (candidate.kind !== "text" || !sameWrappers(candidate.wrappers, token.wrappers)) break;
      text += candidate.text;
      next += 1;
    }
    const textNode: Text = { type: "text", value: text };
    result.push(wrapWithInlineWrappers(textNode, token.wrappers));
    index = next;
  }
  return result;
}

function tokenCharWeight(token: InlineToken): number {
  if (token.kind === "atomic") return 4;
  return token.text.trim().length;
}

function isPureWhitespaceTokens(tokens: ReadonlyArray<InlineToken>): boolean {
  return (
    tokens.length > 0 &&
    tokens.every((token) => token.kind === "text" && token.text.trim().length === 0)
  );
}

interface DiffChunk {
  added?: boolean | undefined;
  removed?: boolean | undefined;
  value: InlineToken[];
}

/** Shifts whitespace bridges to edit boundaries so multi-word edits render as one contiguous span. */
function coalesceInlineWhitespaceBridges(rawChunks: ReadonlyArray<DiffChunk>): DiffChunk[] {
  const chunks = rawChunks.map((chunk) => ({ ...chunk, value: [...chunk.value] }));
  const result: DiffChunk[] = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const first = chunks[i]!;
    const middle = chunks[i + 1];
    const third = chunks[i + 2];
    const samePolarity =
      (first.added === true && third?.added === true) ||
      (first.removed === true && third?.removed === true);
    if (
      samePolarity &&
      middle !== undefined &&
      !middle.added &&
      !middle.removed &&
      isPureWhitespaceTokens(middle.value) &&
      third.value.length > 0
    ) {
      const trailing = third.value.at(-1)!;
      if (
        trailing.kind === "text" &&
        middle.value.length === 1 &&
        trailing.key === middle.value[0]!.key
      ) {
        const merged: DiffChunk = {
          ...(first.added ? { added: true } : { removed: true }),
          value: [...first.value, ...middle.value, ...third.value.slice(0, -1)],
        };
        chunks[i + 2] = { value: [trailing] };
        result.push(merged);
        i += 1;
        continue;
      }
    }
    result.push(first);
  }
  return result;
}

function diffInlineElement(oldEl: Element, newEl: Element): Element | null {
  const oldTokens = flattenInlineChildren(oldEl.children);
  const newTokens = flattenInlineChildren(newEl.children);
  if (oldTokens === null || newTokens === null) return null;
  if (oldTokens.length === 0 && newTokens.length === 0) return newEl;

  const chunks = coalesceInlineWhitespaceBridges(
    diffArrays(oldTokens, newTokens, {
      comparator: (left, right) => left.key === right.key,
    }),
  );

  let unchangedChars = 0;
  let oldTotalChars = 0;
  let newTotalChars = 0;
  for (const token of oldTokens) oldTotalChars += tokenCharWeight(token);
  for (const token of newTokens) newTotalChars += tokenCharWeight(token);
  for (const chunk of chunks) {
    if (!chunk.added && !chunk.removed) {
      for (const token of chunk.value) unchangedChars += tokenCharWeight(token);
    }
  }
  const denom = Math.max(oldTotalChars, newTotalChars);
  if (denom > 0 && unchangedChars / denom < MIN_INLINE_SIMILARITY) {
    return null;
  }

  const mergedChildren: ElementContent[] = [];
  for (const chunk of chunks) {
    const rendered = tokensToHastChildren(chunk.value);
    if (chunk.added) {
      mergedChildren.push({
        type: "element",
        tagName: "ins",
        properties: { dataMdDiff: "add" },
        children: rendered,
      });
    } else if (chunk.removed) {
      mergedChildren.push({
        type: "element",
        tagName: "del",
        properties: { dataMdDiff: "del" },
        children: rendered,
      });
    } else {
      mergedChildren.push(...rendered);
    }
  }

  return {
    ...newEl,
    properties: { ...newEl.properties },
    children: mergedChildren,
  };
}

function blockCategory(element: Element): string {
  if (element.tagName === "blockquote") {
    const alert = element.properties?.dataAlert;
    return alert ? `blockquote:${String(alert)}` : "blockquote";
  }
  return element.tagName;
}

function wordSetSimilarity(left: Element, right: Element): number {
  const leftWords = segmentWords(extractPlainText(left))
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
  const rightWords = segmentWords(extractPlainText(right))
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
  if (leftWords.length === 0 || rightWords.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const word of leftWords) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  let shared = 0;
  for (const word of rightWords) {
    const remaining = counts.get(word) ?? 0;
    if (remaining > 0) {
      shared += 1;
      counts.set(word, remaining - 1);
    }
  }
  return (2 * shared) / (leftWords.length + rightWords.length);
}

function diffBlockquoteElement(oldEl: Element, newEl: Element): Element | null {
  if (!isSimpleBlockquote(oldEl) || !isSimpleBlockquote(newEl)) return null;
  if (oldEl.properties?.dataAlert !== newEl.properties?.dataAlert) return null;
  const oldChildren = oldEl.children.filter((c): c is Element => c.type === "element");
  const newChildren = newEl.children.filter((c): c is Element => c.type === "element");
  if (oldChildren.length !== newChildren.length) return null;
  const merged: Element[] = [];
  for (let i = 0; i < oldChildren.length; i += 1) {
    const oldChild = oldChildren[i]!;
    const newChild = newChildren[i]!;
    if (oldChild.tagName !== newChild.tagName) return null;
    if (nodeFingerprint(oldChild) === nodeFingerprint(newChild)) {
      merged.push(newChild);
      continue;
    }
    const inline = diffInlineElement(oldChild, newChild);
    if (inline === null) return null;
    merged.push(inline);
  }
  return {
    ...newEl,
    properties: { ...newEl.properties },
    children: merged,
  };
}

function isSimpleListItem(item: Element): boolean {
  if (item.tagName !== "li") return false;
  const childElements = item.children.filter((c): c is Element => c.type === "element");
  if (childElements.length === 0) return true;
  if (childElements.length === 1 && childElements[0]!.tagName === "p") {
    return isSimpleProseBlock(childElements[0]!);
  }
  return childElements.every(
    (child) =>
      (INLINE_WRAPPER_TAGS.has(child.tagName) || ATOMIC_INLINE_TAGS.has(child.tagName)) &&
      !containsComplexChild(child),
  );
}

function diffListItemElement(oldItem: Element, newItem: Element): Element | null {
  if (!isSimpleListItem(oldItem) || !isSimpleListItem(newItem)) return null;
  const oldElements = oldItem.children.filter((c): c is Element => c.type === "element");
  const newElements = newItem.children.filter((c): c is Element => c.type === "element");
  if (
    oldElements.length === 1 &&
    newElements.length === 1 &&
    oldElements[0]!.tagName === "p" &&
    newElements[0]!.tagName === "p"
  ) {
    const mergedP = diffInlineElement(oldElements[0]!, newElements[0]!);
    if (mergedP === null) return null;
    return {
      ...newItem,
      properties: { ...newItem.properties, dataMdDiffItem: "modified" },
      children: [mergedP],
    };
  }
  const merged = diffInlineElement(oldItem, newItem);
  if (merged === null) return null;
  return {
    ...merged,
    properties: { ...merged.properties, dataMdDiffItem: "modified" },
  };
}

function diffListElement(oldList: Element, newList: Element): Element | null {
  if (!LIST_TAGS.has(oldList.tagName) || oldList.tagName !== newList.tagName) return null;
  const oldItems = oldList.children.filter(
    (child): child is Element => child.type === "element" && child.tagName === "li",
  );
  const newItems = newList.children.filter(
    (child): child is Element => child.type === "element" && child.tagName === "li",
  );
  if (oldItems.length === 0 || newItems.length === 0) return null;

  const chunks = diffArrays(oldItems, newItems, {
    comparator: (left, right) => nodeFingerprint(left) === nodeFingerprint(right),
  });

  const mergedItems: Element[] = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i]!;
    const next = chunks[i + 1];
    if (chunk.removed && next?.added) {
      const pairs = pairModifiedRun(chunk.value, next.value);
      for (const item of pairs) {
        if (item.kind === "deleted") {
          mergedItems.push({
            ...item.node,
            properties: { ...item.node.properties, dataMdDiffItem: "del" },
          });
        } else if (item.kind === "added") {
          mergedItems.push({
            ...item.node,
            properties: { ...item.node.properties, dataMdDiffItem: "add" },
          });
        } else {
          const mergedLi = diffListItemElement(item.oldNode, item.newNode);
          if (mergedLi !== null) {
            mergedItems.push(mergedLi);
          } else {
            mergedItems.push(
              {
                ...item.oldNode,
                properties: { ...item.oldNode.properties, dataMdDiffItem: "del" },
              },
              {
                ...item.newNode,
                properties: { ...item.newNode.properties, dataMdDiffItem: "add" },
              },
            );
          }
        }
      }
      i += 1;
      continue;
    }
    if (chunk.added) {
      for (const item of chunk.value) {
        mergedItems.push({
          ...item,
          properties: { ...item.properties, dataMdDiffItem: "add" },
        });
      }
    } else if (chunk.removed) {
      for (const item of chunk.value) {
        mergedItems.push({
          ...item,
          properties: { ...item.properties, dataMdDiffItem: "del" },
        });
      }
    } else {
      mergedItems.push(...chunk.value);
    }
  }

  return {
    ...newList,
    properties: { ...newList.properties },
    children: mergedItems,
  };
}

type PairedRunItem =
  | { readonly kind: "deleted"; readonly node: Element }
  | { readonly kind: "added"; readonly node: Element }
  | { readonly kind: "paired"; readonly oldNode: Element; readonly newNode: Element };

/** Pairs removed and added blocks in order while preserving original sequence for unpaired items. */
function pairModifiedRun(
  oldRun: ReadonlyArray<Element>,
  newRun: ReadonlyArray<Element>,
): PairedRunItem[] {
  const result: PairedRunItem[] = [];
  let oldIdx = 0;
  let newIdx = 0;

  while (oldIdx < oldRun.length && newIdx < newRun.length) {
    const oldEl = oldRun[oldIdx]!;
    const newEl = newRun[newIdx]!;

    if (blockCategory(oldEl) === blockCategory(newEl)) {
      result.push({ kind: "paired", oldNode: oldEl, newNode: newEl });
      oldIdx += 1;
      newIdx += 1;
      continue;
    }

    // Look ahead briefly to align shifted blocks of the same type.
    const nextMatchingNew = newRun.findIndex(
      (candidate, index) =>
        index > newIdx &&
        index <= newIdx + 3 &&
        blockCategory(candidate) === blockCategory(oldEl) &&
        wordSetSimilarity(oldEl, candidate) >= MIN_INLINE_SIMILARITY,
    );
    const nextMatchingOld = oldRun.findIndex(
      (candidate, index) =>
        index > oldIdx &&
        index <= oldIdx + 3 &&
        blockCategory(candidate) === blockCategory(newEl) &&
        wordSetSimilarity(candidate, newEl) >= MIN_INLINE_SIMILARITY,
    );

    if (
      nextMatchingNew !== -1 &&
      (nextMatchingOld === -1 || nextMatchingNew - newIdx <= nextMatchingOld - oldIdx)
    ) {
      while (newIdx < nextMatchingNew) {
        result.push({ kind: "added", node: newRun[newIdx]! });
        newIdx += 1;
      }
      continue;
    }
    if (nextMatchingOld !== -1) {
      while (oldIdx < nextMatchingOld) {
        result.push({ kind: "deleted", node: oldRun[oldIdx]! });
        oldIdx += 1;
      }
      continue;
    }

    result.push({ kind: "paired", oldNode: oldEl, newNode: newEl });
    oldIdx += 1;
    newIdx += 1;
  }

  while (oldIdx < oldRun.length) {
    result.push({ kind: "deleted", node: oldRun[oldIdx]! });
    oldIdx += 1;
  }
  while (newIdx < newRun.length) {
    result.push({ kind: "added", node: newRun[newIdx]! });
    newIdx += 1;
  }
  return result;
}

function computeFrontmatterDiff(
  oldFrontmatter: string | null,
  newFrontmatter: string | null,
): FrontmatterDiff | null {
  if (oldFrontmatter === newFrontmatter) return null;
  if (oldFrontmatter === null && newFrontmatter !== null) {
    return {
      kind: "added",
      lines: newFrontmatter
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((text) => ({ kind: "added", text })),
    };
  }
  if (oldFrontmatter !== null && newFrontmatter === null) {
    return {
      kind: "deleted",
      lines: oldFrontmatter
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((text) => ({ kind: "deleted", text })),
    };
  }
  const changes = diffLines(
    (oldFrontmatter ?? "").replace(/\r\n/g, "\n"),
    (newFrontmatter ?? "").replace(/\r\n/g, "\n"),
  );
  const lines: FrontmatterDiffLine[] = [];
  for (const part of changes) {
    const rawLines = part.value.replace(/\n$/, "").split("\n");
    const kind = part.added ? "added" : part.removed ? "deleted" : "unchanged";
    for (const text of rawLines) {
      lines.push({ kind, text });
    }
  }
  return { kind: "modified", lines };
}

function foldUnchangedBlocks(
  blocks: ReadonlyArray<MarkdownDiffBlock>,
  contextBlocks: number,
  minCollapsedBlocks: number,
): {
  readonly sections: ReadonlyArray<MarkdownDiffSection>;
  readonly collapsedSectionCount: number;
} {
  const hasChange = blocks.some((block) => block.kind !== "unchanged");
  if (!hasChange) {
    return {
      sections: blocks.map((block) => ({ kind: "block", block })),
      collapsedSectionCount: 0,
    };
  }

  const keepVisible = new Array<boolean>(blocks.length).fill(false);
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i]!.kind === "unchanged") continue;
    const start = Math.max(0, i - contextBlocks);
    const end = Math.min(blocks.length - 1, i + contextBlocks);
    for (let j = start; j <= end; j += 1) {
      keepVisible[j] = true;
    }
  }

  const sections: MarkdownDiffSection[] = [];
  let collapsedSectionCount = 0;
  let index = 0;
  while (index < blocks.length) {
    if (keepVisible[index]) {
      sections.push({ kind: "block", block: blocks[index]! });
      index += 1;
      continue;
    }
    const runStart = index;
    const run: Array<Extract<MarkdownDiffBlock, { readonly kind: "unchanged" }>> = [];
    while (index < blocks.length && !keepVisible[index]) {
      const candidate = blocks[index]!;
      if (candidate.kind === "unchanged") run.push(candidate);
      index += 1;
    }
    if (run.length >= minCollapsedBlocks) {
      collapsedSectionCount += 1;
      sections.push({
        kind: "collapsed",
        id: `collapsed:${runStart}:${run.length}`,
        blocks: run,
      });
    } else {
      for (const block of run) {
        sections.push({ kind: "block", block });
      }
    }
  }

  return { sections, collapsedSectionCount };
}

/**
 * Computes a structured Markdown diff from full old/new file contents using sanitized HAST trees.
 * Complex blocks (tables, fenced code, Mermaid, display math) pair as Before/After while prose
 * blocks and lists get word-level inline `<ins>`/`<del>` diffs.
 */
export function computeMarkdownDiff(options: ComputeMarkdownDiffOptions): MarkdownDiffDocument {
  const {
    oldContents,
    newContents,
    changeType,
    parseMarkdown,
    contextBlocks = DEFAULT_CONTEXT_BLOCKS,
    minCollapsedBlocks = DEFAULT_MIN_COLLAPSED_BLOCKS,
  } = options;

  const oldSplit = splitMarkdownFrontmatter(oldContents);
  const newSplit = splitMarkdownFrontmatter(newContents);

  if (changeType === "new") {
    const newBlocks = extractTopLevelBlocks(parseMarkdown(newSplit.body));
    const blocks: MarkdownDiffBlock[] = newBlocks.map((node, index) => ({
      id: `add:${index}`,
      kind: "added",
      node,
    }));
    return {
      frontmatter: computeFrontmatterDiff(null, newSplit.frontmatter),
      sections: blocks.map((block) => ({ kind: "block", block })),
      totalChanges: blocks.length + (newSplit.frontmatter !== null ? 1 : 0),
      collapsedSectionCount: 0,
    };
  }

  if (changeType === "deleted") {
    const oldBlocks = extractTopLevelBlocks(parseMarkdown(oldSplit.body));
    const blocks: MarkdownDiffBlock[] = oldBlocks.map((node, index) => ({
      id: `del:${index}`,
      kind: "deleted",
      node,
    }));
    return {
      frontmatter: computeFrontmatterDiff(oldSplit.frontmatter, null),
      sections: blocks.map((block) => ({ kind: "block", block })),
      totalChanges: blocks.length + (oldSplit.frontmatter !== null ? 1 : 0),
      collapsedSectionCount: 0,
    };
  }

  if (changeType === "rename-pure") {
    const newBlocks = extractTopLevelBlocks(parseMarkdown(newSplit.body));
    const blocks: MarkdownDiffBlock[] = newBlocks.map((node, index) => ({
      id: `same:${index}`,
      kind: "unchanged",
      node,
    }));
    return {
      frontmatter: null,
      sections: blocks.map((block) => ({ kind: "block", block })),
      totalChanges: 0,
      collapsedSectionCount: 0,
    };
  }

  const frontmatter = computeFrontmatterDiff(oldSplit.frontmatter, newSplit.frontmatter);
  const oldBlocks = extractTopLevelBlocks(parseMarkdown(oldSplit.body));
  const newBlocks = extractTopLevelBlocks(parseMarkdown(newSplit.body));

  const chunks = diffArrays(oldBlocks, newBlocks, {
    comparator: (left, right) => nodeFingerprint(left) === nodeFingerprint(right),
  });

  const blocks: MarkdownDiffBlock[] = [];
  let seq = 0;
  let totalChanges = frontmatter !== null ? 1 : 0;

  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i]!;
    const next = chunks[i + 1];
    if (chunk.removed && next?.added) {
      const paired = pairModifiedRun(chunk.value, next.value);
      for (const item of paired) {
        if (item.kind === "deleted") {
          blocks.push({ id: `del:${seq++}`, kind: "deleted", node: item.node });
          totalChanges += 1;
          continue;
        }
        if (item.kind === "added") {
          blocks.push({ id: `add:${seq++}`, kind: "added", node: item.node });
          totalChanges += 1;
          continue;
        }
        const { oldNode, newNode } = item;
        if (oldNode.tagName === newNode.tagName) {
          if (isSimpleProseBlock(oldNode) && isSimpleProseBlock(newNode)) {
            const inline = diffInlineElement(oldNode, newNode);
            if (inline !== null) {
              blocks.push({ id: `mod:${seq++}`, kind: "modified-inline", node: inline });
              totalChanges += 1;
              continue;
            }
            // Low similarity prose rewrite: stack clean deleted + added paragraphs.
            blocks.push(
              { id: `del:${seq++}`, kind: "deleted", node: oldNode },
              { id: `add:${seq++}`, kind: "added", node: newNode },
            );
            totalChanges += 1;
            continue;
          }
          if (LIST_TAGS.has(oldNode.tagName)) {
            const mergedList = diffListElement(oldNode, newNode);
            if (mergedList !== null) {
              blocks.push({ id: `mod:${seq++}`, kind: "modified-inline", node: mergedList });
              totalChanges += 1;
              continue;
            }
          }
          if (oldNode.tagName === "blockquote") {
            const mergedQuote = diffBlockquoteElement(oldNode, newNode);
            if (mergedQuote !== null) {
              blocks.push({ id: `mod:${seq++}`, kind: "modified-inline", node: mergedQuote });
              totalChanges += 1;
              continue;
            }
          }
        }
        blocks.push({
          id: `cmp:${seq++}`,
          kind: "modified-block",
          oldNode,
          newNode,
        });
        totalChanges += 1;
      }
      i += 1;
      continue;
    }

    if (chunk.added) {
      for (const node of chunk.value) {
        blocks.push({ id: `add:${seq++}`, kind: "added", node });
        totalChanges += 1;
      }
    } else if (chunk.removed) {
      for (const node of chunk.value) {
        blocks.push({ id: `del:${seq++}`, kind: "deleted", node });
        totalChanges += 1;
      }
    } else {
      for (const node of chunk.value) {
        blocks.push({ id: `same:${seq++}`, kind: "unchanged", node });
      }
    }
  }

  const folded = foldUnchangedBlocks(blocks, contextBlocks, minCollapsedBlocks);
  return {
    frontmatter,
    sections: folded.sections,
    totalChanges,
    collapsedSectionCount: folded.collapsedSectionCount,
  };
}
