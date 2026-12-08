import { useGT, useMessages } from "gt-react";
import { MessageSquarePlusIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

import { Button } from "~/components/ui/button";
import {
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
} from "~/lib/selectionActions";

import { formatFileCommentRange } from "./fileCommentAnnotations";

export interface CodeLineSelection {
  readonly startLine: number;
  readonly endLine: number;
}

function rowOf(node: Node): HTMLElement | null {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest<HTMLElement>("[data-line]") ?? null;
}

function getComposedSelectionInShadowRoot(shadowRoot: ShadowRoot): {
  readonly range: StaticRange;
  readonly liveRange: Range | null;
} | null {
  const selection = document.getSelection();
  if (!selection) return null;
  let staticRange: StaticRange | undefined;
  try {
    staticRange = selection.getComposedRanges({ shadowRoots: [shadowRoot] })[0];
  } catch {
    return null;
  }
  if (!staticRange || staticRange.collapsed) return null;
  if (
    !shadowRoot.contains(staticRange.startContainer) ||
    !shadowRoot.contains(staticRange.endContainer)
  ) {
    return null;
  }
  try {
    const liveRange = document.createRange();
    liveRange.setStart(staticRange.startContainer, staticRange.startOffset);
    liveRange.setEnd(staticRange.endContainer, staticRange.endOffset);
    return { range: staticRange, liveRange };
  } catch {
    return { range: staticRange, liveRange: null };
  }
}

/** Reads a non-collapsed text selection inside a Pierre `<diffs-container>` shadow root. */
export function resolveShadowDomCodeSelection(surface: HTMLElement): {
  readonly lines: CodeLineSelection;
  readonly rect: DOMRect | null;
} | null {
  const shadowRoot = surface.querySelector("diffs-container")?.shadowRoot;
  if (!shadowRoot) return null;
  const composed = getComposedSelectionInShadowRoot(shadowRoot);
  if (!composed) return null;
  const startRow = rowOf(composed.range.startContainer);
  const endRow = rowOf(composed.range.endContainer);
  if (!startRow && !endRow) return null;
  const startLineNum = Number((startRow ?? endRow)?.dataset.line);
  let endLineNum = Number((endRow ?? startRow)?.dataset.line);
  if (!Number.isFinite(startLineNum) || !Number.isFinite(endLineNum)) return null;
  if (endLineNum > startLineNum && endRow && composed.range.endOffset === 0) {
    // Dragging to column 0 of the next line should not pull in that trailing line.
    const prefix = document.createRange();
    prefix.setStart(endRow, 0);
    prefix.setEnd(composed.range.endContainer, composed.range.endOffset);
    if (prefix.toString().length === 0) {
      endLineNum -= 1;
    }
  }
  const startLine = Math.max(1, Math.min(startLineNum, endLineNum));
  const endLine = Math.max(startLine, Math.max(startLineNum, endLineNum));
  const rects = composed.liveRange?.getClientRects();
  const rect =
    rects && rects.length > 0
      ? (rects.item(rects.length - 1) ?? null)
      : (composed.liveRange?.getBoundingClientRect() ?? null);
  return {
    lines: { startLine, endLine },
    rect,
  };
}

function rectForLineInShadowRoot(surface: HTMLElement, lineNumber: number): DOMRect | null {
  const shadowRoot = surface.querySelector("diffs-container")?.shadowRoot;
  if (!shadowRoot) return null;
  const row = shadowRoot.querySelector<HTMLElement>(`[data-line="${lineNumber}"]`);
  return row?.getBoundingClientRect() ?? null;
}

/**
 * Floating action button shown after selecting code text in a file preview, allowing the user
 * to open an inline range comment covering the selected lines without blocking copy/paste.
 */
export function CodeSelectionCommentToolbar({
  surfaceRef,
  disabled = false,
  getSelection,
  onComment,
}: {
  readonly surfaceRef: RefObject<HTMLElement | null>;
  readonly disabled?: boolean;
  readonly getSelection: () => CodeLineSelection | null;
  readonly onComment: (range: CodeLineSelection) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [floating, setFloating] = useState<{
    readonly lines: CodeLineSelection;
    readonly placement: Pick<
      Parameters<typeof resolveSelectionToolbarPosition>[0],
      "bounds" | "selection" | "anchorLeft"
    >;
  } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const getSelectionRef = useRef(getSelection);
  getSelectionRef.current = getSelection;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clamps the floating button inside the viewport before paint
  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (!button || !floating) return;
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    button.style.left = "0px";
    button.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds: floating.placement.bounds, viewport })}px`;
    const position = resolveSelectionToolbarPosition({
      ...floating.placement,
      size: { width: button.offsetWidth, height: button.offsetHeight },
      viewport,
    });
    button.style.left = `${position.x}px`;
    button.style.top = `${position.y}px`;
  }, [floating]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes code text selections inside the file surface
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || disabled) {
      setFloating(null);
      return;
    }
    const clear = () => setFloating(null);
    const update = () => {
      const explicit = getSelectionRef.current();
      const shadowResolved = resolveShadowDomCodeSelection(surface);
      const lines = explicit ?? shadowResolved?.lines ?? null;
      if (!lines) {
        clear();
        return;
      }
      const surfaceRect = surface.getBoundingClientRect();
      const selectionRect =
        shadowResolved?.rect ?? rectForLineInShadowRoot(surface, lines.endLine);
      if (selectionRect && !isSelectionRectVisible(selectionRect, [surfaceRect])) {
        clear();
        return;
      }
      const anchorRect = selectionRect ?? surfaceRect;
      setFloating({
        lines,
        placement: {
          bounds: surfaceRect,
          selection: { top: anchorRect.top, bottom: anchorRect.bottom },
          anchorLeft: anchorRect.left,
        },
      });
    };
    const actions = observeSelectionActions({
      element: surface,
      getActionElement: () => buttonRef.current,
      restoreAfterScroll: false,
      immediateMultiClick: true,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    const onPointerDownCapture = (event: PointerEvent) => {
      const path = event.composedPath();
      const hitsGutterOrAnnotation = path.some(
        (node) =>
          node instanceof Element &&
          (node.hasAttribute("data-column-number") ||
            node.hasAttribute("data-diff-comment-annotation") ||
            node.hasAttribute("data-search-panel")),
      );
      if (hitsGutterOrAnnotation) {
        actions.cancel();
        clear();
      }
    };
    surface.addEventListener("pointerdown", onPointerDownCapture, true);
    document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      surface.removeEventListener("pointerdown", onPointerDownCapture, true);
      document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [disabled, surfaceRef]);

  if (!floating || disabled) return null;
  const rangeText = formatFileCommentRange(floating.lines.startLine, floating.lines.endLine, messages);
  const triggerComment = () => {
    const target = floating.lines;
    actionsRef.current?.cancel();
    setFloating(null);
    window.getSelection()?.removeAllRanges();
    onComment(target);
  };

  return createPortal(
    <Button
      ref={buttonRef}
      type="button"
      size="xs"
      variant="glass"
      data-code-selection-comment-button
      aria-label={gt("Comment on {range}", { range: rangeText })}
      className="fixed z-50 max-w-[calc(100vw-1rem)]"
      style={{ left: floating.placement.anchorLeft, top: floating.placement.selection.top }}
      onPointerDown={(event) => event.preventDefault()}
      onClick={triggerComment}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          actionsRef.current?.cancel();
          setFloating(null);
        }
      }}
    >
      <MessageSquarePlusIcon aria-hidden="true" className="size-3.5" />
      <span>{gt("Comment {range}", { range: rangeText })}</span>
    </Button>,
    document.body,
  );
}
