import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, LspLocation, LspNavigateKind, LspPosition } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { isMacPlatform } from "~/lib/utils";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { lspEnvironment } from "~/state/lsp";
import { useAtomCommand } from "~/state/use-atom-command";
import { LspHoverPopover } from "./LspHoverPopover";
import { LspLocationsPopover } from "./LspLocationsPopover";
import {
  resolveShadowCodePosition,
  setLspLinkHighlight,
  type ResolvedShadowCodePoint,
} from "./lspDomPosition";

const HOVER_DEBOUNCE_MS = 280;
const HOVER_DISMISS_DELAY_MS = 160;
const HOVER_CACHE_MAX_ENTRIES = 64;

interface HoverState {
  readonly markdown: string;
  readonly truncated: boolean;
  readonly anchorRect: DOMRect;
  readonly position: LspPosition;
  readonly word: string;
  readonly relativePath: string;
}

interface LocationsState {
  readonly kind: LspNavigateKind;
  readonly symbolName: string;
  readonly locations: ReadonlyArray<LspLocation>;
  readonly truncated: boolean;
  readonly anchorRect: DOMRect;
}

export interface LspCodeNavigationTarget {
  readonly path: string;
  readonly isExternal: boolean;
  readonly line: number;
}

export interface LspCodeSurfaceControllerProps {
  readonly container?: HTMLElement | null | undefined;
  readonly containerRef?: { readonly current: HTMLElement | null } | undefined;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** Fixed relative path for single-file surfaces; omit in multi-file diff views. */
  readonly relativePath?: string | null | undefined;
  readonly enabled: boolean;
  readonly isDiff?: boolean;
  readonly cacheRevision?: string | number | undefined;
  readonly onNavigateLocation?: ((target: LspCodeNavigationTarget) => void) | undefined;
}

export function LspCodeSurfaceController(props: LspCodeSurfaceControllerProps) {
  const gt = useGT();
  const messages = useMessages();
  const ownerWindow = useOwnerWindow();
  const fileAccess = useFilesystemReadAccess(props.enabled ? props.environmentId : null, messages);
  const effectiveEnabled = props.enabled && fileAccess.canReadFiles;
  const runHover = useAtomCommand(lspEnvironment.hover, { reportFailure: false });
  const runNavigate = useAtomCommand(lspEnvironment.navigate, { reportFailure: false });

  const [hoverState, setHoverState] = useState<HoverState | null>(null);
  const [locationsState, setLocationsState] = useState<LocationsState | null>(null);

  const hoverTimerRef = useRef<number | null>(null);
  const dismissTimerRef = useRef<number | null>(null);
  const pointerOverPopoverRef = useRef(false);
  const hoverGenRef = useRef(0);
  const lastPointRef = useRef<ResolvedShadowCodePoint | null>(null);
  const highlightedHostRef = useRef<HTMLElement | null>(null);
  const hoverCacheRef = useRef(
    new Map<string, { readonly markdown: string | null; readonly truncated: boolean }>(),
  );

  const clearTimers = useStableCallback(() => {
    if (hoverTimerRef.current !== null) {
      ownerWindow.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (dismissTimerRef.current !== null) {
      ownerWindow.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
  });

  const dismissHover = useStableCallback(() => {
    clearTimers();
    hoverGenRef.current += 1;
    setHoverState(null);
  });

  const navigateAtPoint = useStableCallback(
    async (
      kind: LspNavigateKind,
      targetPath: string,
      position: LspPosition,
      word: string,
      anchorRect: DOMRect,
    ) => {
      if (!effectiveEnabled || !props.onNavigateLocation) return;
      dismissHover();

      const result = await runNavigate({
        environmentId: props.environmentId,
        input: {
          cwd: props.cwd,
          relativePath: targetPath,
          position,
          kind,
        },
      });

      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        const message =
          thrownErrorMessage(squashAtomCommandFailure(result), messages) ?? gt`An error occurred.`;
        toastManager.add({
          type: "info",
          title: gt`Language server navigation unavailable`,
          description: message,
        });
        return;
      }

      const { locations, truncated } = result.value;
      if (locations.length === 0) {
        toastManager.add({
          type: "info",
          title:
            kind === "references"
              ? gt`No references found for ${{ symbol: word }}`
              : gt`No definition found for ${{ symbol: word }}`,
        });
        return;
      }

      if (locations.length === 1 && kind !== "references") {
        const only = locations[0]!;
        props.onNavigateLocation({
          path: only.path,
          isExternal: only.isExternal,
          line: only.range.start.line + 1,
        });
        return;
      }

      setLocationsState({
        kind,
        symbolName: word,
        locations,
        truncated,
        anchorRect,
      });
    },
  );

  const requestHoverForPoint = useStableCallback(async (point: ResolvedShadowCodePoint) => {
    const targetPath = props.relativePath ?? point.relativePath;
    if (!targetPath || !effectiveEnabled) return;

    const cacheKey = `${props.cacheRevision ?? ""}:${targetPath}:${point.position.line}:${point.position.character}:${point.word}`;
    const cached = hoverCacheRef.current.get(cacheKey);
    if (cached) {
      if (cached.markdown) {
        setHoverState({
          markdown: cached.markdown,
          truncated: cached.truncated,
          anchorRect: point.anchorRect,
          position: point.position,
          word: point.word,
          relativePath: targetPath,
        });
      } else {
        setHoverState(null);
      }
      return;
    }

    const generation = ++hoverGenRef.current;
    const result = await runHover({
      environmentId: props.environmentId,
      input: {
        cwd: props.cwd,
        relativePath: targetPath,
        position: point.position,
      },
    });
    if (generation !== hoverGenRef.current) return;
    if (result._tag === "Failure") return;

    if (hoverCacheRef.current.size >= HOVER_CACHE_MAX_ENTRIES) {
      const oldestKey = hoverCacheRef.current.keys().next().value;
      if (oldestKey !== undefined) hoverCacheRef.current.delete(oldestKey);
    }
    hoverCacheRef.current.set(cacheKey, {
      markdown: result.value.markdown,
      truncated: result.value.truncated === true,
    });

    if (result.value.markdown) {
      setHoverState({
        markdown: result.value.markdown,
        truncated: result.value.truncated === true,
        anchorRect: point.anchorRect,
        position: point.position,
        word: point.word,
        relativePath: targetPath,
      });
    } else {
      setHoverState(null);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds container-level delegated DOM pointer and keyboard listeners for LSP hover and jump
  useEffect(() => {
    const container = props.container ?? props.containerRef?.current ?? null;
    if (!container || !effectiveEnabled) {
      clearTimers();
      return;
    }

    const isJumpModifier = (event: MouseEvent | KeyboardEvent) =>
      isMacPlatform(ownerWindow.navigator.platform) ? event.metaKey : event.ctrlKey;

    const applyLinkHighlight = (point: ResolvedShadowCodePoint | null) => {
      const previousHost = highlightedHostRef.current;
      if (previousHost && previousHost !== point?.diffsContainer) {
        delete previousHost.dataset.lspJumpReady;
      }
      if (point?.wordRange && point.diffsContainer.isConnected) {
        point.diffsContainer.dataset.lspJumpReady = "true";
        highlightedHostRef.current = point.diffsContainer;
        container.dataset.lspJumpReady = "true";
        setLspLinkHighlight(ownerWindow, point.wordRange);
      } else {
        highlightedHostRef.current = null;
        delete container.dataset.lspJumpReady;
        setLspLinkHighlight(ownerWindow, null);
      }
    };

    const scheduleDismiss = () => {
      if (dismissTimerRef.current !== null) {
        ownerWindow.clearTimeout(dismissTimerRef.current);
      }
      dismissTimerRef.current = ownerWindow.setTimeout(() => {
        dismissTimerRef.current = null;
        if (!pointerOverPopoverRef.current) {
          setHoverState(null);
        }
      }, HOVER_DISMISS_DELAY_MS);
    };

    const resolveOptions = props.isDiff ? { isDiff: true as const } : undefined;

    const onMouseMove = (event: MouseEvent) => {
      if (event.buttons !== 0) {
        applyLinkHighlight(null);
        dismissHover();
        return;
      }
      if (hoverTimerRef.current !== null) {
        ownerWindow.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }

      const point = resolveShadowCodePosition(
        container,
        event.clientX,
        event.clientY,
        resolveOptions,
      );
      lastPointRef.current = point;

      applyLinkHighlight(isJumpModifier(event) && point ? point : null);

      if (!point) {
        scheduleDismiss();
        return;
      }

      if (dismissTimerRef.current !== null) {
        ownerWindow.clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }

      hoverTimerRef.current = ownerWindow.setTimeout(() => {
        hoverTimerRef.current = null;
        void requestHoverForPoint(point);
      }, HOVER_DEBOUNCE_MS);
    };

    const onMouseLeave = () => {
      lastPointRef.current = null;
      applyLinkHighlight(null);
      if (hoverTimerRef.current !== null) {
        ownerWindow.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
      }
      scheduleDismiss();
    };

    const onClick = (event: MouseEvent) => {
      if (!isJumpModifier(event) || event.button !== 0) return;
      const point = resolveShadowCodePosition(
        container,
        event.clientX,
        event.clientY,
        resolveOptions,
      );
      if (!point) return;
      const targetPath = props.relativePath ?? point.relativePath;
      if (!targetPath) return;
      event.preventDefault();
      event.stopPropagation();
      applyLinkHighlight(null);
      void navigateAtPoint(
        event.altKey ? "typeDefinition" : "definition",
        targetPath,
        point.position,
        point.word,
        point.anchorRect,
      );
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        applyLinkHighlight(null);
        dismissHover();
        return;
      }
      if (isJumpModifier(event) && lastPointRef.current) {
        applyLinkHighlight(lastPointRef.current);
      }
      if (event.key === "F12") {
        const point = lastPointRef.current;
        if (!point) return;
        const targetPath = props.relativePath ?? point.relativePath;
        if (!targetPath) return;
        event.preventDefault();
        void navigateAtPoint(
          event.shiftKey ? "references" : "definition",
          targetPath,
          point.position,
          point.word,
          point.anchorRect,
        );
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (!isJumpModifier(event)) {
        applyLinkHighlight(null);
      }
    };

    const onWindowBlur = () => {
      applyLinkHighlight(null);
    };

    const onScroll = () => {
      applyLinkHighlight(null);
      dismissHover();
    };

    container.addEventListener("mousemove", onMouseMove);
    container.addEventListener("mouseleave", onMouseLeave);
    container.addEventListener("click", onClick, true);
    container.addEventListener("scroll", onScroll, true);
    ownerWindow.addEventListener("keydown", onKeyDown);
    ownerWindow.addEventListener("keyup", onKeyUp);
    ownerWindow.addEventListener("blur", onWindowBlur);

    return () => {
      clearTimers();
      applyLinkHighlight(null);
      container.removeEventListener("mousemove", onMouseMove);
      container.removeEventListener("mouseleave", onMouseLeave);
      container.removeEventListener("click", onClick, true);
      container.removeEventListener("scroll", onScroll, true);
      ownerWindow.removeEventListener("keydown", onKeyDown);
      ownerWindow.removeEventListener("keyup", onKeyUp);
      ownerWindow.removeEventListener("blur", onWindowBlur);
    };
  }, [
    clearTimers,
    dismissHover,
    effectiveEnabled,
    navigateAtPoint,
    ownerWindow,
    props.container,
    props.containerRef,
    props.isDiff,
    props.relativePath,
    requestHoverForPoint,
  ]);

  const activeHover = effectiveEnabled ? hoverState : null;
  const activeLocations = effectiveEnabled ? locationsState : null;

  const selectLocation = (location: LspLocation) => {
    setLocationsState(null);
    props.onNavigateLocation?.({
      path: location.path,
      isExternal: location.isExternal,
      line: location.range.start.line + 1,
    });
  };

  return (
    <>
      {activeHover ? (
        <LspHoverPopover
          environmentId={props.environmentId}
          relativePath={activeHover.relativePath}
          markdown={activeHover.markdown}
          truncated={activeHover.truncated}
          anchorRect={activeHover.anchorRect}
          canNavigate={props.onNavigateLocation !== undefined}
          onGoToDefinition={() => {
            void navigateAtPoint(
              "definition",
              activeHover.relativePath,
              activeHover.position,
              activeHover.word,
              activeHover.anchorRect,
            );
          }}
          onFindReferences={() => {
            void navigateAtPoint(
              "references",
              activeHover.relativePath,
              activeHover.position,
              activeHover.word,
              activeHover.anchorRect,
            );
          }}
          onMouseEnter={() => {
            pointerOverPopoverRef.current = true;
            if (dismissTimerRef.current !== null) {
              ownerWindow.clearTimeout(dismissTimerRef.current);
              dismissTimerRef.current = null;
            }
          }}
          onMouseLeave={() => {
            pointerOverPopoverRef.current = false;
            dismissHover();
          }}
        />
      ) : null}
      {activeLocations ? (
        <LspLocationsPopover
          kind={activeLocations.kind}
          symbolName={activeLocations.symbolName}
          locations={activeLocations.locations}
          truncated={activeLocations.truncated}
          anchorRect={activeLocations.anchorRect}
          onSelect={selectLocation}
          onClose={() => setLocationsState(null)}
        />
      ) : null}
    </>
  );
}
