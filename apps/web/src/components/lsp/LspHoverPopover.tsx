import { T } from "gt-react";
import { ArrowUpRightIcon, ListTreeIcon } from "lucide-react";
import { createPortal } from "react-dom";

import { Button } from "~/components/ui/button";
import { usePortalContainer } from "~/components/ui/portal-container";
import { useOwnerWindow } from "~/lib/ownerWindow";

interface HoverBlock {
  readonly id: string;
  readonly kind: "code" | "text" | "divider";
  readonly content: string;
}

function parseHoverMarkdown(markdown: string): ReadonlyArray<HoverBlock> {
  const blocks: Array<HoverBlock> = [];
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let inFence = false;
  let buffer: Array<string> = [];
  let blockStartLine = 0;

  const flush = (kind: "code" | "text", endLine: number) => {
    const content = buffer.join("\n").trim();
    if (content.length > 0) {
      blocks.push({ id: `${kind}:${blockStartLine}:${endLine}`, kind, content });
    }
    buffer = [];
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx]!;
    if (line.trimStart().startsWith("```")) {
      if (inFence) {
        flush("code", lineIdx);
        inFence = false;
      } else {
        flush("text", lineIdx);
        inFence = true;
      }
      blockStartLine = lineIdx + 1;
      continue;
    }
    if (!inFence && line.trim() === "---") {
      flush("text", lineIdx);
      blocks.push({ id: `divider:${lineIdx}`, kind: "divider", content: "" });
      blockStartLine = lineIdx + 1;
      continue;
    }
    buffer.push(line);
  }
  flush(inFence ? "code" : "text", lines.length);
  return blocks;
}

const MAX_POPOVER_WIDTH = 460;
const ESTIMATED_POPOVER_HEIGHT = 220;
const VIEWPORT_PADDING = 12;

export interface LspHoverPopoverProps {
  readonly markdown: string;
  readonly truncated?: boolean;
  readonly anchorRect: DOMRect;
  readonly canNavigate: boolean;
  readonly onGoToDefinition: () => void;
  readonly onFindReferences: () => void;
  readonly onMouseEnter: () => void;
  readonly onMouseLeave: () => void;
}

export function LspHoverPopover(props: LspHoverPopoverProps) {
  const portalContainer = usePortalContainer();
  const ownerWindow = useOwnerWindow();
  const viewportWidth = ownerWindow.innerWidth;
  const viewportHeight = ownerWindow.innerHeight;

  const left = Math.max(
    VIEWPORT_PADDING,
    Math.min(props.anchorRect.left, viewportWidth - MAX_POPOVER_WIDTH - VIEWPORT_PADDING),
  );
  const placeAbove =
    props.anchorRect.bottom + ESTIMATED_POPOVER_HEIGHT + VIEWPORT_PADDING > viewportHeight &&
    props.anchorRect.top > ESTIMATED_POPOVER_HEIGHT / 2;
  const top = placeAbove
    ? Math.max(VIEWPORT_PADDING, props.anchorRect.top - 8)
    : Math.min(viewportHeight - VIEWPORT_PADDING, props.anchorRect.bottom + 6);

  const blocks = parseHoverMarkdown(props.markdown);
  const target = portalContainer ?? ownerWindow.document.body;

  return createPortal(
    <div
      role="tooltip"
      data-lsp-hover-popover
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
      style={{
        left,
        top,
        transform: placeAbove ? "translateY(-100%)" : undefined,
      }}
      className="fixed z-50 w-max max-w-[460px] rounded-md border border-border bg-popover text-popover-foreground shadow-md"
    >
      <div className="max-h-64 space-y-2 overflow-auto px-3 py-2 text-xs">
        {blocks.map((block) => {
          if (block.kind === "divider") {
            return <hr key={block.id} className="border-border/70" />;
          }
          if (block.kind === "code") {
            return (
              <pre
                key={block.id}
                className="overflow-x-auto whitespace-pre-wrap break-words rounded bg-muted/60 px-2 py-1.5 font-mono text-2xs leading-relaxed text-foreground"
              >
                {block.content}
              </pre>
            );
          }
          return (
            <p
              key={block.id}
              className="whitespace-pre-wrap break-words leading-relaxed text-muted-foreground"
            >
              {block.content}
            </p>
          );
        })}
        {props.truncated ? (
          <p className="text-2xs text-muted-foreground">
            <T>Hover content truncated.</T>
          </p>
        ) : null}
      </div>
      {props.canNavigate ? (
        <div className="flex items-center gap-1 border-t border-border/70 px-2 py-1">
          <Button type="button" variant="ghost" size="xs" onClick={props.onGoToDefinition}>
            <ArrowUpRightIcon className="size-3" />
            <T>Definition</T>
          </Button>
          <Button type="button" variant="ghost" size="xs" onClick={props.onFindReferences}>
            <ListTreeIcon className="size-3" />
            <T>References</T>
          </Button>
        </div>
      ) : null}
    </div>,
    target,
  );
}
