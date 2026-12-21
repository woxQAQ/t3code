import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { lspSymbolKindBadge } from "@t3tools/client-runtime/state/lsp";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, LspWorkspaceSymbol, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";

import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Spinner } from "~/components/ui/spinner";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { lspEnvironment } from "~/state/lsp";
import { useAtomCommand } from "~/state/use-atom-command";

interface LspWorkspaceSymbolsTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly threadRef: ScopedThreadRef;
}

interface LspWorkspaceSymbolsDialogState {
  readonly target: LspWorkspaceSymbolsTarget | null;
  readonly open: (target: LspWorkspaceSymbolsTarget) => void;
  readonly close: () => void;
}

const useLspWorkspaceSymbolsDialogStore = create<LspWorkspaceSymbolsDialogState>((set) => ({
  target: null,
  open: (target) => set({ target }),
  close: () => set({ target: null }),
}));

export function openLspWorkspaceSymbolsDialog(target: LspWorkspaceSymbolsTarget) {
  useLspWorkspaceSymbolsDialogStore.getState().open(target);
}

function LspWorkspaceSymbolsBody({
  target,
  onClose,
}: {
  readonly target: LspWorkspaceSymbolsTarget;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const ownerWindow = useOwnerWindow();
  const runSearch = useAtomCommand(lspEnvironment.workspaceSymbols, { reportFailure: false });
  const [query, setQuery] = useState("");
  const [symbols, setSymbols] = useState<ReadonlyArray<LspWorkspaceSymbol>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const genRef = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounces workspace symbol RPC against server LSP
  useEffect(() => {
    const trimmed = query.trim();
    const timer = ownerWindow.setTimeout(() => {
      const generation = ++genRef.current;
      setLoading(true);
      setError(null);
      void runSearch({
        environmentId: target.environmentId,
        input: { cwd: target.cwd, query: trimmed, limit: 60 },
      }).then((result) => {
        if (generation !== genRef.current) return;
        setLoading(false);
        if (result._tag === "Failure") {
          if (isAtomCommandInterrupted(result)) return;
          setSymbols([]);
          setError(
            thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? gt`Search failed`,
          );
          return;
        }
        setSymbols(result.value.symbols);
        setActiveIndex(0);
      });
    }, 200);
    return () => {
      ownerWindow.clearTimeout(timer);
    };
  }, [gt, messages, ownerWindow, query, runSearch, target.cwd, target.environmentId]);

  const clampedIndex = symbols.length === 0 ? 0 : Math.min(activeIndex, symbols.length - 1);

  const selectSymbol = (symbol: LspWorkspaceSymbol) => {
    onClose();
    useRightPanelStore
      .getState()
      .openFile(target.threadRef, symbol.path, symbol.range.start.line + 1);
  };

  return (
    <div className="flex flex-col overflow-hidden">
      <div className="border-b border-border/80 px-3 py-2">
        <InputGroup variant="ghost" className="h-8">
          <InputGroupAddon align="inline-start">
            <SearchIcon className="size-4 text-muted-foreground" />
          </InputGroupAddon>
          <InputGroupInput
            type="text"
            autoFocus
            value={query}
            placeholder={gt`Search workspace symbols…`}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" && symbols.length > 0) {
                event.preventDefault();
                setActiveIndex((current) => (current + 1) % symbols.length);
              } else if (event.key === "ArrowUp" && symbols.length > 0) {
                event.preventDefault();
                setActiveIndex((current) => (current - 1 + symbols.length) % symbols.length);
              } else if (event.key === "Enter" && symbols[clampedIndex]) {
                event.preventDefault();
                selectSymbol(symbols[clampedIndex]);
              }
            }}
          />
          {loading ? (
            <InputGroupAddon align="inline-end">
              <Spinner className="size-3.5" />
            </InputGroupAddon>
          ) : null}
        </InputGroup>
      </div>
      <div className="max-h-80 overflow-auto p-1.5">
        {error ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">{error}</div>
        ) : symbols.length === 0 && !loading ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            <T>No workspace symbols found.</T>
          </div>
        ) : (
          symbols.map((symbol, index) => {
            const isSelected = index === clampedIndex;
            const line = symbol.range.start.line + 1;
            return (
              <button
                key={`${symbol.path}:${symbol.kind}:${symbol.name}:${symbol.range.start.line}:${symbol.range.start.character}:${symbol.containerName ?? ""}`}
                type="button"
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => selectSymbol(symbol)}
                className={cn(
                  "flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs transition-colors",
                  isSelected ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                )}
              >
                <span className="inline-flex w-5 shrink-0 items-center justify-center rounded bg-muted/70 px-1 font-mono text-3xs text-muted-foreground">
                  {lspSymbolKindBadge(symbol.kind)}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-mono text-2xs font-medium text-foreground">
                    {symbol.name}
                  </span>
                  {symbol.containerName ? (
                    <span className="ml-1.5 text-2xs text-muted-foreground">
                      {symbol.containerName}
                    </span>
                  ) : null}
                </span>
                <span className="flex max-w-[45%] shrink-0 items-center gap-1 truncate font-mono text-2xs text-muted-foreground">
                  {symbol.isExternal ? <ExternalLinkIcon className="size-3 shrink-0" /> : null}
                  <span className="truncate">{symbol.path}</span>
                  <span>:{line}</span>
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

export function LspWorkspaceSymbolsDialog() {
  const target = useLspWorkspaceSymbolsDialogStore((state) => state.target);
  const close = useLspWorkspaceSymbolsDialogStore((state) => state.close);

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-xl" showCloseButton={false}>
        {target ? <LspWorkspaceSymbolsBody target={target} onClose={close} /> : null}
      </DialogPopup>
    </Dialog>
  );
}
