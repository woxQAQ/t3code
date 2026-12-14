export type OutlineHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export interface RawOutlineHeading {
  readonly level: OutlineHeadingLevel;
  readonly label: string;
}

export interface MessageOutlineItem extends RawOutlineHeading {
  readonly index: number;
  readonly id: string;
  readonly depth: number;
}

export interface MessageOutlineEntry extends MessageOutlineItem {
  readonly element: HTMLElement;
}

export interface MessageOutlineTreeNode<T extends MessageOutlineItem = MessageOutlineItem> {
  readonly item: T;
  readonly children: ReadonlyArray<MessageOutlineTreeNode<T>>;
}

export const MESSAGE_OUTLINE_MIN_HEADINGS = 3;
export const MESSAGE_OUTLINE_MIN_HEIGHT_RATIO = 1.5;
const HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6";
const HEADING_TAG_LEVEL: Readonly<Record<string, OutlineHeadingLevel>> = {
  H1: 1,
  H2: 2,
  H3: 3,
  H4: 4,
  H5: 5,
  H6: 6,
};
const EXCLUDED_ANCESTOR_SELECTOR =
  "section[data-footnotes], .chat-markdown-codeblock, pre, svg, [data-chat-markdown-artifact-template]";

export function shouldShowMessageOutline(input: {
  readonly headingCount: number;
  readonly messageHeight: number;
  readonly viewportHeight: number;
}): boolean {
  return (
    input.headingCount >= MESSAGE_OUTLINE_MIN_HEADINGS &&
    input.viewportHeight > 0 &&
    input.messageHeight > input.viewportHeight * MESSAGE_OUTLINE_MIN_HEIGHT_RATIO
  );
}

/**
 * Assigns stable duplicate-safe ids and monotonic-stack depths so skipped heading
 * levels (e.g. `##` followed by `####`) nest directly without phantom levels.
 */
export function buildMessageOutlineItems<T extends RawOutlineHeading>(
  headings: ReadonlyArray<T>,
): ReadonlyArray<T & MessageOutlineItem> {
  const stack: OutlineHeadingLevel[] = [];
  const occurrences = new Map<string, number>();

  return headings.map((heading, index) => {
    while (stack.length > 0 && stack[stack.length - 1]! >= heading.level) {
      stack.pop();
    }
    const depth = stack.length;
    stack.push(heading.level);

    const key = `${heading.level}:${heading.label}`;
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);

    return {
      ...heading,
      index,
      id: `${key}:${occurrence}`,
      depth,
    };
  });
}

/** Converts flat outline items into a nested tree for semantic `<ul>/<li>` rendering. */
export function buildMessageOutlineTree<T extends MessageOutlineItem>(
  items: ReadonlyArray<T>,
): ReadonlyArray<MessageOutlineTreeNode<T>> {
  type MutableTreeNode = {
    readonly item: T;
    readonly children: MutableTreeNode[];
  };
  const roots: MutableTreeNode[] = [];
  const stack: MutableTreeNode[] = [];

  for (const item of items) {
    const node: MutableTreeNode = { item, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.item.depth >= item.depth) {
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }

  return roots;
}

export function resolveActiveOutlineHeadingIndex(input: {
  readonly headingTops: ReadonlyArray<number>;
  readonly scrollPosition: number;
  readonly atBottom?: boolean;
  readonly lastHeadingVisible?: boolean;
}): number {
  const { headingTops, scrollPosition, atBottom = false, lastHeadingVisible = false } = input;
  if (headingTops.length === 0) return -1;
  if (atBottom && lastHeadingVisible) return headingTops.length - 1;
  if (scrollPosition < headingTops[0]!) return 0;

  let low = 0;
  let high = headingTops.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (headingTops[mid]! <= scrollPosition) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low;
}

export function resolveHeadingScrollOffset(input: {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly scrollViewportTop: number;
  readonly headingTop: number;
  readonly topOffset: number;
}): number {
  const maxOffset = Math.max(0, input.scrollHeight - input.clientHeight);
  const target = input.scrollTop + input.headingTop - input.scrollViewportTop - input.topOffset;
  return Math.max(0, Math.min(maxOffset, target));
}

function collectVisibleNodeText(node: Node, out: string[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    if (node.nodeValue) out.push(node.nodeValue);
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const element = node as HTMLElement;
  if (
    element.hidden ||
    element.classList.contains("sr-only") ||
    element.getAttribute("aria-hidden") === "true"
  ) {
    return;
  }
  if (element.hasAttribute("data-markdown-math")) {
    const tex = element.querySelector("svg")?.getAttribute("aria-label")?.trim();
    if (tex) out.push(tex);
    return;
  }
  for (let child = element.firstChild; child !== null; child = child.nextSibling) {
    collectVisibleNodeText(child, out);
  }
}

function extractHeadingLabelFromElement(heading: HTMLElement): string {
  const parts: string[] = [];
  collectVisibleNodeText(heading, parts);
  return parts.join("").replace(/\s+/g, " ").trim();
}

function isInsideClosedDetails(heading: HTMLElement, markdownRoot: HTMLElement): boolean {
  let current: HTMLElement | null = heading.parentElement;
  let insideSummary = false;
  while (current && current !== markdownRoot) {
    if (current.tagName === "SUMMARY") {
      insideSummary = true;
    } else if (current.tagName === "DETAILS") {
      if (!current.hasAttribute("open") && !insideSummary) {
        return true;
      }
      insideSummary = false;
    }
    current = current.parentElement;
  }
  return false;
}

function hasFollowingContentInRoot(element: HTMLElement, root: HTMLElement): boolean {
  let current: HTMLElement | null = element;
  while (current && current !== root) {
    let sibling = current.nextSibling;
    while (sibling) {
      if (sibling.nodeType === Node.ELEMENT_NODE) {
        return true;
      }
      if (sibling.nodeType === Node.TEXT_NODE && sibling.nodeValue?.trim()) {
        return true;
      }
      sibling = sibling.nextSibling;
    }
    current = current.parentElement;
  }
  return false;
}

export function collectMarkdownOutlineHeadings(
  markdownRoot: HTMLElement,
  options: {
    readonly isStreaming: boolean;
    readonly textEndsWithNewline: boolean;
  },
): ReadonlyArray<MessageOutlineEntry> {
  const candidates = markdownRoot.querySelectorAll<HTMLElement>(HEADING_SELECTOR);
  const raw: Array<{
    readonly level: OutlineHeadingLevel;
    readonly label: string;
    readonly element: HTMLElement;
  }> = [];

  for (const heading of candidates) {
    const level = HEADING_TAG_LEVEL[heading.tagName];
    if (level === undefined) continue;
    if (heading.closest(".chat-markdown") !== markdownRoot) continue;
    if (heading.closest(EXCLUDED_ANCESTOR_SELECTOR) !== null) continue;
    if (
      heading.hidden ||
      heading.classList.contains("sr-only") ||
      heading.getAttribute("aria-hidden") === "true"
    ) {
      continue;
    }
    if (isInsideClosedDetails(heading, markdownRoot)) continue;

    const label = extractHeadingLabelFromElement(heading);
    if (!label) continue;

    raw.push({ level, label, element: heading });
  }

  // While streaming, defer a trailing heading whose line has not yet terminated.
  if (options.isStreaming && !options.textEndsWithNewline && raw.length > 0) {
    const last = raw[raw.length - 1]!;
    if (!hasFollowingContentInRoot(last.element, markdownRoot)) {
      raw.pop();
    }
  }

  return buildMessageOutlineItems(raw);
}

function nodeContainsHeading(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const element = node as Element;
  return (
    HEADING_TAG_LEVEL[element.tagName] !== undefined ||
    element.querySelector(HEADING_SELECTOR) !== null
  );
}

export function mutationAffectsHeadings(records: ReadonlyArray<MutationRecord>): boolean {
  for (const record of records) {
    if (record.type === "attributes") {
      if (
        record.attributeName === "open" &&
        record.target.nodeType === Node.ELEMENT_NODE &&
        (record.target as Element).tagName === "DETAILS" &&
        (record.target as Element).querySelector(HEADING_SELECTOR) !== null
      ) {
        return true;
      }
      continue;
    }
    if (record.type === "characterData") {
      const parent = record.target.parentElement;
      if (parent?.closest(HEADING_SELECTOR) !== null) return true;
      continue;
    }
    if (record.type === "childList") {
      if (
        record.target.nodeType === Node.ELEMENT_NODE &&
        (record.target as Element).closest(HEADING_SELECTOR) !== null
      ) {
        return true;
      }
      for (const added of record.addedNodes) {
        if (nodeContainsHeading(added)) return true;
      }
      for (const removed of record.removedNodes) {
        if (nodeContainsHeading(removed)) return true;
      }
    }
  }
  return false;
}

export function outlineEntriesEqual(
  previous: ReadonlyArray<MessageOutlineEntry>,
  next: ReadonlyArray<MessageOutlineEntry>,
): boolean {
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    const a = previous[index]!;
    const b = next[index]!;
    if (
      a.id !== b.id ||
      a.level !== b.level ||
      a.depth !== b.depth ||
      a.label !== b.label ||
      a.element !== b.element
    ) {
      return false;
    }
  }
  return true;
}
