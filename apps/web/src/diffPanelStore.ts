import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  trimAsciiWhitespace,
  type RunId,
  type ScopedThreadRef,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { withNewFilesFolded } from "./lib/diffCollapse";
import type { DiffReviewedScopeRecord } from "./lib/diffReviewed";
import { resolveStorage } from "./lib/storage";

export interface DiffPanelFileReveal {
  readonly filePath: string;
  readonly line?: number;
  readonly endLine?: number;
  readonly revealRequestId: number;
}

export interface DiffPanelFileRevealInput {
  readonly filePath: string;
  readonly line?: number;
  readonly endLine?: number;
}

export interface ToolCallDiffTarget {
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly revision: string;
}

export type DiffPanelSelection =
  | ({ kind: "tool-call" } & ToolCallDiffTarget)
  | { kind: "branch"; baseRef: string | null }
  | { kind: "unstaged" }
  | { kind: "commit"; sha: string; baseRef: string | null }
  | {
      kind: "turn";
      turnId: RunId;
      /** From the thread's folder, so a tracked repository's file carries that repository's folder. */
      filePath: string | null;
      revealRequestId: number;
      /** A turn diff section key to narrow to; absent shows every repository. */
      repository?: string;
    };

const DEFAULT_SELECTION: DiffPanelSelection = { kind: "branch", baseRef: null };

interface DiffPanelStoreState {
  byThreadKey: Record<string, DiffPanelSelection>;
  /** Session-only file/line reveal target across all diff scopes. */
  fileRevealByThreadKey: Record<string, DiffPanelFileReveal>;
  branchBaseRefByThreadKey: Record<string, string | null>;
  /** A tracked repository the Git scopes read instead of the thread's folder. */
  gitRepositoryPathByThreadKey: Record<string, string>;
  selectGitScope: (
    ref: ScopedThreadRef,
    scope: "branch" | "unstaged",
    reveal?: DiffPanelFileRevealInput,
  ) => void;
  selectBranchBaseRef: (ref: ScopedThreadRef, baseRef: string | null) => void;
  selectToolCall: (ref: ScopedThreadRef, target: ToolCallDiffTarget) => void;
  selectTurn: (
    ref: ScopedThreadRef,
    turnId: RunId,
    filePath?: string,
    range?: { readonly line?: number; readonly endLine?: number },
  ) => void;
  revealFile: (ref: ScopedThreadRef, reveal: DiffPanelFileRevealInput) => void;
  selectTurnRepository: (ref: ScopedThreadRef, turnId: RunId, repository: string | null) => void;
  /** Records the checkout the commit came from; null is the thread's folder. */
  selectCommit: (ref: ScopedThreadRef, sha: string, repositoryPath: string | null) => void;
  selectGitRepository: (ref: ScopedThreadRef, repositoryPath: string | null) => void;
  reconcileTurnSelection: (ref: ScopedThreadRef, availableTurnIds: ReadonlyArray<RunId>) => void;
  removeThread: (ref: ScopedThreadRef) => void;
}

function normalizeBaseRef(baseRef: string | null): string | null {
  const normalized = baseRef === null ? null : trimAsciiWhitespace(baseRef);
  return normalized ? normalized : null;
}

function branchBaseRef(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey">,
  threadKey: string,
): string | null {
  const previous = state.byThreadKey[threadKey];
  return previous?.kind === "branch" || previous?.kind === "commit"
    ? previous.baseRef
    : (state.branchBaseRefByThreadKey[threadKey] ?? null);
}

function withGitRepositoryPath(
  byThreadKey: Record<string, string>,
  threadKey: string,
  repositoryPath: string | null,
): Record<string, string> {
  const { [threadKey]: _previous, ...rest } = byThreadKey;
  return repositoryPath === null ? rest : { ...rest, [threadKey]: repositoryPath };
}

function withFileReveal(
  byThreadKey: Record<string, DiffPanelFileReveal>,
  threadKey: string,
  reveal: DiffPanelFileRevealInput | null,
): Record<string, DiffPanelFileReveal> {
  const previous = byThreadKey[threadKey];
  if (reveal === null || reveal.filePath.trim() === "") {
    if (previous === undefined) return byThreadKey;
    const { [threadKey]: _removed, ...rest } = byThreadKey;
    return rest;
  }
  const line = reveal.line !== undefined && reveal.line > 0 ? reveal.line : undefined;
  const endLine =
    line !== undefined && reveal.endLine !== undefined && reveal.endLine > line
      ? reveal.endLine
      : undefined;
  return {
    ...byThreadKey,
    [threadKey]: {
      filePath: reveal.filePath,
      ...(line !== undefined ? { line } : {}),
      ...(endLine !== undefined ? { endLine } : {}),
      revealRequestId: (previous?.revealRequestId ?? 0) + 1,
    },
  };
}

export const useDiffPanelStore = create<DiffPanelStoreState>()(
  persist(
    (set) => ({
      byThreadKey: {},
      fileRevealByThreadKey: {},
      branchBaseRefByThreadKey: {},
      gitRepositoryPathByThreadKey: {},
      selectGitScope: (ref, scope, reveal) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const previous = state.byThreadKey[threadKey];
          const previousBaseRef = branchBaseRef(state, threadKey);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]:
                scope === "branch"
                  ? { kind: "branch", baseRef: previousBaseRef }
                  : { kind: "unstaged" },
            },
            fileRevealByThreadKey: withFileReveal(
              state.fileRevealByThreadKey,
              threadKey,
              reveal ?? null,
            ),
            branchBaseRefByThreadKey:
              previous?.kind === "branch" || previous?.kind === "commit"
                ? { ...state.branchBaseRefByThreadKey, [threadKey]: previous.baseRef }
                : state.branchBaseRefByThreadKey,
          };
        }),
      selectBranchBaseRef: (ref, baseRef) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const normalizedBaseRef = normalizeBaseRef(baseRef);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: { kind: "branch", baseRef: normalizedBaseRef },
            },
            fileRevealByThreadKey: withFileReveal(state.fileRevealByThreadKey, threadKey, null),
            branchBaseRefByThreadKey: {
              ...state.branchBaseRefByThreadKey,
              [threadKey]: normalizedBaseRef,
            },
          };
        }),
      selectToolCall: (ref, target) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: { kind: "tool-call", ...target },
            },
            fileRevealByThreadKey: withFileReveal(state.fileRevealByThreadKey, threadKey, null),
          };
        }),
      selectTurn: (ref, turnId, filePath, range) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const previous = state.byThreadKey[threadKey];
          // Git reports paths with their edge whitespace; only a blank one means no file.
          const requestedPath = filePath !== undefined && filePath.trim() !== "" ? filePath : null;
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: {
                kind: "turn",
                turnId,
                filePath: requestedPath,
                revealRequestId: previous?.kind === "turn" ? previous.revealRequestId + 1 : 1,
                // A requested file may sit outside the repository the view was narrowed to.
                ...(requestedPath === null &&
                previous?.kind === "turn" &&
                previous.repository !== undefined
                  ? { repository: previous.repository }
                  : {}),
              },
            },
            fileRevealByThreadKey: withFileReveal(
              state.fileRevealByThreadKey,
              threadKey,
              requestedPath === null
                ? null
                : {
                    filePath: requestedPath,
                    ...(range?.line !== undefined ? { line: range.line } : {}),
                    ...(range?.endLine !== undefined ? { endLine: range.endLine } : {}),
                  },
            ),
          };
        }),
      revealFile: (ref, reveal) =>
        set((state) => ({
          fileRevealByThreadKey: withFileReveal(
            state.fileRevealByThreadKey,
            scopedThreadKey(ref),
            reveal,
          ),
        })),
      selectTurnRepository: (ref, turnId, repository) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const previous = state.byThreadKey[threadKey];
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: {
                kind: "turn",
                turnId,
                filePath: null,
                revealRequestId: previous?.kind === "turn" ? previous.revealRequestId : 0,
                ...(repository === null ? {} : { repository }),
              },
            },
            fileRevealByThreadKey: withFileReveal(state.fileRevealByThreadKey, threadKey, null),
          };
        }),
      selectCommit: (ref, sha, repositoryPath) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const baseRef = branchBaseRef(state, threadKey);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: { kind: "commit", sha, baseRef },
            },
            fileRevealByThreadKey: withFileReveal(state.fileRevealByThreadKey, threadKey, null),
            branchBaseRefByThreadKey: { ...state.branchBaseRefByThreadKey, [threadKey]: baseRef },
            gitRepositoryPathByThreadKey: withGitRepositoryPath(
              state.gitRepositoryPathByThreadKey,
              threadKey,
              repositoryPath,
            ),
          };
        }),
      selectGitRepository: (ref, repositoryPath) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          return {
            fileRevealByThreadKey: withFileReveal(state.fileRevealByThreadKey, threadKey, null),
            gitRepositoryPathByThreadKey: withGitRepositoryPath(
              state.gitRepositoryPathByThreadKey,
              threadKey,
              repositoryPath,
            ),
          };
        }),
      reconcileTurnSelection: (ref, availableTurnIds) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const previous = state.byThreadKey[threadKey];
          const latestTurnId = availableTurnIds[0];
          if (
            previous?.kind !== "turn" ||
            latestTurnId === undefined ||
            availableTurnIds.includes(previous.turnId)
          ) {
            return state;
          }
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: { ...previous, turnId: latestTurnId },
            },
          };
        }),
      removeThread: (ref) => {
        useDiffReviewedStore.getState().removeThread(ref);
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          if (
            !(threadKey in state.byThreadKey) &&
            !(threadKey in state.fileRevealByThreadKey) &&
            !(threadKey in state.branchBaseRefByThreadKey) &&
            !(threadKey in state.gitRepositoryPathByThreadKey)
          ) {
            return state;
          }
          const { [threadKey]: _removed, ...byThreadKey } = state.byThreadKey;
          const { [threadKey]: _removedReveal, ...fileRevealByThreadKey } =
            state.fileRevealByThreadKey;
          const { [threadKey]: _removedBaseRef, ...branchBaseRefByThreadKey } =
            state.branchBaseRefByThreadKey;
          const { [threadKey]: _removedRepository, ...gitRepositoryPathByThreadKey } =
            state.gitRepositoryPathByThreadKey;
          return {
            byThreadKey,
            fileRevealByThreadKey,
            branchBaseRefByThreadKey,
            gitRepositoryPathByThreadKey,
          };
        });
      },
    }),
    {
      name: "t3code:diff-panel-state:v1",
      version: 2,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        byThreadKey: state.byThreadKey,
        branchBaseRefByThreadKey: state.branchBaseRefByThreadKey,
        gitRepositoryPathByThreadKey: state.gitRepositoryPathByThreadKey,
      }),
    },
  ),
);

export interface DiffFileReviewedUpdate {
  readonly fileKey: string;
  readonly reviewed: boolean;
  readonly revision: string | null;
}

const MAX_PERSISTED_REVIEWED_SCOPES = 100;

interface DiffReviewedStoreState {
  // Maps scopeKey -> { fileKey: content revision recorded when marked reviewed }.
  reviewedFilesByScopeKey: Record<string, DiffReviewedScopeRecord>;
  setReviewedFiles: (scopeKey: string, updates: ReadonlyArray<DiffFileReviewedUpdate>) => void;
  clearScope: (scopeKey: string) => void;
  removeThread: (ref: ScopedThreadRef) => void;
}

function withBoundedReviewedScope(
  byScopeKey: Record<string, DiffReviewedScopeRecord>,
  scopeKey: string,
  nextScope: Record<string, string | null>,
): Record<string, DiffReviewedScopeRecord> {
  const { [scopeKey]: _existing, ...rest } = byScopeKey;
  if (Object.keys(nextScope).length === 0) return rest;
  const entries = [...Object.entries(rest), [scopeKey, nextScope] as const];
  const trimmed =
    entries.length > MAX_PERSISTED_REVIEWED_SCOPES
      ? entries.slice(entries.length - MAX_PERSISTED_REVIEWED_SCOPES)
      : entries;
  return Object.fromEntries(trimmed);
}

export const useDiffReviewedStore = create<DiffReviewedStoreState>()(
  persist(
    (set) => ({
      reviewedFilesByScopeKey: {},
      setReviewedFiles: (scopeKey, updates) =>
        set((state) => {
          if (updates.length === 0) return state;
          const nextScope: Record<string, string | null> = {
            ...state.reviewedFilesByScopeKey[scopeKey],
          };
          let changed = false;
          for (const { fileKey, reviewed, revision } of updates) {
            if (reviewed) {
              if (!Object.hasOwn(nextScope, fileKey) || nextScope[fileKey] !== revision) {
                nextScope[fileKey] = revision;
                changed = true;
              }
            } else if (Object.hasOwn(nextScope, fileKey)) {
              delete nextScope[fileKey];
              changed = true;
            }
          }
          if (!changed) return state;
          return {
            reviewedFilesByScopeKey: withBoundedReviewedScope(
              state.reviewedFilesByScopeKey,
              scopeKey,
              nextScope,
            ),
          };
        }),
      clearScope: (scopeKey) =>
        set((state) => {
          if (!Object.hasOwn(state.reviewedFilesByScopeKey, scopeKey)) return state;
          const { [scopeKey]: _removed, ...rest } = state.reviewedFilesByScopeKey;
          return { reviewedFilesByScopeKey: rest };
        }),
      removeThread: (ref) =>
        set((state) => {
          const prefix = `${scopedThreadKey(ref)}:`;
          const remaining = Object.entries(state.reviewedFilesByScopeKey).filter(
            ([scopeKey]) => !scopeKey.startsWith(prefix),
          );
          if (remaining.length === Object.keys(state.reviewedFilesByScopeKey).length) return state;
          return { reviewedFilesByScopeKey: Object.fromEntries(remaining) };
        }),
    }),
    {
      name: "t3code:diff-reviewed-state:v1",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        reviewedFilesByScopeKey: state.reviewedFilesByScopeKey,
      }),
    },
  ),
);

interface DiffPanelSessionStoreState {
  collapsedFileKeysByScopeKey: Record<string, ReadonlySet<string>>;
  // Every file present at a fold change; a file outside it starts folded as the default says.
  knownFileKeysByScopeKey: Record<string, ReadonlySet<string>>;
  updateCollapsedFileKeys: (
    scopeKey: string,
    fileKeys: ReadonlyArray<string>,
    defaults: ReadonlySet<string>,
    update: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => void;
  // Null follows the diffIgnoreWhitespace setting until the panel toggle is used.
  ignoreWhitespace: boolean | null;
  setIgnoreWhitespace: (ignoreWhitespace: boolean) => void;
}

// Session-only so folds and the whitespace toggle survive right-panel switches without
// changing reload defaults.
export const useDiffPanelSessionStore = create<DiffPanelSessionStoreState>()((set) => ({
  collapsedFileKeysByScopeKey: {},
  knownFileKeysByScopeKey: {},
  updateCollapsedFileKeys: (scopeKey, fileKeys, defaults, update) =>
    set((state) => {
      const current = withNewFilesFolded(
        state.collapsedFileKeysByScopeKey[scopeKey],
        state.knownFileKeysByScopeKey[scopeKey],
        defaults,
      );
      const next = update(current);
      if (next === current) return state;
      const known = state.knownFileKeysByScopeKey[scopeKey] ?? [];
      return {
        collapsedFileKeysByScopeKey: { ...state.collapsedFileKeysByScopeKey, [scopeKey]: next },
        knownFileKeysByScopeKey: {
          ...state.knownFileKeysByScopeKey,
          [scopeKey]: new Set([...known, ...fileKeys]),
        },
      };
    }),
  ignoreWhitespace: null,
  setIgnoreWhitespace: (ignoreWhitespace) => set({ ignoreWhitespace }),
}));

export function selectThreadDiffPanelSelection(
  byThreadKey: Record<string, DiffPanelSelection>,
  ref: ScopedThreadRef | null | undefined,
): DiffPanelSelection {
  if (!ref) return DEFAULT_SELECTION;
  return byThreadKey[scopedThreadKey(ref)] ?? DEFAULT_SELECTION;
}

export function selectThreadDiffFileReveal(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "fileRevealByThreadKey">,
  ref: ScopedThreadRef | null | undefined,
): DiffPanelFileReveal | null {
  if (!ref) return null;
  const threadKey = scopedThreadKey(ref);
  const explicit = state.fileRevealByThreadKey[threadKey];
  if (explicit) return explicit;
  const selection = state.byThreadKey[threadKey];
  if (selection?.kind === "turn" && selection.filePath !== null) {
    return { filePath: selection.filePath, revealRequestId: selection.revealRequestId };
  }
  return null;
}

export function selectThreadBranchBaseRef(
  state: Pick<DiffPanelStoreState, "byThreadKey" | "branchBaseRefByThreadKey">,
  ref: ScopedThreadRef | null | undefined,
): string | null {
  return ref ? branchBaseRef(state, scopedThreadKey(ref)) : null;
}

export function selectThreadGitRepositoryPath(
  state: Pick<DiffPanelStoreState, "gitRepositoryPathByThreadKey">,
  ref: ScopedThreadRef | null | undefined,
): string | null {
  return ref ? (state.gitRepositoryPathByThreadKey[scopedThreadKey(ref)] ?? null) : null;
}

export function resolveToolCallDiffTarget(
  target: ToolCallDiffTarget,
  items: ReadonlyArray<ThreadStructureVisibleTurnItem>,
): ToolCallDiffTarget {
  const row = items.find(
    (row) => row.sourceThreadId === target.threadId && row.sourceItemId === target.itemId,
  );
  if (row?.item.type !== "file_change") return target;
  const revision = turnItemDetailRevision(row.item);
  return revision === target.revision ? target : { ...target, revision };
}
