import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  SourceControlProviderKind,
  type PullRequestDetailView,
  type PullRequestDiffResult,
  type PullRequestFileAnnotationsResult,
  type PullRequestIntentionResult,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { SharedTooltipProvider } from "../ui/shared-tooltip";

import "~/index.css";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";

const diffAtoms = await vi.hoisted(async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const filePatch = (path: string, addition = "after()") =>
    [
      `diff --git a/${path} b/${path}`,
      "index 1111111..2222222 100644",
      `--- a/${path}`,
      `+++ b/${path}`,
      "@@ -1,6 +1,6 @@",
      "-before()",
      `+${addition}`,
      " one()",
      " two()",
      " three()",
      " four()",
      " five()",
      "",
    ].join("\n");
  const firstPage: PullRequestDiffResult = {
    patch: filePatch("a.ts"),
    truncated: false,
    nextCursor: null,
  };
  const pagedDiffAtom = Atom.family((shortPages: boolean) => {
    const pages: Record<string, PullRequestDiffResult> = {
      first: {
        patch: Array.from({ length: shortPages ? 2 : 40 }, (_, index) =>
          filePatch(index === 1 ? "early-1.test.ts" : `early-${index}.ts`),
        ).join(""),
        truncated: true,
        nextCursor: "page-2",
      },
      "page-2": {
        patch: (shortPages ? filePatch("late.ts") : "") + filePatch("late.test.ts"),
        truncated: false,
        nextCursor: null,
      },
    };
    return Atom.family((cursor: string) => Atom.make(AsyncResult.success(pages[cursor]!)));
  });
  return {
    // An environment query whose refetch returns equal content hands back the previous value
    // itself, so a refresh publishes a new result around the very same page.
    diffAtom: Atom.make(() => AsyncResult.success(firstPage)),
    whitespaceOnlyDiffAtom: Atom.make(
      AsyncResult.success({ ...firstPage, patch: filePatch("a.ts", "  before()") }),
    ),
    onlyTestFilesDiffAtom: Atom.make(
      AsyncResult.success({ ...firstPage, patch: filePatch("a.test.ts") }),
    ),
    leadingSpaceDiffAtom: Atom.make(
      AsyncResult.success({
        ...firstPage,
        patch: [" note.txt", "note.txt"]
          .map((path) =>
            [
              `diff --git a/${path} b/${path}`,
              "new file mode 100644",
              "--- /dev/null",
              `+++ b/${path}`,
              "@@ -0,0 +1 @@",
              `+Added ${JSON.stringify(path)}`,
              "",
            ].join("\n"),
          )
          .join(""),
      }),
    ),
    testFileDiffAtom: Atom.make(() =>
      AsyncResult.success({
        patch:
          filePatch("early-0.ts") +
          filePatch("early-1.test.ts", "testOnly()") +
          filePatch("early-2.generated.ts") +
          (mocks.refreshed ? filePatch("early-3.ts") : ""),
        truncated: false,
        nextCursor: null,
      }),
    ),
    intentionDiffAtom: Atom.make(
      AsyncResult.success({
        patch:
          filePatch("early-0.ts") +
          filePatch("internal/sandbox/reconcile_warm_pool.go") +
          filePatch("early-1.test.ts", "testOnly()") +
          filePatch("early-2.generated.ts"),
        truncated: false,
        nextCursor: null,
      }),
    ),
    intentionsAtom: Atom.family((_version: number) =>
      Atom.make(() => AsyncResult.success(mocks.intentionsResult)),
    ),
    canGenerateIntentionsAtom: Atom.make(true),
    fileAnnotationsAtom: Atom.family((_version: number) =>
      Atom.make(() => AsyncResult.success(mocks.fileAnnotationsResult)),
    ),
    canAnnotateFilesAtom: Atom.make(true),
    pagedDiffAtom,
  };
});
const {
  diffAtom,
  whitespaceOnlyDiffAtom,
  onlyTestFilesDiffAtom,
  leadingSpaceDiffAtom,
  testFileDiffAtom,
  intentionDiffAtom,
  intentionsAtom,
  canGenerateIntentionsAtom,
  fileAnnotationsAtom,
  canAnnotateFilesAtom,
  pagedDiffAtom,
} = diffAtoms;

const mocks = vi.hoisted(() => ({
  paged: false,
  shortPages: false,
  withTestFile: false,
  withIntentionFiles: false,
  onlyTestFiles: false,
  whitespaceOnly: false,
  withLeadingSpaceFile: false,
  refreshed: false,
  diffCommits: [] as Array<string | undefined>,
  commandCalls: [] as Array<unknown>,
  viewedPaths: null as ReadonlySet<string> | null,
  viewedListeners: new Set<() => void>(),
  intentionsVersion: 0,
  intentionsResult: {
    plan: null,
    run: null,
    currentHeadSha: "head-sha-1",
  } as PullRequestIntentionResult,
  fileAnnotationsVersion: 0,
  fileAnnotationsResult: {
    files: [],
    currentHeadSha: "head-sha-1",
  } as PullRequestFileAnnotationsResult,
}));

function deliverViewedPaths(paths: ReadonlySet<string> | null) {
  mocks.viewedPaths = paths;
  for (const listener of mocks.viewedListeners) listener();
}

vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() =>
    vi.fn(async (arg: unknown) => {
      mocks.commandCalls.push(arg);
      return { _tag: "Success" as const, value: undefined };
    })) as never,
}));
vi.mock(import("./usePullRequestFilesViewed"), async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.viewedListeners.add(listener);
    return () => mocks.viewedListeners.delete(listener);
  };
  return {
    usePullRequestFilesViewed: () => {
      const viewedPaths = useSyncExternalStore(subscribe, () => mocks.viewedPaths);
      return {
        enabled: viewedPaths !== null,
        viewedCount: viewedPaths?.size ?? 0,
        isViewed: (path: string) => viewedPaths?.has(path) === true,
        isStale: () => false,
        setViewed: (path: string, viewed: boolean) => {
          const next = new Set(mocks.viewedPaths);
          if (viewed) next.add(path);
          else next.delete(path);
          deliverViewedPaths(next);
        },
        truncated: false,
        error: null,
        refresh: () => {},
      };
    },
  };
});
vi.mock(import("~/state/pullRequests"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      diff: (({ input }: { input: { cursor?: string; commit?: string } }) => {
        mocks.diffCommits.push(input.commit);
        if (mocks.paged) return pagedDiffAtom(mocks.shortPages)(input.cursor ?? "first");
        if (mocks.onlyTestFiles) return onlyTestFilesDiffAtom;
        if (mocks.whitespaceOnly) return whitespaceOnlyDiffAtom;
        if (mocks.withLeadingSpaceFile) return leadingSpaceDiffAtom;
        if (mocks.withIntentionFiles) return intentionDiffAtom;
        return mocks.withTestFile ? testFileDiffAtom : diffAtom;
      }) as never,
      intentions: (() => intentionsAtom(mocks.intentionsVersion)) as never,
      generateIntentions: {
        ...actual.pullRequestEnvironment.generateIntentions,
        permissionAtom: (() => canGenerateIntentionsAtom) as never,
      } as never,
      fileAnnotations: (() => fileAnnotationsAtom(mocks.fileAnnotationsVersion)) as never,
      annotateFile: {
        ...actual.pullRequestEnvironment.annotateFile,
        permissionAtom: (() => canAnnotateFilesAtom) as never,
      } as never,
    },
  };
});
import { render } from "../../../test/render";
import PullRequestCodeTab from "./PullRequestCodeTab";

const detail: PullRequestDetailView = {
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project"),
  projectTitle: "Project",
  workspaceRoot: "/workspace",
  repository: "owner/repo",
  number: 1,
  title: "Test pull request",
  body: "",
  url: "https://github.com/owner/repo/pull/1",
  author: { login: "author", name: null, avatarUrl: null },
  viewer: "author",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [],
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [],
  commits: [],
  mergeCapabilities: { merge: false, squash: false, rebase: false },
  capabilities: {
    diff: true,
    comment: false,
    search: true,
    actions: [],
    mergeMethods: [],
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
    edit: { changeRequest: false, comment: false },
  },
  viewerPermissions: {
    actions: [],
    comment: false,
    resolve: false,
    verdicts: [],
    requestReviewers: false,
  },
};

function setup({ paged }: { paged: boolean }) {
  window.localStorage.removeItem("t3code.diffHideTestFiles");
  window.localStorage.removeItem("t3code.pullRequestCodeGroupBy");
  window.localStorage.removeItem("t3code.pullRequestFileTreeOpen");
  window.localStorage.removeItem("t3code.pullRequestHideAiAnnotations");
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  mocks.paged = paged;
  mocks.shortPages = false;
  mocks.withTestFile = false;
  mocks.withIntentionFiles = false;
  mocks.onlyTestFiles = false;
  mocks.whitespaceOnly = false;
  mocks.withLeadingSpaceFile = false;
  mocks.refreshed = false;
  mocks.diffCommits = [];
  mocks.commandCalls = [];
  mocks.viewedPaths = null;
  mocks.viewedListeners.clear();
  mocks.intentionsResult = {
    plan: null,
    run: null,
    currentHeadSha: "head-sha-1",
  };
  mocks.fileAnnotationsVersion += 1;
  mocks.fileAnnotationsResult = {
    files: [],
    currentHeadSha: "head-sha-1",
  };
  // The tab remembers folds and scroll per pull request for the session; each test starts fresh.
  const environmentId = EnvironmentId.make(expect.getState().currentTestName ?? "environment");
  return { environmentId, tab: tabIn(environmentId) };
}

const tabIn =
  (environmentId: EnvironmentId) =>
  (
    refreshToken: number,
    revealRequest: { readonly path: string; readonly nonce: number } | null = null,
    revealUrl?: string,
    onRevealSettled?: (url: string) => void,
  ) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={detail}
      detail={{
        ...detail,
        changedFiles: mocks.paged
          ? mocks.shortPages
            ? 4
            : 41
          : mocks.withLeadingSpaceFile
            ? 2
            : 1,
        capabilities: { ...detail.capabilities, viewedFiles: "host" },
      }}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      refreshToken={refreshToken}
      revealRequest={revealRequest}
      revealUrl={revealUrl}
      onRevealSettled={onRevealSettled}
    />
  );

it("keeps the diff after a refresh that brings back the same page", async () => {
  const { tab } = setup({ paged: false });
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();

  await screen.rerender(tab(1));

  await expect
    .element(screen.getByText("This pull request has no file changes."))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
});

it("restores saved Viewed folds, follows cleared marks, and allows explicit expansion", async () => {
  const { tab } = setup({ paged: false });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  mocks.viewedPaths = new Set(["a.ts"]);
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByRole("checkbox", { name: "Viewed" })).toBeChecked();
  await expect
    .element(screen.getByRole("button", { name: "Expand diff", exact: true }))
    .toHaveAttribute("aria-expanded", "false");

  await screen.getByRole("button", { name: "Expand diff", exact: true }).click();
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  screen.getByRole("checkbox", { name: "Viewed" }).element().focus();
  await userEvent.keyboard(" ");
  await expect.element(screen.getByRole("checkbox", { name: "Viewed" })).not.toBeChecked();
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  screen.getByRole("checkbox", { name: "Viewed" }).element().focus();
  await userEvent.keyboard(" ");
  await expect
    .element(screen.getByRole("button", { name: "Expand diff", exact: true }))
    .toHaveAttribute("aria-expanded", "false");

  deliverViewedPaths(new Set());
  await expect.element(screen.getByRole("checkbox", { name: "Viewed" })).not.toBeChecked();
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  deliverViewedPaths(new Set(["a.ts"]));
  await expect
    .element(screen.getByRole("button", { name: "Expand diff", exact: true }))
    .toHaveAttribute("aria-expanded", "false");
  await screen.getByRole("button", { name: "Expand all files", exact: true }).click();
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();

  // A remount, as after a thread switch, keeps the folds the reader left.
  await screen.rerender(<div />);
  await screen.rerender(tab(1));
  await expect
    .element(screen.getByRole("button", { name: "Collapse diff", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
});

function pagedContainer() {
  const container = document.createElement("div");
  container.className = "flex h-[500px] w-[900px]";
  return container;
}

async function expectFileHeaderShown(
  screen: Awaited<ReturnType<typeof render>>,
  container: HTMLElement,
  path: string,
) {
  const header = screen.getByText(path, { exact: true }).first();
  await expect.element(header).toBeInTheDocument();
  await vi.waitFor(() => {
    const bounds = container.querySelector(".diff-render-surface")!.getBoundingClientRect();
    const { top, bottom } = header.element().getBoundingClientRect();
    expect(top).toBeGreaterThanOrEqual(bounds.top);
    expect(bottom).toBeLessThanOrEqual(bounds.bottom);
  });
}

it("scrolls to a file asked for as the tab opens", async () => {
  const { tab } = setup({ paged: true });
  const container = pagedContainer();
  await using screen = await render(tab(0, { path: "early-39.ts", nonce: 1 }), { container });

  await expectFileHeaderShown(screen, container, "early-39.ts");
});

// regression: #42199 an agent's push re-keyed every file and dropped the comment being typed
it("keeps an unfinished inline comment when a background refresh changes another file", async () => {
  const { environmentId } = setup({ paged: false });
  mocks.withTestFile = true;
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const reviewable = {
    ...detail,
    capabilities: {
      ...detail.capabilities,
      review: { ...detail.capabilities.review, inlineComment: true },
    },
    viewerPermissions: { ...detail.viewerPermissions, comment: true },
  };
  const reviewTab = (backgroundRefreshToken: number) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={reviewable}
      detail={reviewable}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      backgroundRefreshToken={backgroundRefreshToken}
    />
  );
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(reviewTab(0), { container });
  const header = screen.getByText("early-0.ts", { exact: true }).first();
  await expect.element(header).toBeVisible();
  const root = header.element().getRootNode() as ShadowRoot;
  await userEvent.click(root.querySelector<HTMLElement>('[data-column-number="1"]')!);
  const input = () => screen.getByRole("textbox", { name: "Comment on lines early-0.ts:1" });
  await input().fill("Unsent review note");

  mocks.refreshed = true;
  await screen.rerender(reviewTab(1));

  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(input()).toHaveValue("Unsent review note");
});

// An agent's push re-keys every file, which remounts the conversations drawn on their lines.
it("keeps an unsent reply to a review conversation when a background refresh changes the diff", async () => {
  const { environmentId } = setup({ paged: false });
  mocks.withTestFile = true;
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const reviewable: PullRequestDetailView = {
    ...detail,
    reviewThreads: [
      {
        id: "thread-1",
        path: "early-0.ts",
        line: 1,
        side: "right",
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "comment-1",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "Please rename this.",
            createdAt: "2026-09-01T00:00:00Z",
            url: null,
          },
        ],
      },
    ],
    capabilities: {
      ...detail.capabilities,
      review: { ...detail.capabilities.review, reply: true },
    },
    viewerPermissions: { ...detail.viewerPermissions, comment: true },
  };
  const reviewTab = (backgroundRefreshToken: number) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={reviewable}
      detail={reviewable}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      backgroundRefreshToken={backgroundRefreshToken}
    />
  );
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(reviewTab(0), { container });
  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  const input = () => screen.getByRole("textbox", { name: "Reply to this conversation" });
  await input().fill("Unsent reply");

  mocks.refreshed = true;
  await screen.rerender(reviewTab(1));

  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(input()).toHaveValue("Unsent reply");

  // A reply the user cancelled stays closed through the next refresh.
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  mocks.refreshed = false;
  await screen.rerender(reviewTab(2));
  await expect.element(screen.getByText("3 files", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
  await expect.element(input()).not.toBeInTheDocument();
});

it("keeps an unsaved edit to a review comment when a background refresh changes the diff", async () => {
  const { environmentId } = setup({ paged: false });
  mocks.withTestFile = true;
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const reviewable: PullRequestDetailView = {
    ...detail,
    reviewThreads: [
      {
        id: "thread-1",
        path: "early-0.ts",
        line: 1,
        side: "right",
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "comment-1",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "Please rename this.",
            createdAt: "2026-09-01T00:00:00Z",
            url: null,
            canEdit: true,
          },
        ],
      },
    ],
    capabilities: {
      ...detail.capabilities,
      edit: { changeRequest: false, comment: true },
    },
    viewerPermissions: { ...detail.viewerPermissions, comment: true },
  };
  const reviewTab = (backgroundRefreshToken: number) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={reviewable}
      detail={reviewable}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      backgroundRefreshToken={backgroundRefreshToken}
    />
  );
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(reviewTab(0), { container });
  await screen.getByRole("button", { name: "Edit comment", exact: true }).click();
  const input = () => screen.getByRole("textbox", { name: "Edit comment" });
  await input().fill("Please rename this to total.");

  mocks.refreshed = true;
  await screen.rerender(reviewTab(1));

  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(input()).toHaveValue("Please rename this to total.");
});

it("keeps an expanded file expanded when remounted, as after a thread switch", async () => {
  const { tab } = setup({ paged: false });
  {
    const container = document.createElement("div");
    container.className = "flex h-[700px] w-[900px]";
    await using screen = await render(tab(0), { container });
    const expand = screen.getByRole("button", { name: "Expand diff", exact: true });
    await expect.element(expand).toHaveAttribute("aria-expanded", "false");
    await expand.click();
    await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  }

  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Collapse diff", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
});

it("comes back at the diff scroll position it left when remounted", async () => {
  const { tab } = setup({ paged: true });
  const surface = () => document.querySelector<HTMLElement>(".diff-render-surface")!;
  {
    await using screen = await render(tab(0), { container: pagedContainer() });
    await expect.element(screen.getByText("early-0.ts", { exact: true })).toBeVisible();
    surface().scrollTop = 600;
    surface().dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(surface().scrollTop).toBe(600));
  }

  await using screen = await render(tab(0), { container: pagedContainer() });
  await expect.element(screen.getByText(/\.ts$/).first()).toBeInTheDocument();
  await vi.waitFor(() => expect(surface().scrollTop).toBe(600));
});

it("groups files by intention, marks a whole group viewed, and filters viewed files", async () => {
  const { tab } = setup({ paged: false });
  localStorage.removeItem("t3code.pullRequestCodeGroupBy");
  localStorage.removeItem("t3code.pullRequestFileTreeOpen");
  localStorage.removeItem("t3code.pullRequestIntentionTreeOpen");
  mocks.withIntentionFiles = true;
  mocks.viewedPaths = new Set();
  mocks.intentionsVersion += 1;
  mocks.intentionsResult = {
    plan: {
      headSha: "head-sha-1",
      generatedAt: "2026-12-15T00:00:00.000Z",
      source: "fast",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-mini",
      },
      groups: [
        {
          id: "core-logic",
          title: "Require freezer capability in snapshot manifests across warm pools",
          summary:
            "Adds guest_features to snapshot manifests and enforces workload_freezer at manifest validation, boot-cache admission, warm pool reconciliation, and clone admission.",
          kind: "core",
          attention: {
            kind: "contract",
            note: "Compatibility is now feature-gated in the snapshot manifest; existing snapshots without guest_features are intentionally invalidated.",
          },
          files: [
            { path: "early-0.ts", note: "Core handler" },
            {
              path: "internal/sandbox/reconcile_warm_pool.go",
              note: "Skip warm pool entries that omit workload_freezer capability",
            },
            { path: "early-1.test.ts" },
          ],
          alsoTouches: [],
        },
        {
          id: "generated",
          title: "Generated output",
          summary: "Generated file.",
          kind: "mechanical",
          attention: null,
          files: [{ path: "early-2.generated.ts" }],
          alsoTouches: [],
        },
      ],
    },
    run: null,
    currentHeadSha: "head-sha-1",
  };
  const container = document.createElement("div");
  container.className = "flex h-[720px] w-[820px] bg-background text-foreground";
  await using screen = await render(<SharedTooltipProvider>{tab(0)}</SharedTooltipProvider>, {
    container,
  });

  await userEvent.click(screen.getByRole("button", { name: "Group by intention" }));
  const tablist = screen.getByRole("tablist", { name: "Pull request intention groups" });
  await expect.element(tablist).toBeVisible();
  await expect
    .element(
      screen.getByRole("tab", {
        name: /Require freezer capability in snapshot manifests across warm pools/,
      }),
    )
    .toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText(/Adds guest_features to snapshot manifests/)).toBeVisible();

  // Left sidebar content must stay contained within the resizable aside and never overlap the diff pane.
  await vi.waitFor(() => {
    const aside = container.querySelector("aside");
    const header = container.querySelector<HTMLElement>("[data-slot='pr-intention-group-header']");
    const diffSurface = container.querySelector<HTMLElement>(".diff-render-surface");
    expect(aside).not.toBeNull();
    expect(header).not.toBeNull();
    expect(diffSurface).not.toBeNull();
    expect(header!.getBoundingClientRect().right).toBeLessThanOrEqual(
      aside!.getBoundingClientRect().right + 1,
    );
    expect(aside!.getBoundingClientRect().right).toBeLessThanOrEqual(
      diffSurface!.getBoundingClientRect().left + 1,
    );
  });

  // File notes render inside the expanded diff sub-header rather than next to the filename.
  await userEvent.click(screen.getByRole("button", { name: "Expand all files" }));
  await expect
    .element(screen.getByText("Skip warm pool entries that omit workload_freezer capability"))
    .toBeVisible();
  await vi.waitFor(() => {
    const containers = Array.from(container.querySelectorAll("diffs-container"));
    const target = containers.find((el) =>
      el.shadowRoot?.querySelector("[data-title]")?.textContent?.includes("reconcile_warm_pool.go"),
    );
    const titleEl = target?.shadowRoot?.querySelector<HTMLElement>("[data-title]");
    const bdi = titleEl?.querySelector<HTMLElement>("bdi");
    expect(titleEl).toBeDefined();
    expect(bdi).not.toBeNull();
    expect(bdi!.getBoundingClientRect().width).toBeLessThanOrEqual(
      titleEl!.getBoundingClientRect().width,
    );
    expect(titleEl!.scrollWidth).toBeLessThanOrEqual(titleEl!.clientWidth);
    expect(container.querySelector("[data-intention-header-badge]")).toBeNull();
    const noteHeader = target?.querySelector<HTMLElement>("[data-file-intention-header]");
    expect(noteHeader?.textContent).toContain(
      "Skip warm pool entries that omit workload_freezer capability",
    );
  });
  await userEvent.click(screen.getByRole("button", { name: "Collapse all files" }));
  await expect
    .element(screen.getByText("Skip warm pool entries that omit workload_freezer capability"))
    .not.toBeVisible();

  // Hiding test files updates intention tab counts, sidebar tree, and diff view consistently.
  await userEvent.click(screen.getByRole("button", { name: "Hide test files" }));
  await expect
    .element(
      screen.getByRole("tab", {
        name: /Require freezer capability.*2 files/,
      }),
    )
    .toBeVisible();
  await expect.element(screen.getByText("0 / 3 viewed")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Hide test files" }));
  await expect
    .element(
      screen.getByRole("tab", {
        name: /Require freezer capability.*3 files/,
      }),
    )
    .toBeVisible();

  // Keyboard stepping moves to the next group tab and back.
  await userEvent.keyboard("]");
  await expect
    .element(screen.getByRole("tab", { name: /Generated output/ }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByText("Generated file.")).toBeVisible();
  await userEvent.keyboard("[[");
  await expect
    .element(
      screen.getByRole("tab", {
        name: /Require freezer capability in snapshot manifests across warm pools/,
      }),
    )
    .toHaveAttribute("aria-selected", "true");

  // Mark the active group viewed via the left group sidebar action.
  await userEvent.click(screen.getByRole("button", { name: "Mark group viewed" }).first());
  await vi.waitFor(() => {
    expect(mocks.viewedPaths?.has("early-0.ts")).toBe(true);
    expect(mocks.viewedPaths?.has("internal/sandbox/reconcile_warm_pool.go")).toBe(true);
    expect(mocks.viewedPaths?.has("early-1.test.ts")).toBe(true);
    expect(mocks.viewedPaths?.has("early-2.generated.ts")).toBe(false);
  });
  await expect.element(screen.getByRole("button", { name: "Unmark group" }).first()).toBeVisible();

  // Hiding viewed files keeps the group tabs visible and lets the reviewer jump to the next unviewed group.
  await userEvent.click(screen.getByRole("button", { name: "Hide viewed files" }));
  await expect.element(screen.getByText("No visible files in this intention group.")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Open Generated output" }));
  await expect
    .element(screen.getByRole("tab", { name: /Generated output/ }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(screen.getByText("early-2.generated.ts", { exact: true }).first())
    .toBeVisible();
});

it("shows live AI grouping progress in both the bar and the intention tree while running", async () => {
  const { tab } = setup({ paged: false });
  localStorage.removeItem("t3code.pullRequestCodeGroupBy");
  localStorage.removeItem("t3code.pullRequestFileTreeOpen");
  localStorage.removeItem("t3code.pullRequestIntentionTreeOpen");
  mocks.withIntentionFiles = true;
  mocks.viewedPaths = new Set();
  mocks.intentionsVersion += 1;
  mocks.intentionsResult = {
    plan: null,
    run: {
      _tag: "Running",
      headSha: "head-sha-1",
      startedAt: "2026-12-15T00:00:00.000Z",
      phase: "grouping",
      incremental: false,
      fileCount: 3,
      modelSelection: {
        instanceId: ProviderInstanceId.make("pi"),
        model: "anthropic/claude-sonnet-4-5",
      },
      streamStage: "thinking",
      streamChars: 1200,
    },
    currentHeadSha: "head-sha-1",
  };
  const container = document.createElement("div");
  container.className = "flex h-[720px] w-[1200px] bg-background text-foreground";
  await using screen = await render(<SharedTooltipProvider>{tab(0)}</SharedTooltipProvider>, {
    container,
  });

  await userEvent.click(screen.getByRole("button", { name: "Group by intention" }));
  await expect.element(screen.getByText("Thinking...")).toBeVisible();
  await expect.element(screen.getByText("Grouping 3 files...")).toBeVisible();
  await expect.element(screen.getByText("Thinking (1.2 KB)")).toBeVisible();
  await expect.element(screen.getByText("anthropic/claude-sonnet-4-5")).toBeVisible();
});

it("sends the active UI locale when auto-generating or refreshing mismatched-language intention groups", async () => {
  const { tab } = setup({ paged: false });
  localStorage.removeItem("t3code.pullRequestCodeGroupBy");
  localStorage.removeItem("t3code.pullRequestFileTreeOpen");
  localStorage.removeItem("t3code.pullRequestIntentionTreeOpen");
  mocks.withIntentionFiles = true;
  mocks.viewedPaths = new Set();
  mocks.intentionsVersion += 1;
  mocks.intentionsResult = {
    plan: {
      headSha: "head-sha-1",
      generatedAt: "2026-12-15T00:00:00.000Z",
      source: "fast",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-mini",
      },
      groups: [
        {
          id: "core-logic",
          title: "Legacy English group",
          summary: "Generated before locale tracking.",
          kind: "core",
          attention: null,
          files: [
            { path: "early-0.ts" },
            { path: "internal/sandbox/reconcile_warm_pool.go" },
            { path: "early-1.test.ts" },
            { path: "early-2.generated.ts" },
          ],
          alsoTouches: [],
        },
      ],
    },
    run: null,
    currentHeadSha: "head-sha-1",
  };
  const container = document.createElement("div");
  container.className = "flex h-[720px] w-[1040px] bg-background text-foreground";
  await using screen = await render(<SharedTooltipProvider>{tab(0)}</SharedTooltipProvider>, {
    container,
    locale: "zh",
  });

  await userEvent.click(screen.getByRole("button", { name: "按意图分组" }));
  await vi.waitFor(() => {
    expect(mocks.commandCalls).toEqual([
      expect.objectContaining({
        input: expect.objectContaining({
          repository: "owner/repo",
          number: 1,
          locale: "zh",
        }),
      }),
    ]);
  });
});

it("triggers on-demand per-file diff annotations from expanded headers and supports dismiss and hide toggles", async () => {
  const { tab } = setup({ paged: false });
  mocks.withIntentionFiles = true;
  mocks.viewedPaths = new Set();
  mocks.fileAnnotationsVersion += 1;
  mocks.fileAnnotationsResult = {
    currentHeadSha: "head-sha-1",
    files: [
      {
        path: "internal/sandbox/reconcile_warm_pool.go",
        headSha: "head-sha-1",
        patchHash: "abc123",
        generatedAt: "2026-12-15T00:00:00.000Z",
        locale: "en",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-mini",
        },
        annotations: [
          {
            side: "old",
            line: 1,
            kind: "contract",
            title: "Removes legacy fallback branch",
            body: "Old path allowed warm pools without workload freezer support.",
          },
          {
            side: "new",
            line: 1,
            kind: "risk",
            title: "Verify caller retries on skipped pool",
            body: "Ensure cold boot triggers when every warm entry is filtered out.",
          },
        ],
      },
    ],
  };

  const container = document.createElement("div");
  container.className = "flex h-[760px] w-[1120px] bg-background text-foreground";
  await using screen = await render(<SharedTooltipProvider>{tab(0)}</SharedTooltipProvider>, {
    container,
  });

  // Collapsed files never clutter headers with per-file annotation controls.
  expect(container.querySelector("[data-file-annotate-control]")).toBeNull();
  expect(container.querySelector("[data-ai-diff-annotation]")).toBeNull();

  // Expanding files reveals cached inline annotations and on-demand Annotate buttons for unannotated files.
  await userEvent.click(screen.getByRole("button", { name: "Expand all files" }));
  await expect.element(screen.getByText("Removes legacy fallback branch")).toBeVisible();
  await expect.element(screen.getByText("Verify caller retries on skipped pool")).toBeVisible();
  expect(container.querySelectorAll("[data-ai-diff-annotation]")).toHaveLength(2);

  // Clicking Annotate on an unannotated file sends path + UI locale without collapsing the file.
  await userEvent.click(screen.getByRole("button", { name: "Annotate" }).first());
  await vi.waitFor(() => {
    expect(mocks.commandCalls).toEqual([
      expect.objectContaining({
        input: expect.objectContaining({
          repository: "owner/repo",
          number: 1,
          path: "early-0.ts",
          locale: "en",
        }),
      }),
    ]);
  });

  // Dismissing a single annotation hides only that card and updates the file's counter to 1/2.
  await userEvent.click(screen.getByRole("button", { name: "Hide this annotation" }).first());
  await vi.waitFor(() => {
    expect(container.querySelectorAll("[data-ai-diff-annotation]")).toHaveLength(1);
  });
  await expect.element(screen.getByRole("button", { name: "Show 2 annotations" })).toBeVisible();

  // Clicking the file counter restores the dismissed annotation, and clicking again hides the file's annotations.
  await userEvent.click(screen.getByRole("button", { name: "Show 2 annotations" }));
  await vi.waitFor(() => {
    expect(container.querySelectorAll("[data-ai-diff-annotation]")).toHaveLength(2);
  });
  await userEvent.click(screen.getByRole("button", { name: "Hide 2 annotations" }));
  await vi.waitFor(() => {
    expect(container.querySelectorAll("[data-ai-diff-annotation]")).toHaveLength(0);
  });
  await userEvent.click(screen.getByRole("button", { name: "Show 2 annotations" }));
  await vi.waitFor(() => {
    expect(container.querySelectorAll("[data-ai-diff-annotation]")).toHaveLength(2);
  });

  // The global toolbar toggle hides and restores all AI diff annotations.
  await userEvent.click(screen.getByRole("button", { name: "Hide AI annotations" }));
  await vi.waitFor(() => {
    expect(container.querySelectorAll("[data-ai-diff-annotation]")).toHaveLength(0);
  });
  await userEvent.click(screen.getByRole("button", { name: "Show AI annotations" }));
  await vi.waitFor(() => {
    expect(container.querySelectorAll("[data-ai-diff-annotation]")).toHaveLength(2);
  });
});
