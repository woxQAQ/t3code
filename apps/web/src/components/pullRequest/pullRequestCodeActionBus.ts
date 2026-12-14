import { useSyncExternalStore } from "react";

export type PullRequestCodeAction =
  | "toggle-group-by"
  | "prev-intention-group"
  | "next-intention-group"
  | "toggle-active-group-viewed"
  | "update-intentions"
  | "regenerate-intentions";

export interface ActivePullRequestCodeState {
  readonly groupBy: "directory" | "intention";
  readonly canGroupByIntention: boolean;
  readonly canGenerateIntentions: boolean;
  readonly hasMultipleGroups: boolean;
  readonly canToggleViewed: boolean;
  readonly activeGroupAllViewed: boolean;
}

const EVENT_NAME = "t3code:pull-request-code-action";

interface WindowStateEntry {
  state: ActivePullRequestCodeState | null;
  readonly listeners: Set<() => void>;
}

const stateByWindow = new WeakMap<Window, WindowStateEntry>();

function entryFor(view: Window): WindowStateEntry {
  let entry = stateByWindow.get(view);
  if (entry === undefined) {
    entry = { state: null, listeners: new Set() };
    stateByWindow.set(view, entry);
  }
  return entry;
}

export function setActivePullRequestCodeState(
  state: ActivePullRequestCodeState | null,
  view?: Window,
): void {
  if (typeof window === "undefined") return;
  const entry = entryFor(view ?? window);
  const previous = entry.state;
  if (
    previous === state ||
    (previous !== null &&
      state !== null &&
      previous.groupBy === state.groupBy &&
      previous.canGroupByIntention === state.canGroupByIntention &&
      previous.canGenerateIntentions === state.canGenerateIntentions &&
      previous.hasMultipleGroups === state.hasMultipleGroups &&
      previous.canToggleViewed === state.canToggleViewed &&
      previous.activeGroupAllViewed === state.activeGroupAllViewed)
  ) {
    return;
  }
  entry.state = state;
  for (const listener of entry.listeners) listener();
}

export function useActivePullRequestCodeState(view?: Window): ActivePullRequestCodeState | null {
  const target = view ?? (typeof window === "undefined" ? undefined : window);
  return useSyncExternalStore(
    (listener) => {
      if (target === undefined) return () => {};
      const entry = entryFor(target);
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
      };
    },
    () => (target === undefined ? null : entryFor(target).state),
    () => null,
  );
}

export function dispatchPullRequestCodeAction(action: PullRequestCodeAction, view?: Window): void {
  if (typeof window === "undefined") return;
  (view ?? window).dispatchEvent(
    new CustomEvent<PullRequestCodeAction>(EVENT_NAME, { detail: action }),
  );
}

export function subscribePullRequestCodeAction(
  listener: (action: PullRequestCodeAction) => void,
  view?: Window,
): () => void {
  if (typeof window === "undefined") return () => {};
  const target = view ?? window;
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<PullRequestCodeAction>).detail;
    if (typeof detail === "string") listener(detail);
  };
  target.addEventListener(EVENT_NAME, handler);
  return () => target.removeEventListener(EVENT_NAME, handler);
}
