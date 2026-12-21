import type { LspLocation, LspNavigateKind } from "@t3tools/contracts";
import { plural, part, T, useGT } from "gt-react";
import { ArrowUpRightIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupInput } from "~/components/ui/input-group";
import { usePortalContainer } from "~/components/ui/portal-container";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";

export interface LspLocationsPopoverProps {
  readonly kind: LspNavigateKind;
  readonly symbolName: string;
  readonly locations: ReadonlyArray<LspLocation>;
  readonly truncated: boolean;
  readonly anchorRect: DOMRect;
  readonly onSelect: (location: LspLocation) => void;
  readonly onClose: () => void;
}

const POPOVER_WIDTH = 520;
const POPOVER_HEIGHT = 340;
const VIEWPORT_PADDING = 14;

export function LspLocationsPopover(props: LspLocationsPopoverProps) {
  const gt = useGT();
  const portalContainer = usePortalContainer();
  const ownerWindow = useOwnerWindow();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const normalizedQuery = query.trim().toLowerCase();
  const filtered =
    normalizedQuery.length === 0
      ? props.locations
      : props.locations.filter(
          (location) =>
            location.path.toLowerCase().includes(normalizedQuery) ||
            (location.previewLine?.toLowerCase().includes(normalizedQuery) ?? false),
        );
  const clampedIndex = filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to owner-window keyboard and outside-click dismissal
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
        return;
      }
      if (event.key === "ArrowDown" && filtered.length > 0) {
        event.preventDefault();
        setActiveIndex((current) => (current + 1) % filtered.length);
        return;
      }
      if (event.key === "ArrowUp" && filtered.length > 0) {
        event.preventDefault();
        setActiveIndex((current) => (current - 1 + filtered.length) % filtered.length);
        return;
      }
      if (event.key === "Enter" && filtered[clampedIndex]) {
        event.preventDefault();
        props.onSelect(filtered[clampedIndex]);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-lsp-locations-popover]")) {
        return;
      }
      props.onClose();
    };
    ownerWindow.addEventListener("keydown", onKeyDown, true);
    ownerWindow.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      ownerWindow.removeEventListener("keydown", onKeyDown, true);
      ownerWindow.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [clampedIndex, filtered, ownerWindow, props]);

  const viewportWidth = ownerWindow.innerWidth;
  const viewportHeight = ownerWindow.innerHeight;
  const left = Math.max(
    VIEWPORT_PADDING,
    Math.min(props.anchorRect.left, viewportWidth - POPOVER_WIDTH - VIEWPORT_PADDING),
  );
  const top = Math.max(
    VIEWPORT_PADDING,
    Math.min(props.anchorRect.bottom + 8, viewportHeight - POPOVER_HEIGHT - VIEWPORT_PADDING),
  );

  const count = props.locations.length;
  const title =
    props.kind === "references"
      ? gt`References to ${{ symbol: props.symbolName }} (${plural(
          { count },
          { one: part`${{ count }} match`, other: part`${{ count }} matches` },
        )})`
      : props.kind === "typeDefinition"
        ? gt`Type definitions for ${{ symbol: props.symbolName }}`
        : props.kind === "implementation"
          ? gt`Implementations of ${{ symbol: props.symbolName }}`
          : gt`Definitions of ${{ symbol: props.symbolName }}`;

  const target = portalContainer ?? ownerWindow.document.body;

  return createPortal(
    <div
      role="dialog"
      aria-label={title}
      data-lsp-locations-popover
      style={{ left, top }}
      className="fixed z-50 flex max-h-[340px] w-[min(520px,calc(100vw-28px))] flex-col rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/80 px-3 py-2">
        <span className="min-w-0 truncate text-xs font-medium text-foreground">{title}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Close locations`}
          onClick={props.onClose}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
      {props.locations.length > 5 ? (
        <div className="border-b border-border/60 px-2 py-1.5">
          <InputGroup variant="ghost" className="h-7">
            <InputGroupInput
              type="text"
              size="sm"
              autoFocus
              value={query}
              placeholder={gt`Filter locations`}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
            />
          </InputGroup>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto p-1">
        {filtered.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            <T>No matching locations.</T>
          </div>
        ) : (
          filtered.map((location, index) => {
            const line = location.range.start.line + 1;
            const isSelected = index === clampedIndex;
            return (
              <button
                key={`${location.path}:${location.range.start.line}:${location.range.start.character}`}
                type="button"
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => props.onSelect(location)}
                className={cn(
                  "flex w-full flex-col gap-0.5 rounded px-2.5 py-1.5 text-left transition-colors",
                  isSelected ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 truncate font-mono text-2xs text-foreground">
                    {location.isExternal ? (
                      <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" />
                    ) : (
                      <ArrowUpRightIcon className="size-3 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate">{location.path}</span>
                    <span className="shrink-0 text-muted-foreground">:{line}</span>
                  </span>
                  {location.isExternal ? (
                    <Badge variant="outline" size="sm">
                      <T>External</T>
                    </Badge>
                  ) : null}
                </div>
                {location.previewLine ? (
                  <code className="truncate font-mono text-2xs text-muted-foreground">
                    {location.previewLine}
                  </code>
                ) : null}
              </button>
            );
          })
        )}
      </div>
      {props.truncated ? (
        <div className="border-t border-border/70 px-3 py-1 text-2xs text-muted-foreground">
          <T>Showing the first results; narrow your query for more.</T>
        </div>
      ) : null}
    </div>,
    target,
  );
}
