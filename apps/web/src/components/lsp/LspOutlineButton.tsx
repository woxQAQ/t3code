import { filterLspDocumentSymbols, lspSymbolKindBadge } from "@t3tools/client-runtime/state/lsp";
import type { EnvironmentId, LspDocumentSymbol } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ListTreeIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupInput } from "~/components/ui/input-group";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { lspEnvironment } from "~/state/lsp";
import { useEnvironmentQuery } from "~/state/query";
import { cn } from "~/lib/utils";

export interface LspOutlineButtonProps {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly disabled?: boolean;
  readonly onSelectSymbol: (symbol: LspDocumentSymbol) => void;
}

export function LspOutlineButton(props: LspOutlineButtonProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const symbolsQuery = useEnvironmentQuery(
    open && !props.disabled
      ? lspEnvironment.documentSymbols({
          environmentId: props.environmentId,
          input: {
            cwd: props.cwd,
            relativePath: props.relativePath,
          },
        })
      : null,
  );

  const allSymbols = symbolsQuery.data?.symbols ?? [];
  const filtered = filterLspDocumentSymbols(allSymbols, query);
  const clampedIndex = filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);

  const handleSelect = (symbol: LspDocumentSymbol) => {
    setOpen(false);
    setQuery("");
    props.onSelectSymbol(symbol);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) {
          setQuery("");
          setActiveIndex(0);
        }
      }}
    >
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={props.disabled}
                aria-label={gt`Document outline`}
              />
            }
          />
        }
        label={gt`Document outline`}
      >
        <ListTreeIcon className="size-3.5" />
      </SharedTooltipTrigger>
      <PopoverPopup align="end" sideOffset={6} className="w-80">
        <div className="border-b border-border/70 pb-1.5">
          <InputGroup variant="ghost" className="h-7">
            <InputGroupInput
              type="text"
              size="sm"
              autoFocus
              value={query}
              placeholder={gt`Filter symbols`}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" && filtered.length > 0) {
                  event.preventDefault();
                  setActiveIndex((current) => (current + 1) % filtered.length);
                } else if (event.key === "ArrowUp" && filtered.length > 0) {
                  event.preventDefault();
                  setActiveIndex((current) => (current - 1 + filtered.length) % filtered.length);
                } else if (event.key === "Enter" && filtered[clampedIndex]) {
                  event.preventDefault();
                  handleSelect(filtered[clampedIndex]);
                }
              }}
            />
          </InputGroup>
        </div>
        <div className="max-h-72 overflow-auto p-1">
          {symbolsQuery.isPending ? (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
              <Spinner className="size-3.5" />
              <T>Loading symbols…</T>
            </div>
          ) : symbolsQuery.error ? (
            <div className="px-3 py-4 text-xs text-muted-foreground">{symbolsQuery.error}</div>
          ) : filtered.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-muted-foreground">
              <T>No symbols found.</T>
            </div>
          ) : (
            filtered.map((symbol, index) => {
              const isSelected = index === clampedIndex;
              const line = symbol.selectionRange.start.line + 1;
              return (
                <button
                  key={`${symbol.depth}:${symbol.kind}:${symbol.name}:${symbol.range.start.line}:${symbol.range.start.character}:${symbol.range.end.line}:${symbol.range.end.character}`}
                  type="button"
                  style={{ paddingLeft: `${8 + Math.min(symbol.depth, 5) * 12}px` }}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => handleSelect(symbol)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded py-1 pr-2 text-left text-xs transition-colors",
                    isSelected ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                  )}
                >
                  <span className="inline-flex w-5 shrink-0 items-center justify-center rounded bg-muted/70 px-1 font-mono text-3xs text-muted-foreground">
                    {lspSymbolKindBadge(symbol.kind)}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-2xs text-foreground">
                    {symbol.name}
                    {symbol.detail ? (
                      <span className="ml-1.5 text-muted-foreground">{symbol.detail}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground">{line}</span>
                </button>
              );
            })
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
