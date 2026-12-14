import { T, useGT } from "gt-react";
import { ChevronDownIcon, ListTreeIcon } from "lucide-react";
import {
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TimelineRowCtx } from "./timelineRowContext";
import {
  buildMessageOutlineTree,
  collectMarkdownOutlineHeadings,
  MESSAGE_OUTLINE_MIN_HEIGHT_RATIO,
  mutationAffectsHeadings,
  outlineEntriesEqual,
  resolveActiveOutlineHeadingIndex,
  resolveHeadingScrollOffset,
  shouldShowMessageOutline,
  type MessageOutlineEntry,
  type MessageOutlineTreeNode,
} from "./messageOutline.logic";

const OUTLINE_ITEM_INDENT_CLASS = [
  "ps-2.5",
  "ps-5",
  "ps-7.5",
  "ps-10",
  "ps-12.5",
  "ps-15",
] as const;

function indentClassForDepth(depth: number): string {
  const clamped = Math.max(0, Math.min(OUTLINE_ITEM_INDENT_CLASS.length - 1, depth));
  return OUTLINE_ITEM_INDENT_CLASS[clamped] ?? "ps-2.5";
}

function focusHeadingElement(element: HTMLElement): void {
  if (!element.isConnected) return;
  if (!element.hasAttribute("tabindex")) {
    element.tabIndex = -1;
    element.addEventListener(
      "blur",
      () => {
        element.removeAttribute("tabindex");
      },
      { once: true },
    );
  }
  element.focus({ preventScroll: true });
}

function OutlineTreeItemButton({
  item,
  isActive,
  onSelect,
}: {
  readonly item: MessageOutlineEntry;
  readonly isActive: boolean;
  readonly onSelect: (index: number, fromKeyboard: boolean) => void;
}) {
  const labelRef = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);

  const checkTruncated = () => {
    const label = labelRef.current;
    if (!label) return;
    const next = label.scrollWidth > label.clientWidth + 1;
    setTruncated((current) => (current === next ? current : next));
  };

  return (
    <SharedTooltipTrigger
      side="left"
      label={item.label}
      disabled={!truncated}
      render={
        <button
          type="button"
          data-outline-item-index={item.index}
          aria-current={isActive ? "location" : undefined}
          dir={textDirection(item.label)}
          onMouseEnter={checkTruncated}
          onFocus={checkTruncated}
          onClick={(event) => {
            onSelect(item.index, event.detail === 0);
          }}
          className={cn(
            "group/outline-item relative flex w-full cursor-pointer items-center rounded-md py-1.5 pe-2.5 text-left text-xs leading-snug transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
            indentClassForDepth(item.depth),
            item.depth === 0 && "font-medium",
            isActive
              ? "bg-accent/75 font-medium text-foreground before:absolute before:inset-y-1.5 before:start-0.5 before:w-0.5 before:rounded-full before:bg-foreground/80"
              : "text-muted-foreground hover:bg-accent/45 hover:text-foreground",
          )}
        />
      }
    >
      <span ref={labelRef} className="min-w-0 flex-1 truncate">
        {item.label}
      </span>
    </SharedTooltipTrigger>
  );
}

function OutlineTreeList({
  nodes,
  activeHeadingIndex,
  onSelect,
}: {
  readonly nodes: ReadonlyArray<MessageOutlineTreeNode<MessageOutlineEntry>>;
  readonly activeHeadingIndex: number;
  readonly onSelect: (index: number, fromKeyboard: boolean) => void;
}) {
  return (
    <ul className="m-0 list-none p-0">
      {nodes.map((node) => {
        const { item, children } = node;
        const isActive = item.index === activeHeadingIndex;
        return (
          <li key={item.id} className="m-0 p-0">
            <OutlineTreeItemButton item={item} isActive={isActive} onSelect={onSelect} />
            {children.length > 0 ? (
              <OutlineTreeList
                nodes={children}
                activeHeadingIndex={activeHeadingIndex}
                onSelect={onSelect}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function OutlineTreeNav({
  headings,
  activeHeadingIndex,
  onSelect,
  onEscape,
}: {
  readonly headings: ReadonlyArray<MessageOutlineEntry>;
  readonly activeHeadingIndex: number;
  readonly onSelect: (index: number, fromKeyboard: boolean) => void;
  readonly onEscape: () => void;
}) {
  const gt = useGT();
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const tree = buildMessageOutlineTree(headings);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- brings the active section item into view inside the popover's own scroll area when opened
  useLayoutEffect(() => {
    const container = scrollAreaRef.current;
    if (!container || activeHeadingIndex < 0) return;
    const activeButton = container.querySelector<HTMLElement>(
      `[data-outline-item-index="${activeHeadingIndex}"]`,
    );
    if (!activeButton) return;
    const containerRect = container.getBoundingClientRect();
    const buttonRect = activeButton.getBoundingClientRect();
    if (buttonRect.top < containerRect.top) {
      container.scrollTop -= containerRect.top - buttonRect.top + 8;
    } else if (buttonRect.bottom > containerRect.bottom) {
      container.scrollTop += buttonRect.bottom - containerRect.bottom + 8;
    }
  }, [activeHeadingIndex]);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
      return;
    }
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    const container = scrollAreaRef.current;
    if (!container) return;
    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>("[data-outline-item-index]"),
    );
    if (buttons.length === 0) return;
    const currentIndex = buttons.indexOf(
      container.ownerDocument.activeElement as HTMLButtonElement,
    );
    let nextIndex = 0;
    if (event.key === "ArrowDown") {
      nextIndex = currentIndex < 0 ? 0 : Math.min(buttons.length - 1, currentIndex + 1);
    } else if (event.key === "ArrowUp") {
      nextIndex = currentIndex < 0 ? buttons.length - 1 : Math.max(0, currentIndex - 1);
    } else if (event.key === "End") {
      nextIndex = buttons.length - 1;
    }
    event.preventDefault();
    buttons[nextIndex]?.focus();
  };

  return (
    <nav
      aria-label={gt`Table of contents`}
      data-thread-find-ignore
      data-scroll-anchor-ignore
      data-testid="message-outline-nav"
      onKeyDown={handleKeyDown}
      className="flex max-h-[min(24rem,calc(var(--available-height,24rem)-0.5rem))] flex-col select-none"
    >
      <div className="flex items-center justify-between border-b border-border/50 px-3 py-2">
        <span className="text-xs font-medium text-muted-foreground">
          <T>Contents</T>
        </span>
        <span className="text-2xs tabular-nums text-muted-foreground/70">{headings.length}</span>
      </div>
      <div ref={scrollAreaRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        <OutlineTreeList nodes={tree} activeHeadingIndex={activeHeadingIndex} onSelect={onSelect} />
      </div>
    </nav>
  );
}

export function AssistantMessageOutline({
  containerRef,
  isStreaming = false,
  streamingTrailingNewline = false,
}: {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly isStreaming?: boolean;
  readonly streamingTrailingNewline?: boolean;
}) {
  const { listRef, onOutlineNavigate } = use(TimelineRowCtx);
  const gt = useGT();
  const trigger = useRef<HTMLButtonElement>(null);
  const [headings, setHeadings] = useState<ReadonlyArray<MessageOutlineEntry>>([]);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const textEndsWithNewline = !isStreaming || streamingTrailingNewline;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- track rendered heading nodes as streamed blocks settle or details expand
  useEffect(() => {
    const row = containerRef.current;
    const root = row?.querySelector<HTMLElement>(".chat-markdown");
    const viewport = row?.closest<HTMLElement>(".messages-timeline-scroll");
    if (!root || !viewport) return;
    const view = root.ownerDocument.defaultView ?? window;
    let frame: number | undefined;
    let observing: boolean | undefined;
    let headingsChanged = true;
    const mutations = new MutationObserver((records) => {
      if (mutationAffectsHeadings(records)) {
        headingsChanged = true;
        schedule();
      }
    });
    const update = () => {
      frame = undefined;
      const messageHeight = root.offsetHeight;
      const viewportHeight = viewport.clientHeight;
      const eligible =
        viewportHeight > 0 && messageHeight > viewportHeight * MESSAGE_OUTLINE_MIN_HEIGHT_RATIO;
      if (eligible === observing && !headingsChanged) return;
      headingsChanged = false;
      if (eligible !== observing) {
        observing = eligible;
        if (eligible) {
          mutations.observe(root, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ["open"],
          });
        } else {
          mutations.disconnect();
        }
      }
      const items = eligible
        ? collectMarkdownOutlineHeadings(root, { isStreaming, textEndsWithNewline })
        : [];
      const visible = shouldShowMessageOutline({
        headingCount: items.length,
        messageHeight,
        viewportHeight,
      });
      if (!visible) setOpen(false);
      const next = visible ? items : [];
      setHeadings((current) => (outlineEntriesEqual(current, next) ? current : next));
    };
    function schedule() {
      frame ??= view.requestAnimationFrame(update);
    }
    update();
    const stop = observeResize([root, viewport], schedule);
    return () => {
      stop();
      mutations.disconnect();
      if (frame !== undefined) view.cancelAnimationFrame(frame);
    };
  }, [containerRef, isStreaming, textEndsWithNewline]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measure section offsets on layout changes and track the section under the sticky trigger
  useLayoutEffect(() => {
    const button = trigger.current;
    const row = containerRef.current;
    const viewport = row?.closest<HTMLElement>(".messages-timeline-scroll");
    if (!button || !row || !viewport) return;
    let tops: number[] = [];
    let inset = 0;
    const update = () => {
      const rect = row.getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();
      if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) {
        setOpen(false);
        return;
      }
      const y = bounds.top + inset - rect.top;
      const index =
        y <= 0
          ? -1
          : resolveActiveOutlineHeadingIndex({
              headingTops: tops,
              scrollPosition: y + button.offsetHeight + 10,
              atBottom: viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 2,
              lastHeadingVisible: rect.top + tops[tops.length - 1]! < bounds.bottom,
            });
      setActiveIndex(index);
    };
    const measure = () => {
      inset = Number.parseFloat(getComputedStyle(button).top) || 0;
      const top = row.getBoundingClientRect().top;
      tops = headings.map((item) => item.element.getBoundingClientRect().top - top);
      update();
    };
    measure();
    const stop = observeResize([row, viewport, button], measure);
    viewport.addEventListener("scroll", update, { passive: true });
    return () => {
      stop();
      viewport.removeEventListener("scroll", update);
    };
  }, [containerRef, headings]);

  if (!headings.length) return null;
  const current = headings[activeIndex];
  const parent =
    current && current.depth > 0
      ? headings.slice(0, activeIndex).findLast((item) => item.depth < current.depth)
      : undefined;
  const select = (index: number, fromKeyboard: boolean) => {
    setOpen(false);
    const heading = headings[index]?.element;
    const button = trigger.current;
    const list = listRef.current;
    const viewport = list?.getScrollableNode();
    if (!heading?.isConnected || !button || !list || !viewport) return;
    onOutlineNavigate?.();
    const inset = Number.parseFloat(getComputedStyle(button).top) || 0;
    const offset = resolveHeadingScrollOffset({
      scrollTop: viewport.scrollTop,
      scrollHeight: viewport.scrollHeight,
      clientHeight: viewport.clientHeight,
      scrollViewportTop: viewport.getBoundingClientRect().top,
      headingTop: heading.getBoundingClientRect().top,
      topOffset: inset + button.offsetHeight + 8,
    });
    if (fromKeyboard) focusHeadingElement(heading);
    void list.scrollToOffset({ offset, animated: false });
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            ref={trigger}
            type="button"
            data-testid="message-outline-button"
            data-thread-find-ignore
            data-scroll-anchor-ignore
            aria-label={
              current ? gt`Table of contents: ${{ section: current.label }}` : gt`Table of contents`
            }
            className={cn(
              "sticky top-0 z-10 flex h-8 max-w-full cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [.topbar-scroll-fade_&]:top-(--workspace-titlebar-scroll-fade-height)",
              current
                ? "w-full border-b border-border/50 bg-background [.topbar-scroll-fade_&]:before:absolute [.topbar-scroll-fade_&]:before:inset-x-0 [.topbar-scroll-fade_&]:before:bottom-full [.topbar-scroll-fade_&]:before:h-(--workspace-titlebar-scroll-fade-height) [.topbar-scroll-fade_&]:before:bg-background"
                : "ms-auto",
            )}
          />
        }
      >
        <ListTreeIcon className="size-3.5 shrink-0" />
        {current ? (
          <>
            {parent && (
              <>
                <span className="max-w-[40%] truncate" dir="auto">
                  {parent.label}
                </span>
                <span aria-hidden="true" className="opacity-50">
                  /
                </span>
              </>
            )}
            <span className="truncate font-medium text-foreground" dir="auto">
              {current.label}
            </span>
          </>
        ) : (
          <T>Contents</T>
        )}
        <ChevronDownIcon className="ms-auto size-3.5 shrink-0" />
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align={current ? "start" : "end"}
        sideOffset={4}
        width="sm"
        padding="none"
        touchBackdrop
        finalFocus={false}
      >
        <OutlineTreeNav
          headings={headings}
          activeHeadingIndex={activeIndex}
          onSelect={select}
          onEscape={() => {
            setOpen(false);
            trigger.current?.focus({ preventScroll: true });
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}
