import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { classifyMarkdownImageSource } from "@t3tools/client-runtime/markdown-images";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import type { Nodes } from "hast";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import type { MarkdownDocumentNavigation } from "~/components/ChatMarkdown";
import { findMarkdownFragmentInContainer } from "~/components/chat/markdownFragments";
import { DiffCommentAnnotation } from "~/components/diffs/DiffCommentAnnotation";
import {
  decodeMarkdownFragmentId,
  legacyMarkdownFragmentId,
  markdownHeadingSlug,
  renderedMarkdownFragmentId,
  SANITIZED_FRAGMENT_PREFIX,
} from "~/components/chat/markdownFragments";
import { Spinner } from "~/components/ui/spinner";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useClientSettings } from "~/hooks/useSettings";
import { serverEnvironment } from "~/state/server";
import { type MarkdownExtensions, wordsHast } from "~/markdown/wordsHast";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import type { FileScrollPosition } from "~/rightPanelStore";
import { nextFileCommentId } from "./fileCommentAnnotations";
import { MarkdownCommentPopover } from "./MarkdownCommentPopover";
import {
  collectMarkdownDomBlocks,
  extractMarkdownSourceBlocks,
  findMarkdownCommentAnchor,
  mapMarkdownDomBlocksToLines,
  mountCommentSlotAfterAnchor,
} from "./markdownLineBlocks";
import {
  buildMarkdownReviewComment,
  MarkdownSelectionCommentLayer,
  type MarkdownCommentingTarget,
  type MarkdownCommentSelection,
} from "./MarkdownSelectionCommentLayer";
import {
  type MarkdownFileLinkMeta,
  normalizeMarkdownLinkHrefKey,
  resolveInlineCodeFileLinkMeta,
  resolveMarkdownFileLinkMeta,
} from "~/markdown-links";
import { FileMarkdownPreview, fileMarkdownBaseDir } from "./FileMarkdownPreview";
import { RenderedMarkdownFind } from "./RenderedMarkdownFind";
import { selectRenderedContentOnSelectAll } from "./fileSurfaceChrome";
import { createPositionMemory, previewPositionKey } from "./previewPosition";
import { buildFileLinkParentSuffixByPath, fileLinkLabel } from "@t3tools/shared/fileLinks";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { chatMarkdownImageSource } from "@t3tools/shared/markdownHast";
import {
  matchMarkdownFileLinkLabel,
  shouldRenderMarkdownImageAsFileLink,
} from "@t3tools/shared/markdownLinks";
import { mediaKindFromPath } from "@t3tools/shared/mediaPreview";
import { isWindowsDrivePath } from "@t3tools/shared/path";
import { THREAD_FIND_BLOCK_TAGS } from "@t3tools/shared/threadFindBlockTags";
import {
  buildMarkdownFootnotesSection,
  findFootnoteRefChunkIndex,
  joinMarkdownChunks,
  LARGE_MARKDOWN_CHUNK_MAX_CHARS,
  type MarkdownChunk,
  type MarkdownFootnotes,
  type MarkdownFootnotesSection,
  prepareMarkdownChunk,
  type PreparedMarkdownChunk,
} from "@t3tools/shared/markdownChunks";

const EMPTY_REVIEW_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];

const ESTIMATED_LINE_PX = 24;
const FRAGMENT_SCROLL_MAX_FRAMES = 30;
const FOOTNOTE_TARGET_ID = /^fn-\d+$/;
const FOOTNOTE_REF_ID = /^fnref-(\d+)(?:-(\d+))?$/;

const CHUNK_FOOTNOTES_OMIT: MarkdownExtensions = { footnotes: "omit" };
const CHUNK_FOOTNOTES_OMIT_SEEDED: MarkdownExtensions = { footnotes: "omit-seeded" };
const CHUNK_FOOTNOTES_ONLY: MarkdownExtensions = { footnotes: "only" };

const NO_EXTENSIONS: MarkdownExtensions = {};

function chunkExtensions(footnotesMode: "omit" | "omit-seeded" | undefined) {
  if (footnotesMode === "omit-seeded") return CHUNK_FOOTNOTES_OMIT_SEEDED;
  if (footnotesMode === "omit") return CHUNK_FOOTNOTES_OMIT;
  return undefined;
}

interface LinkBase {
  readonly cwd: string;
  readonly dir: string;
  readonly homeDirectory?: string | undefined;
  readonly windowsDrivePaths?: boolean | undefined;
}

function plainText(node: Nodes): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element" && node.type !== "root") return "";
  return node.children.map(plainText).join("");
}

/** The file a link, image or inline code span links to, as ChatMarkdown renders it as a chip. */
function fileChipMeta(node: Nodes, base: LinkBase): MarkdownFileLinkMeta | null {
  if (node.type !== "element") return null;
  if (node.tagName === "a" && typeof node.properties.href === "string") {
    const href = normalizeMarkdownLinkHrefKey(node.properties.href);
    return href ? resolveMarkdownFileLinkMeta(href, base.cwd, base.dir, base.homeDirectory) : null;
  }
  if (node.tagName === "code" && node.properties.dataInlineCode != null) {
    const meta = resolveInlineCodeFileLinkMeta(
      plainText(node),
      base.cwd,
      base.dir,
      base.homeDirectory,
    );
    // ChatMarkdown keeps inline `C:\x` as code on a host that cannot open drive paths.
    return base.windowsDrivePaths === false && meta && isWindowsDrivePath(meta.filePath)
      ? null
      : meta;
  }
  if (node.tagName === "img") {
    const source = chatMarkdownImageSource(node.properties);
    if (!source) return null;
    const image = classifyMarkdownImageSource(source.classifiedSrc, base.dir);
    return shouldRenderMarkdownImageAsFileLink(image, mediaKindFromPath(source.classifiedSrc))
      ? resolveMarkdownFileLinkMeta(source.authoredSrc, base.cwd, base.dir, base.homeDirectory)
      : null;
  }
  return null;
}

/**
 * The text ChatMarkdown shows for `markdown`, as find reads it from the DOM. Blocks are joined by
 * "\0", not whitespace, so query spaces never match across blocks. File chips are included; other
 * labels components add are missing, and a mounted piece's own count corrects that.
 */
export function renderedMarkdownText(
  markdown: string,
  math: boolean,
  base: LinkBase,
  extensions = NO_EXTENSIONS,
): string {
  const root = wordsHast(markdown, {
    math,
    breaks: false,
    escapeHtml: false,
    insights: false,
    extensions,
  });
  const chips = new Map<Nodes, MarkdownFileLinkMeta>();
  const collect = (node: Nodes) => {
    const meta = fileChipMeta(node, base);
    if (meta) chips.set(node, meta);
    if (node.type === "element" || node.type === "root") node.children.forEach(collect);
  };
  collect(root);
  const parentSuffixByPath = buildFileLinkParentSuffixByPath(
    [...chips.values()].map((meta) => meta.filePath),
  );
  const chipLabel = (meta: MarkdownFileLinkMeta) =>
    fileLinkLabel(
      {
        ...meta,
        path: meta.filePath,
      },
      parentSuffixByPath,
    );

  const blocks: string[] = [];
  let text = "";
  const flush = () => {
    if (text) blocks.push(text);
    text = "";
  };
  const visit = (node: Nodes, inPre: boolean, inLink = false) => {
    if (node.type === "text") {
      if (inPre) text += node.value;
      else {
        const value = node.value.replace(/[ \t\n\r\f]+/g, " ");
        text += text.endsWith(" ") && value.startsWith(" ") ? value.slice(1) : value;
      }
      return;
    }
    if (node.type !== "element" && node.type !== "root") return;
    const tag = node.type === "element" ? node.tagName : "";
    if (tag === "svg") return;
    // Text only screen readers get, such as the footnotes heading, is not shown, so find skips it.
    const className = node.type === "element" ? node.properties.className : undefined;
    if (Array.isArray(className) && className.includes("sr-only")) {
      flush();
      return;
    }
    const meta = chips.get(node);
    if (meta && node.type === "element") {
      if (tag === "img" && inLink) {
        // A chip inside a link would nest links, so ChatMarkdown shows the alt text instead.
        text += String(node.properties.alt ?? "") || meta.basename;
        return;
      }
      if (tag === "code" || tag === "img") {
        text += chipLabel(meta);
        return;
      }
      const href = String(node.properties.href);
      // Path, blank, and image-only labels are a chip; any other label is the link itself.
      const position = matchMarkdownFileLinkLabel(
        plainText(node),
        normalizeMarkdownLinkHrefKey(href),
      );
      if (position) {
        text += chipLabel({ ...meta, ...position });
      } else {
        for (const child of node.children) visit(child, inPre, true);
      }
      return;
    }
    const block = THREAD_FIND_BLOCK_TAGS.has(tag);
    if (block) flush();
    for (const child of node.children) visit(child, inPre || tag === "pre", inLink || tag === "a");
    if (block) flush();
  };
  visit(root, false);
  flush();
  return blocks.join("\0");
}

// A piece's shown text for find and its fragment ids, parsed once. Splitting a file again makes
// new chunk and footnote objects, so entries for old text are dropped with them.
const findTextByPiece = new WeakMap<object, string>();
const fragmentsByPiece = new WeakMap<object, readonly PieceFragment[]>();

/** An id a piece renders; `slug` is set when a heading's id was derived from its text. */
interface PieceFragment {
  readonly id: string;
  readonly slug: string | null;
}

const HEADING_TAG = /^h[1-6]$/;

export function collectChunkFragments(
  node: Nodes,
  fragments: PieceFragment[] = [],
): PieceFragment[] {
  if (node.type !== "element" && node.type !== "root") return fragments;
  const rawId = node.type === "element" ? node.properties.id : undefined;
  if (typeof rawId === "string") {
    const id = renderedMarkdownFragmentId(rawId);
    const slug =
      node.type === "element" && HEADING_TAG.test(node.tagName) ? markdownHeadingSlug(node) : "";
    const derived =
      slug !== "" &&
      (id === slug || (id.startsWith(`${slug}-`) && /^\d+$/.test(id.slice(slug.length + 1))));
    fragments.push({ id, slug: derived ? slug : null });
  }
  for (const child of node.children) collectChunkFragments(child, fragments);
  return fragments;
}

const savedPositions = createPositionMemory<{
  readonly index: number;
  readonly viewOffset: number;
}>();

type ChunkItem =
  | {
      readonly kind: "chunk";
      readonly index: number;
      readonly start: number;
      readonly startLine: number;
      readonly endLine: number;
      readonly chunk: MarkdownChunk;
      readonly prepared: PreparedMarkdownChunk | null;
    }
  | {
      readonly kind: "footnotes";
      readonly index: number;
      readonly section: MarkdownFootnotesSection;
    };

interface ActiveMarkdownDraft extends MarkdownCommentSelection {
  readonly id: string;
  readonly positionKey: string;
}

interface MountedCommentSlot {
  readonly key: string;
  readonly slot: HTMLElement;
  readonly commentIds: ReadonlyArray<string>;
}

interface MountedCommentLayout {
  readonly slots: ReadonlyArray<MountedCommentSlot>;
  readonly unanchoredCommentIds: ReadonlyArray<string>;
}

const EMPTY_MOUNTED_LAYOUT: MountedCommentLayout = {
  slots: [],
  unanchoredCommentIds: [],
};

function mountedLayoutEqual(a: MountedCommentLayout, b: MountedCommentLayout): boolean {
  if (
    a.unanchoredCommentIds.length !== b.unanchoredCommentIds.length ||
    a.slots.length !== b.slots.length
  ) {
    return false;
  }
  for (let i = 0; i < a.unanchoredCommentIds.length; i += 1) {
    if (a.unanchoredCommentIds[i] !== b.unanchoredCommentIds[i]) return false;
  }
  for (let i = 0; i < a.slots.length; i += 1) {
    const slotA = a.slots[i]!;
    const slotB = b.slots[i]!;
    if (
      slotA.key !== slotB.key ||
      slotA.slot !== slotB.slot ||
      slotA.commentIds.length !== slotB.commentIds.length
    ) {
      return false;
    }
    for (let j = 0; j < slotA.commentIds.length; j += 1) {
      if (slotA.commentIds[j] !== slotB.commentIds[j]) return false;
    }
  }
  return true;
}

function isCommentDomMutation(mutation: MutationRecord): boolean {
  const targetElement =
    mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
  if (targetElement?.closest("[data-markdown-comment-slot], [data-markdown-comment-row]")) {
    return true;
  }
  const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
  return (
    nodes.length > 0 &&
    nodes.every(
      (node) =>
        node instanceof Element &&
        (node.hasAttribute("data-markdown-comment-slot") ||
          node.hasAttribute("data-markdown-comment-row")),
    )
  );
}

function MarkdownCommentCards(props: {
  readonly comments: ReadonlyArray<ReviewCommentContext>;
  readonly onDeleteComment: (commentId: string) => void;
}) {
  return (
    <>
      {props.comments.map((comment) => (
        <div
          key={comment.id}
          className="overflow-hidden rounded-lg border border-border/60 bg-background/95 shadow-xs"
        >
          <DiffCommentAnnotation
            kind="comment"
            rangeLabel={comment.rangeLabel}
            alwaysShowRange
            text={comment.text}
            onCancel={() => props.onDeleteComment(comment.id)}
            onComment={() => {}}
            onDelete={() => props.onDeleteComment(comment.id)}
          />
        </div>
      ))}
    </>
  );
}

interface ActiveMountedSlot {
  readonly key: string;
  readonly slot: HTMLElement;
  readonly cleanup: () => void;
}

function ChunkedMarkdownRow(props: {
  readonly item: Extract<ChunkItem, { kind: "chunk" }>;
  readonly cwd: string;
  readonly relativePath: string;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceMutationId: string | null;
  readonly documentNavigation?: MarkdownDocumentNavigation | undefined;
  readonly commenting?: MarkdownCommentingTarget | undefined;
  readonly chunkComments: ReadonlyArray<ReviewCommentContext>;
  readonly onTaskListChange?:
    | ((input: { readonly markerOffset: number; readonly checked: boolean }) => void)
    | undefined;
  readonly onDeleteComment: (commentId: string) => void;
}) {
  const { chunkComments, commenting, documentNavigation, item, onDeleteComment, onTaskListChange } =
    props;
  const rowRef = useRef<HTMLDivElement | null>(null);
  const activeSlotsRef = useRef(new Map<HTMLElement, ActiveMountedSlot>());
  const nextSlotIdRef = useRef(0);
  const [domRevision, setDomRevision] = useState(0);
  const [mountedLayout, setMountedLayout] = useState<MountedCommentLayout>(EMPTY_MOUNTED_LAYOUT);

  const hasAnnotations = Boolean(commenting && chunkComments.length > 0);
  const prepared = item.prepared;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up all injected comment host slots when the chunk row unmounts
  useLayoutEffect(
    () => () => {
      for (const mounted of activeSlotsRef.current.values()) {
        mounted.cleanup();
      }
      activeSlotsRef.current.clear();
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts and reuses inline comment portal slots directly after matching rendered Markdown blocks
  useLayoutEffect(() => {
    const commitLayout = (next: MountedCommentLayout) => {
      setMountedLayout((current) => (mountedLayoutEqual(current, next) ? current : next));
    };
    const clearAllSlots = () => {
      for (const mounted of activeSlotsRef.current.values()) {
        mounted.cleanup();
      }
      activeSlotsRef.current.clear();
    };

    if (!hasAnnotations) {
      clearAllSlots();
      commitLayout(EMPTY_MOUNTED_LAYOUT);
      return;
    }

    const rowEl = rowRef.current;
    const comments = [...chunkComments].toSorted(
      (a, b) => a.startIndex - b.startIndex || a.endIndex - b.endIndex,
    );
    const markdownRoot = rowEl?.querySelector<HTMLElement>(".chat-markdown") ?? null;

    if (!markdownRoot) {
      clearAllSlots();
      commitLayout({
        slots: [],
        unanchoredCommentIds: comments.map((comment) => comment.id),
      });
      return;
    }

    const domBlocks = collectMarkdownDomBlocks(markdownRoot, {
      chunkText: item.chunk.text,
      chunkStartLine: item.startLine,
      offsetShift: prepared?.offsetShift ?? 0,
    });
    const sourceBlocks = extractMarkdownSourceBlocks(item.chunk.text, item.startLine, {
      skipFrontmatter: item.index === 0,
    });
    const mappedBlocks = mapMarkdownDomBlocksToLines(domBlocks, sourceBlocks);

    if (mappedBlocks.length === 0) {
      clearAllSlots();
      commitLayout({
        slots: [],
        unanchoredCommentIds: comments.map((comment) => comment.id),
      });
      return;
    }

    const groups = new Map<HTMLElement, string[]>();
    const unanchoredCommentIds: string[] = [];

    const getGroup = (anchor: HTMLElement) => {
      let group = groups.get(anchor);
      if (!group) {
        group = [];
        groups.set(anchor, group);
      }
      return group;
    };

    for (const comment of comments) {
      const anchorLine = Math.max(1, comment.endIndex + 1);
      const anchor = findMarkdownCommentAnchor(mappedBlocks, anchorLine);
      if (!anchor) {
        unanchoredCommentIds.push(comment.id);
      } else {
        getGroup(anchor.element).push(comment.id);
      }
    }

    // Remove slots whose anchor no longer holds annotations or was detached by a re-render.
    for (const [anchorElement, mounted] of activeSlotsRef.current.entries()) {
      if (!groups.has(anchorElement) || !mounted.slot.isConnected) {
        mounted.cleanup();
        activeSlotsRef.current.delete(anchorElement);
      }
    }

    const nextSlots: MountedCommentSlot[] = [];

    for (const [anchorElement, commentIds] of groups.entries()) {
      let mounted = activeSlotsRef.current.get(anchorElement);
      if (!mounted) {
        const created = mountCommentSlotAfterAnchor(anchorElement);
        nextSlotIdRef.current += 1;
        mounted = {
          key: `${item.index}:${nextSlotIdRef.current}`,
          slot: created.slot,
          cleanup: created.cleanup,
        };
        activeSlotsRef.current.set(anchorElement, mounted);
      }
      nextSlots.push({
        key: mounted.key,
        slot: mounted.slot,
        commentIds,
      });
    }

    commitLayout({
      slots: nextSlots,
      unanchoredCommentIds,
    });
  }, [
    chunkComments,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- re-anchors after observed DOM changes or prepared Markdown text updates
    domRevision,
    hasAnnotations,
    item.chunk.text,
    item.index,
    item.startLine,
    prepared?.offsetShift,
    prepared?.text,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-anchors inline comment slots if async Markdown islands or collapsibles reshape the DOM
  useEffect(() => {
    if (!hasAnnotations) return;
    const markdownRoot = rowRef.current?.querySelector<HTMLElement>(".chat-markdown");
    if (!markdownRoot) return;
    const observer = new MutationObserver((mutations) => {
      if (mutations.some((mutation) => !isCommentDomMutation(mutation))) {
        setDomRevision((current) => current + 1);
      }
    });
    observer.observe(markdownRoot, { childList: true, subtree: true });
    return () => observer.disconnect();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- re-attaches observer if prepared Markdown text switches between parsed and raw fallback
  }, [hasAnnotations, prepared?.text]);

  const commentById = new Map<string, ReviewCommentContext>();
  for (const comment of chunkComments) {
    commentById.set(comment.id, comment);
  }

  const unanchoredComments = mountedLayout.unanchoredCommentIds
    .map((id) => commentById.get(id))
    .filter((comment): comment is ReviewCommentContext => comment !== undefined);
  const fallbackNode =
    commenting && unanchoredComments.length > 0 ? (
      <div
        data-markdown-comment-fallback
        data-thread-find-ignore=""
        data-markdown-copy=""
        className="mx-auto mt-3 max-w-4xl space-y-1.5 px-6"
      >
        <MarkdownCommentCards comments={unanchoredComments} onDeleteComment={onDeleteComment} />
      </div>
    ) : null;

  const portals =
    commenting && mountedLayout.slots.length > 0
      ? mountedLayout.slots.map((entry) => {
          const slotComments = entry.commentIds
            .map((id) => commentById.get(id))
            .filter((comment): comment is ReviewCommentContext => comment !== undefined);
          if (slotComments.length === 0) return null;
          return createPortal(
            <MarkdownCommentCards comments={slotComments} onDeleteComment={onDeleteComment} />,
            entry.slot,
            entry.key,
          );
        })
      : null;

  if (!prepared) {
    return (
      <div
        ref={rowRef}
        className="pb-5"
        data-markdown-find-row={item.index}
        data-markdown-chunk-index={item.index}
      >
        {/* One block this long (a huge fence or HTML block) is too slow to parse. */}
        <pre className="mx-auto max-w-4xl overflow-x-auto px-6 font-mono text-xs whitespace-pre">
          {item.chunk.text}
        </pre>
        {fallbackNode}
      </div>
    );
  }

  const extensions =
    prepared.footnotesMode === "omit-seeded"
      ? CHUNK_FOOTNOTES_OMIT_SEEDED
      : prepared.footnotesMode === "omit"
        ? CHUNK_FOOTNOTES_OMIT
        : undefined;

  return (
    <div
      ref={rowRef}
      className="pb-5"
      data-markdown-find-row={item.index}
      data-markdown-chunk-index={item.index}
    >
      <FileMarkdownPreview
        text={prepared.text}
        cwd={props.cwd}
        relativePath={props.relativePath}
        threadRef={props.threadRef}
        workspaceMutationId={props.workspaceMutationId}
        className="mx-auto max-w-4xl px-6"
        documentNavigation={documentNavigation}
        extensions={extensions}
        onTaskListChange={
          onTaskListChange &&
          ((input) =>
            onTaskListChange({
              markerOffset: item.start + input.markerOffset - prepared.offsetShift,
              checked: input.checked,
            }))
        }
      />
      {fallbackNode}
      {portals}
    </div>
  );
}

function findScopedFragmentTarget(
  container: HTMLElement,
  normalizedId: string,
): HTMLElement | null {
  for (const element of container.querySelectorAll<HTMLElement>("[id]")) {
    if (renderedMarkdownFragmentId(element.id) === normalizedId) return element;
  }
  return null;
}

/**
 * Numbers repeated heading slugs across the whole file, as a single render would, and
 * returns the piece holding the target with the id that piece rendered for it.
 */
export function findDocumentFragment(
  pieces: readonly { readonly index: number; readonly fragments: readonly PieceFragment[] }[],
  exactId: string,
  fallbackId: string,
) {
  const taken = new Set<string>();
  for (const { fragments } of pieces) {
    for (const fragment of fragments) {
      if (fragment.slug === null) taken.add(fragment.id);
    }
  }
  // Accept older fragment forms only if no heading or explicit id matches exactly.
  let fallback = null;
  const nextSuffix = new Map<string, number>();
  for (const { index, fragments } of pieces) {
    for (const fragment of fragments) {
      let id = fragment.id;
      if (fragment.slug !== null) {
        let count = nextSuffix.get(fragment.slug) ?? 0;
        id = fragment.slug;
        while (taken.has(id)) {
          count += 1;
          id = `${fragment.slug}-${count}`;
        }
        nextSuffix.set(fragment.slug, count);
        taken.add(id);
      }
      if (id === exactId) return { index, id: fragment.id };
      if (!fallback && fallbackId !== "" && legacyMarkdownFragmentId(id) === fallbackId) {
        fallback = { index, id: fragment.id };
      }
    }
  }
  return fallback;
}

export function chunkedMarkdownFragmentIds(href: string, hasDocumentFootnotes: boolean) {
  const decodedId = decodeMarkdownFragmentId(href);
  const fallbackId = legacyMarkdownFragmentId(decodedId);
  const isFootnoteTarget = hasDocumentFootnotes && FOOTNOTE_TARGET_ID.test(fallbackId);
  const refMatch =
    hasDocumentFootnotes && !isFootnoteTarget ? FOOTNOTE_REF_ID.exec(fallbackId) : null;
  // wordsHast adds the first prefix to footnote links and IDs; sanitization prefixes the IDs again.
  const id = isFootnoteTarget || refMatch ? SANITIZED_FRAGMENT_PREFIX + fallbackId : decodedId;
  return { decodedId, id, fallbackId, isFootnoteTarget, refMatch };
}

/**
 * Picks the piece and rendered id a link scrolls to. Footnote routes are claimed only when
 * the note or reference exists; otherwise the link may name an authored id that looks like one.
 */
export function findFragmentDestination(
  ids: ReturnType<typeof chunkedMarkdownFragmentIds>,
  footnotes: MarkdownFootnotes | undefined,
  footnotesItemIndex: number | null,
  getPieces: () => Parameters<typeof findDocumentFragment>[0],
): { readonly index: number; readonly id: string } | null {
  if (footnotes) {
    if (
      ids.isFootnoteTarget &&
      footnotesItemIndex !== null &&
      findFootnoteRefChunkIndex(footnotes, Number(ids.fallbackId.slice("fn-".length)), 1) !== null
    ) {
      return { index: footnotesItemIndex, id: ids.id };
    }
    if (ids.refMatch) {
      const occurrence = ids.refMatch[2] ? Number(ids.refMatch[2]) : 1;
      const index = findFootnoteRefChunkIndex(footnotes, Number(ids.refMatch[1]), occurrence);
      if (index !== null) return { index, id: ids.id };
    }
  }
  return findDocumentFragment(getPieces(), ids.decodedId, ids.fallbackId);
}

/**
 * The virtualized list mounts only some pieces, so a selection that holds all of it copies the
 * file's source in its place, keeping any selected text around it.
 */
function copyEnclosedMarkdown(event: ClipboardEvent, container: HTMLElement, markdown: string) {
  const list = container.firstElementChild;
  const { ownerDocument } = container;
  const selection = ownerDocument.getSelection();
  if (!list || !event.clipboardData || selection?.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  const listRange = ownerDocument.createRange();
  listRange.selectNode(list);
  type Point = readonly [Node, number];
  const listStart: Point = [listRange.startContainer, listRange.startOffset];
  const listEnd: Point = [listRange.endContainer, listRange.endOffset];
  const selectionStart: Point = [range.startContainer, range.startOffset];
  const selectionEnd: Point = [range.endContainer, range.endOffset];
  // A span whose end comes before its start collapses to no text.
  const span = (from: Point, to: Point) => {
    const part = ownerDocument.createRange();
    part.setStart(...from);
    part.setEnd(...to);
    return part;
  };
  const startsOutside = range.compareBoundaryPoints(Range.START_TO_START, listRange) <= 0;
  const endsOutside = range.compareBoundaryPoints(Range.END_TO_END, listRange) >= 0;
  // A page-wide Select All in Chromium can end in the last row's text instead of past the list,
  // so a side inside the list counts only if it leaves none of the list's text out. A selection
  // wholly inside the list is left to the rendered pieces.
  if (
    !(startsOutside || endsOutside) ||
    !range.intersectsNode(list) ||
    (!startsOutside && span(listStart, selectionStart).toString().trim()) ||
    (!endsOutside && span(selectionEnd, listEnd).toString().trim())
  ) {
    return;
  }
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  // Selection text keeps the page's line breaks between blocks; Range.toString drops them.
  const textOf = (part: Range) => {
    selection.removeAllRanges();
    selection.addRange(part);
    return selection.toString();
  };
  const text = [
    textOf(span(selectionStart, listStart)),
    markdown,
    textOf(span(listEnd, selectionEnd)),
  ]
    .filter((part) => part.trim())
    .join("\n");
  if (anchorNode && focusNode) {
    selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  }
  event.preventDefault();
  // A rendered piece's own handler may already have written just its part.
  event.clipboardData.clearData();
  event.clipboardData.setData("text/plain", text);
}

// LegendList unmounts rows that leave its draw distance, which moves the start of a selection
// dragged past them. Keep the selected rows, and every row between them, mounted.
function useSelectedRowIndices(container: HTMLElement | null) {
  const [span, setSpan] = useState<readonly [number, number] | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selectionchange to track which rows a native selection covers
  useEffect(() => {
    if (!container) return;
    const { ownerDocument } = container;
    const update = () => {
      const selection = ownerDocument.getSelection();
      const range =
        selection && !selection.isCollapsed && selection.rangeCount > 0
          ? selection.getRangeAt(0)
          : null;
      let first = Infinity;
      let last = -Infinity;
      if (range?.intersectsNode(container)) {
        for (const row of container.querySelectorAll<HTMLElement>("[data-markdown-find-row]")) {
          if (!range.intersectsNode(row)) continue;
          const index = Number(row.dataset.markdownFindRow);
          first = Math.min(first, index);
          last = Math.max(last, index);
        }
      }
      setSpan((current) =>
        first > last
          ? null
          : current?.[0] === first && current[1] === last
            ? current
            : [first, last],
      );
    };
    ownerDocument.addEventListener("selectionchange", update);
    return () => {
      ownerDocument.removeEventListener("selectionchange", update);
      setSpan(null);
    };
  }, [container]);
  return span ? Array.from({ length: span[1] - span[0] + 1 }, (_, i) => span[0] + i) : undefined;
}

/** Renders Markdown pieces in a virtualized list; task offsets are file offsets. */
export function ChunkedMarkdown(props: {
  readonly chunks: readonly MarkdownChunk[];
  /** Link definitions from the whole file, so references resolve across pieces. */
  readonly definitions: string;
  /** Document-wide footnote metadata so references and definitions resolve across pieces. */
  readonly footnotes?: MarkdownFootnotes | undefined;
  /** Shows a spinner after the last chunk while more of the file streams in. */
  readonly loading?: boolean;
  readonly cwd: string;
  readonly relativePath: string;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceMutationId: string | null;
  readonly documentNavigation?: MarkdownDocumentNavigation | undefined;
  readonly revealFragment?: string | null | undefined;
  readonly restoreScrollPosition?: FileScrollPosition | null | undefined;
  readonly navigationSource?: "push" | "history" | undefined;
  readonly revealRequestId?: number | undefined;
  readonly scrollPositionReaderRef?:
    | RefObject<(() => FileScrollPosition | null) | null>
    | undefined;
  readonly commenting?: MarkdownCommentingTarget | undefined;
  readonly onTaskListChange?:
    | ((input: { readonly markerOffset: number; readonly checked: boolean }) => void)
    | undefined;
}) {
  const {
    chunks,
    commenting,
    documentNavigation,
    navigationSource,
    onTaskListChange,
    restoreScrollPosition,
    revealFragment,
    revealRequestId,
    scrollPositionReaderRef,
  } = props;
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const removeReviewComment = useComposerDraftStore((store) => store.removeReviewComment);
  const reviewComments = useComposerDraftStore((store) =>
    commenting
      ? (store.getComposerDraft(commenting.composerDraftTarget)?.reviewComments ??
        EMPTY_REVIEW_COMMENTS)
      : EMPTY_REVIEW_COMMENTS,
  );
  const fileComments = commenting
    ? reviewComments.filter(
        (comment) =>
          comment.sectionId === `file:${props.relativePath}` && comment.text.trim().length > 0,
      )
    : EMPTY_REVIEW_COMMENTS;
  const [draft, setDraft] = useState<ActiveMarkdownDraft | null>(null);
  const items: ChunkItem[] = [];
  let start = 0;
  let lines = 0;
  for (const [index, chunk] of chunks.entries()) {
    const startLine = lines + 1;
    const endLine = lines + Math.max(1, chunk.lines);
    const prepared =
      chunk.text.length > LARGE_MARKDOWN_CHUNK_MAX_CHARS
        ? null
        : prepareMarkdownChunk(chunk.text, index, props.definitions, props.footnotes);
    items.push({ kind: "chunk", index, start, startLine, endLine, chunk, prepared });
    lines += chunk.lines;
    start += chunk.text.length + 1;
  }
  const fullText = chunks.map((chunk) => chunk.text).join("\n");
  const selectionChunks = items
    .filter((item): item is Extract<ChunkItem, { kind: "chunk" }> => item.kind === "chunk")
    .map((item) => ({
      text: item.chunk.text,
      startLine: item.startLine,
      endLine: item.endLine,
      offsetShift: item.prepared?.offsetShift ?? 0,
    }));
  const footnotesSection = buildMarkdownFootnotesSection(props.definitions, props.footnotes);
  const footnotesItemIndex = footnotesSection !== null ? items.length : null;
  if (footnotesSection !== null) {
    items.push({ kind: "footnotes", index: items.length, section: footnotesSection });
  }
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const selectedRows = useSelectedRowIndices(container);
  const listRef = useRef<LegendListRef | null>(null);
  const handledNavigationRef = useRef<string | null>(null);
  const math = useClientSettings((settings) => settings.mathRenderingEnabled);
  const configAtom = serverEnvironment.configValueAtom(props.threadRef.environmentId);
  const homeDirectory = useAtomValue(configAtom, (config) => config?.homeDirectory);
  const windowsDrivePaths = useAtomValue(
    configAtom,
    (config) => config?.environment.capabilities.windowsDrivePaths,
  );
  const positionKey = previewPositionKey(
    props.threadRef.environmentId,
    props.threadRef.threadId,
    props.cwd,
    props.relativePath,
  );

  const pieceFragments = (item: Extract<ChunkItem, { kind: "chunk" }>) => {
    let fragments = fragmentsByPiece.get(item.chunk);
    if (fragments) return fragments;
    const { text, footnotesMode } = prepareMarkdownChunk(
      item.chunk.text,
      item.index,
      props.definitions,
      props.footnotes,
    );
    fragments = collectChunkFragments(
      wordsHast(maskMarkdownFrontmatter(text), {
        math,
        breaks: false,
        escapeHtml: false,
        insights: false,
        extensions: chunkExtensions(footnotesMode) ?? NO_EXTENSIONS,
      }),
    );
    fragmentsByPiece.set(item.chunk, fragments);
    return fragments;
  };

  const anchorTarget = revealFragment
    ? findFragmentDestination(
        chunkedMarkdownFragmentIds(revealFragment, Boolean(props.footnotes)),
        props.footnotes,
        footnotesItemIndex,
        () =>
          items.flatMap((item) =>
            item.kind !== "chunk" || item.chunk.text.length > LARGE_MARKDOWN_CHUNK_MAX_CHARS
              ? []
              : [{ index: item.index, fragments: pieceFragments(item) }],
          ),
      )
    : null;
  const saved = savedPositions.get(positionKey);
  const initialTarget =
    navigationSource === "history" && restoreScrollPosition?.kind === "chunked"
      ? { index: restoreScrollPosition.index, viewOffset: restoreScrollPosition.viewOffset }
      : anchorTarget !== null
        ? { index: anchorTarget.index, viewOffset: 0 }
        : navigationSource === "push"
          ? undefined
          : saved;
  // The list applies its initial index once, so wait for the target chunk to stream in.
  const awaitingTarget =
    props.loading && initialTarget !== undefined && initialTarget.index >= items.length;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes live virtualized reading position to the parent panel for history snapshots
  useEffect(() => {
    if (!scrollPositionReaderRef) return;
    scrollPositionReaderRef.current = () => {
      const list = listRef.current?.getState();
      if (!list) return null;
      return {
        kind: "chunked",
        index: list.start,
        viewOffset: list.positionAtIndex(list.start) - list.scroll,
      };
    };
    return () => {
      scrollPositionReaderRef.current = null;
    };
  }, [scrollPositionReaderRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- executes imperative virtualized scroll for fragment jumps and history restoration
  useEffect(() => {
    if (awaitingTarget) return;
    if (!navigationSource && !revealFragment && !restoreScrollPosition) return;
    const requestKey = JSON.stringify([
      positionKey,
      revealRequestId ?? 0,
      navigationSource ?? "",
      revealFragment ?? "",
      restoreScrollPosition ?? null,
    ]);
    if (handledNavigationRef.current === requestKey) return;

    if (navigationSource === "history" && restoreScrollPosition?.kind === "chunked") {
      if (props.loading && restoreScrollPosition.index >= items.length) return;
      handledNavigationRef.current = requestKey;
      const targetIndex = Math.min(restoreScrollPosition.index, Math.max(items.length - 1, 0));
      void listRef.current?.scrollToIndex({
        index: targetIndex,
        viewPosition: 0,
        viewOffset: restoreScrollPosition.viewOffset,
        animated: false,
      });
      return;
    }

    if (revealFragment) {
      const target = anchorTarget;
      if (props.loading && target === null) return;
      handledNavigationRef.current = requestKey;

      let cancelled = false;
      let frameId: number | null = null;
      const scrollToAnchorNode = (): boolean => {
        const container = containerRef.current;
        if (!container) return false;
        if (target !== null) {
          const chunkEl = container.querySelector<HTMLElement>(
            `[data-markdown-chunk-index="${target.index}"]`,
          );
          if (!chunkEl) return false;
          const heading =
            findMarkdownFragmentInContainer(chunkEl, target.id) ??
            findMarkdownFragmentInContainer(chunkEl, revealFragment);
          if (!heading) return false;
          heading.scrollIntoView({ block: "start" });
          return true;
        }
        const fallback = findMarkdownFragmentInContainer(container, revealFragment);
        if (!fallback) return false;
        fallback.scrollIntoView({ block: "start" });
        return true;
      };

      const retryFind = (remainingFrames: number) => {
        if (cancelled || remainingFrames <= 0) return;
        frameId = requestAnimationFrame(() => {
          frameId = null;
          if (cancelled) return;
          if (!scrollToAnchorNode()) {
            retryFind(remainingFrames - 1);
          }
        });
      };

      if (!scrollToAnchorNode()) {
        if (target !== null && listRef.current) {
          void listRef.current
            .scrollToIndex({
              index: Math.min(target.index, Math.max(items.length - 1, 0)),
              viewPosition: 0,
              animated: false,
            })
            .then(() => {
              if (!cancelled && !scrollToAnchorNode()) {
                retryFind(FRAGMENT_SCROLL_MAX_FRAMES);
              }
            });
        } else {
          retryFind(FRAGMENT_SCROLL_MAX_FRAMES);
        }
      }

      return () => {
        cancelled = true;
        if (frameId !== null) cancelAnimationFrame(frameId);
      };
    }

    if (navigationSource === "push") {
      handledNavigationRef.current = requestKey;
      void listRef.current?.scrollToOffset({ offset: 0, animated: false });
    }
  }, [
    awaitingTarget,
    anchorTarget,
    items.length,
    navigationSource,
    positionKey,
    props.loading,
    restoreScrollPosition,
    revealFragment,
    revealRequestId,
  ]);

  const spinner = (
    <div className="flex justify-center py-4">
      <Spinner size="md" tone="muted" />
    </div>
  );
  if (awaitingTarget) return spinner;

  // Mirrors what renderItem shows for the piece; links resolve as FileMarkdownPreview's do.
  const linkBase: LinkBase = {
    cwd: props.cwd,
    dir: fileMarkdownBaseDir(props.cwd, props.relativePath),
    homeDirectory,
    windowsDrivePaths,
  };
  const findText = (row: number) => {
    const item = items[row];
    const piece = item?.kind === "footnotes" ? props.footnotes : item?.chunk;
    if (!item || !piece) return "";
    let text = findTextByPiece.get(piece);
    if (text !== undefined) return text;
    if (item.kind === "footnotes") {
      text = renderedMarkdownText(item.section.text, math, linkBase, CHUNK_FOOTNOTES_ONLY);
    } else if (item.chunk.text.length > LARGE_MARKDOWN_CHUNK_MAX_CHARS) {
      text = item.chunk.text;
    } else {
      const prepared = prepareMarkdownChunk(
        item.chunk.text,
        item.index,
        props.definitions,
        props.footnotes,
      );
      text = renderedMarkdownText(
        maskMarkdownFrontmatter(prepared.text),
        math,
        linkBase,
        chunkExtensions(prepared.footnotesMode),
      );
    }
    findTextByPiece.set(piece, text);
    return text;
  };

  const handleFragmentClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest<HTMLAnchorElement>('a[href^="#"]');
    if (!anchor) return;
    const href = anchor.getAttribute("href");
    if (!href) return;
    const container = containerRef.current;
    if (!container) return;

    const ids = chunkedMarkdownFragmentIds(href, Boolean(props.footnotes));
    if (!ids.id) return;

    // The clicked piece first: without shared footnotes each piece keeps its own section.
    // Heading ids restart per piece, so a heading found here may not be the one the link names.
    const piece = anchor.closest<HTMLElement>(".chat-markdown");
    // Mounted ids match the link as written, so an authored `id="fn-2"` wins over footnote routing.
    const local =
      (piece && findScopedFragmentTarget(piece, ids.decodedId)) ??
      findScopedFragmentTarget(container, ids.decodedId);
    if (local && !HEADING_TAG.test(local.tagName.toLowerCase())) {
      event.preventDefault();
      event.stopPropagation();
      local.scrollIntoView({ block: "start" });
      return;
    }

    const destination = findFragmentDestination(ids, props.footnotes, footnotesItemIndex, () =>
      items.flatMap((item) =>
        item.kind !== "chunk" || item.chunk.text.length > LARGE_MARKDOWN_CHUNK_MAX_CHARS
          ? []
          : [{ index: item.index, fragments: pieceFragments(item) }],
      ),
    );
    if (destination === null) {
      if (!local) return;
      event.preventDefault();
      event.stopPropagation();
      local.scrollIntoView({ block: "start" });
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const { index, id } = destination;
    const findMounted = () => {
      const row = containerRef.current?.querySelector<HTMLElement>(
        `[data-markdown-find-row="${index}"]`,
      );
      return row ? findScopedFragmentTarget(row, id) : null;
    };
    const mounted = findMounted();
    if (mounted) {
      mounted.scrollIntoView({ block: "start" });
      return;
    }
    void listRef.current
      ?.scrollToIndex({ index, viewPosition: 0, animated: false })
      .then(() => findMounted()?.scrollIntoView({ block: "start" }));
  };

  const visibleDraft = draft?.positionKey === positionKey ? draft : null;
  const handleOpenDraft = (selection: MarkdownCommentSelection) => {
    setDraft({
      ...selection,
      id: nextFileCommentId(),
      positionKey,
    });
  };
  const handleCancelDraft = () => setDraft(null);
  const buildDraftReviewComment = (text: string) => {
    if (!visibleDraft) return null;
    return buildMarkdownReviewComment({
      draft: visibleDraft,
      relativePath: props.relativePath,
      fullText,
      text,
    });
  };
  const handleSaveDraft = (text: string) => {
    const comment = buildDraftReviewComment(text);
    if (!comment || !commenting) return false;
    addReviewComment(commenting.composerDraftTarget, comment);
    return true;
  };
  const handleSaveAndSendDraft = (text: string) => {
    const comment = buildDraftReviewComment(text);
    if (!comment || !commenting?.onSendReviewComment) return false;
    commenting.onSendReviewComment(comment);
    return true;
  };
  const handleDeleteComment = (commentId: string) => {
    if (!commenting) return;
    removeReviewComment(commenting.composerDraftTarget, commentId);
  };

  // Rows re-render only when this changes; a new workspace revision re-mints their images.
  const extraData = `${props.workspaceMutationId ?? ""}\0${
    props.footnotes
      ? `${props.definitions}\0${props.footnotes.stubs}\0${props.footnotes.definitions}\0${props.footnotes.chunkRefs.map((refs) => refs.join(",")).join("|")}`
      : props.definitions
  }\0${fileComments.map((c) => `${c.id}:${c.startIndex}-${c.endIndex}:${c.text}`).join("|")}`;

  const list = (
    <div
      ref={(node) => {
        containerRef.current = node;
        setContainer(node);
        if (!node) return;
        // Native Select All selects the whole page, so the copy event fires outside the preview.
        const { ownerDocument } = node;
        const copyWholeFile = (event: ClipboardEvent) =>
          copyEnclosedMarkdown(event, node, joinMarkdownChunks(chunks));
        ownerDocument.addEventListener("copy", copyWholeFile);
        return () => ownerDocument.removeEventListener("copy", copyWholeFile);
      }}
      className="flex min-h-0 flex-1 flex-col"
      onClickCapture={handleFragmentClickCapture}
      onKeyDown={selectRenderedContentOnSelectAll}
    >
      <LegendList<ChunkItem>
        // The panel keeps this mounted across threads; the initial index only applies on mount.
        key={positionKey}
        ref={listRef}
        data={items}
        {...(initialTarget && {
          initialScrollIndex: {
            index: Math.min(initialTarget.index, Math.max(items.length - 1, 0)),
            viewOffset: initialTarget.viewOffset,
          },
        })}
        onScroll={() => {
          const list = listRef.current?.getState();
          if (!list) return;
          savedPositions.set(positionKey, {
            index: list.start,
            viewOffset: list.positionAtIndex(list.start) - list.scroll,
          });
        }}
        extraData={extraData}
        {...(selectedRows && { alwaysRender: { indices: selectedRows } })}
        keyExtractor={(item) => (item.kind === "footnotes" ? "footnotes" : String(item.index))}
        estimatedItemSize={(lines / Math.max(items.length, 1)) * ESTIMATED_LINE_PX}
        drawDistance={800}
        recycleItems={false}
        // Keyboard scrolling only moves the focused element, and clicks keep Select All inside
        // the preview; F6 and opening the file (from the tree too) land here.
        tabIndex={-1}
        aria-keyshortcuts="Space Shift+Space"
        data-workspace-focus-default
        data-file-content-focus
        className="h-full scrollbar-gutter-both outline-none"
        contentContainerClassName="py-5"
        ListFooterComponent={props.loading ? spinner : null}
        renderItem={({ item }) => {
          if (item.kind === "footnotes") {
            return (
              <div className="pb-5" data-markdown-find-row={item.index}>
                <FileMarkdownPreview
                  text={item.section.text}
                  cwd={props.cwd}
                  relativePath={props.relativePath}
                  threadRef={props.threadRef}
                  workspaceMutationId={props.workspaceMutationId}
                  className="mx-auto max-w-4xl px-6"
                  documentNavigation={documentNavigation}
                  extensions={CHUNK_FOOTNOTES_ONLY}
                  onTaskListChange={
                    onTaskListChange &&
                    ((input) => {
                      const markerOffset = item.section.fileOffset(input.markerOffset);
                      if (markerOffset !== null) {
                        onTaskListChange({ markerOffset, checked: input.checked });
                      }
                    })
                  }
                />
              </div>
            );
          }
          const isLastChunk = item.index === chunks.length - 1;
          const chunkComments = fileComments.filter((comment) => {
            const anchorLine = Math.max(1, comment.endIndex + 1);
            return (
              (anchorLine >= item.startLine && anchorLine <= item.endLine) ||
              (isLastChunk && anchorLine > item.endLine)
            );
          });
          return (
            <ChunkedMarkdownRow
              item={item}
              cwd={props.cwd}
              relativePath={props.relativePath}
              threadRef={props.threadRef}
              workspaceMutationId={props.workspaceMutationId}
              documentNavigation={documentNavigation}
              commenting={commenting}
              chunkComments={chunkComments}
              onTaskListChange={onTaskListChange}
              onDeleteComment={handleDeleteComment}
            />
          );
        }}
      />
      {commenting ? (
        <MarkdownSelectionCommentLayer
          containerRef={containerRef}
          chunks={selectionChunks}
          disabled={visibleDraft !== null}
          onOpenDraft={handleOpenDraft}
        />
      ) : null}
      {commenting && visibleDraft ? (
        <MarkdownCommentPopover
          key={visibleDraft.id}
          commenting={commenting}
          relativePath={props.relativePath}
          draftId={visibleDraft.id}
          sourceAnchor={visibleDraft.sourceAnchor}
          onSave={handleSaveDraft}
          {...(commenting.onSendReviewComment ? { onSaveAndSend: handleSaveAndSendDraft } : {})}
          onClose={handleCancelDraft}
        />
      ) : null}
    </div>
  );

  return (
    <RenderedMarkdownFind
      fileKey={positionKey}
      content={chunks}
      rowCount={items.length}
      rowText={findText}
      loading={props.loading === true}
      showRow={(row) =>
        listRef.current?.scrollToIndex({ index: row, viewPosition: 0, animated: false })
      }
    >
      {list}
    </RenderedMarkdownFind>
  );
}
