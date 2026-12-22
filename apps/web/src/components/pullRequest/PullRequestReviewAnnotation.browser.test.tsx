import {
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  type PullRequestDetailView,
  type PullRequestReviewThread,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { registerCommands } from "~/shortcuts/dispatcher";
import { act, render } from "../../../test/render";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { PullRequestComposer } from "./PullRequestComposer";
import { PendingReviewCommentCard, ReviewThreadCard } from "./PullRequestReviewAnnotation";
import { pullRequestReviewKey, usePullRequestReviewStore } from "./pullRequestReviewStore";

const thread: PullRequestReviewThread = {
  id: "thread",
  path: "a.ts",
  line: 3,
  side: "right",
  isResolved: false,
  isOutdated: false,
  comments: [
    {
      id: "comment",
      author: { login: "reviewer", name: null, avatarUrl: null },
      body: "Rename this.",
      createdAt: "2026-09-01T00:00:00Z",
      url: null,
    },
  ],
};

it("leaves IME keys in a review reply to the composition", async () => {
  const onReply = vi.fn(async () => true);
  await using screen = await render(
    <ReviewThreadCard
      thread={thread}
      workspaceRoot="/workspace"
      canReply
      canResolve={false}
      canReact={false}
      environmentId={EnvironmentId.make("environment")}
      reference={{ projectId: ProjectId.make("project"), repository: "owner/repo", number: 1 }}
      completionScope={null}
      pending={false}
      onReply={onReply}
      onLoadMore={async () => null}
      canEditComment={() => false}
      onEditComment={async () => false}
      onToggleResolved={() => {}}
      onReacted={() => {}}
    />,
  );
  const heard: Array<{ key: string; consumed: boolean }> = [];
  using _observer = {
    [Symbol.dispose]: registerCommands(
      {},
      { observe: (event, consumed) => heard.push({ key: event.key, consumed }) },
    ),
  };
  const reply = () => screen.getByRole("textbox", { name: "Reply to this conversation" });
  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  await reply().fill("Draft");

  for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const keys of [
      { key: "Escape" },
      { key: "Enter", ctrlKey: true },
      { key: "Enter", metaKey: true },
    ]) {
      const label = JSON.stringify({ ...keys, ...composing });
      const event = new KeyboardEvent("keydown", {
        ...keys,
        ...composing,
        bubbles: true,
        cancelable: true,
      });
      await act(() => reply().element().dispatchEvent(event));
      expect(event.defaultPrevented, label).toBe(false);
      // The pull requests page leaves on an Escape nothing consumed.
      expect(heard, label).toEqual([]);
      await expect.element(reply()).toHaveValue("Draft");
    }
  }
  expect(onReply).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  await expect.element(reply()).not.toBeInTheDocument();
  expect(heard).toEqual([]);

  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  await reply().fill("Draft");
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  expect(onReply).toHaveBeenCalledExactlyOnceWith("Draft");
});

it("lays a pending right-to-left comment out right to left, as its editor did", async () => {
  await using screen = await render(
    <PendingReviewCommentCard
      comment={{
        id: "pending",
        body: "يرجى إعادة تسمية `fetchUser` هنا.",
        path: "a.ts",
        position: { kind: "added", newLine: 3 },
      }}
      onRemove={() => {}}
    />,
  );
  const body = screen.getByText("يرجى إعادة تسمية `fetchUser` هنا.");
  await expect.element(body).toHaveAttribute("dir", "rtl");
});

it("keeps the indentation of a reply that opens with indented code", async () => {
  const onReply = vi.fn(async () => true);
  await using screen = await render(
    <ReviewThreadCard
      thread={thread}
      workspaceRoot="/workspace"
      canReply
      canResolve={false}
      canReact={false}
      environmentId={EnvironmentId.make("environment")}
      reference={{ projectId: ProjectId.make("project"), repository: "owner/repo", number: 1 }}
      completionScope={null}
      pending={false}
      onReply={onReply}
      onLoadMore={async () => null}
      canEditComment={() => false}
      onEditComment={async () => false}
      onToggleResolved={() => {}}
      onReacted={() => {}}
    />,
  );
  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  await screen
    .getByRole("textbox", { name: "Reply to this conversation" })
    .fill("\n    const name = user.name;\n    return name;\n\n");
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  // Four leading spaces open an indented code block on the host.
  expect(onReply).toHaveBeenCalledExactlyOnceWith("    const name = user.name;\n    return name;");
});

it("edits a pending review comment inline and keeps Escape from leaving the page", async () => {
  const onEdit = vi.fn();
  await using screen = await render(
    <PendingReviewCommentCard
      comment={{
        id: "pending-1",
        body: "Original note",
        path: "src/app.ts",
        position: { kind: "added", newLine: 12 },
      }}
      onEdit={onEdit}
      onRemove={() => {}}
    />,
  );
  const heard: Array<{ key: string; consumed: boolean }> = [];
  using _observer = {
    [Symbol.dispose]: registerCommands(
      {},
      { observe: (event, consumed) => heard.push({ key: event.key, consumed }) },
    ),
  };

  await screen.getByRole("button", { name: "Edit comment" }).click();
  const editor = screen.getByRole("textbox", { name: "Edit comment" });
  await expect.element(editor).toHaveValue("Original note");
  await editor.fill("Discarded edit");
  await userEvent.keyboard("{Escape}");
  await expect.element(editor).not.toBeInTheDocument();
  expect(onEdit).not.toHaveBeenCalled();
  expect(heard).toEqual([]);

  await screen.getByRole("button", { name: "Edit comment" }).click();
  await editor.fill("Updated note");
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  expect(onEdit).toHaveBeenCalledExactlyOnceWith("Updated note");
  await expect.element(editor).not.toBeInTheDocument();
});

it("lists, edits, discards, and jumps to pending review comments in the review composer", async () => {
  const reference = {
    projectId: ProjectId.make("project"),
    repository: "owner/repo",
    number: 7,
  };
  const reviewKey = pullRequestReviewKey(reference);
  usePullRequestReviewStore.setState({
    drafts: {
      [reviewKey]: [
        {
          id: "draft-1",
          path: "src/auth/session.ts",
          position: { kind: "added", newLine: 42 },
          body: "Check expiry before refreshing.",
        },
        {
          id: "draft-2",
          path: "src/api/client.ts",
          startPosition: { kind: "added", newLine: 10 },
          position: { kind: "added", newLine: 14 },
          body: "Retry transient 502 responses.",
        },
      ],
    },
    summaries: {},
    commentBodies: {},
  });
  const detail = {
    provider: SourceControlProviderKind.make("github"),
    projectId: reference.projectId,
    workspaceRoot: "/workspace",
    repository: reference.repository,
    number: reference.number,
    url: "https://github.com/owner/repo/pull/7",
    title: "Harden auth refresh",
    body: "",
    state: "open",
    isDraft: false,
    author: { login: "alice", name: "Alice", avatarUrl: null },
    baseBranch: "main",
    headBranch: "fix/auth",
    headSha: "abc1234",
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
    capabilities: {
      actions: [],
      comment: true,
      review: {
        inlineComment: true,
        rangeComment: true,
        verdicts: ["comment", "approve", "request-changes"],
      },
    },
    viewerPermissions: {
      actions: [],
      comment: true,
      verdicts: ["comment", "approve", "request-changes"],
    },
  } as unknown as PullRequestDetailView;
  const onOpenComment = vi.fn();

  await using screen = await render(
    <SharedTooltipProvider>
      <PullRequestComposer
        environmentId={EnvironmentId.make("environment")}
        reference={reference}
        detail={detail}
        shownHeadSha="abc1234"
        actionPending={false}
        onCommentAction={async () => ({ commentPosted: false })}
        onCommented={() => {}}
        onReviewSubmitted={() => {}}
        onOpenComment={onOpenComment}
      />
    </SharedTooltipProvider>,
  );

  await screen.getByRole("button", { name: /2 comments pending/ }).click();
  await expect.element(page.getByText("2 pending line comments")).toBeVisible();
  await expect.element(page.getByText("Check expiry before refreshing.")).toBeVisible();
  await expect.element(page.getByText("Retry transient 502 responses.")).toBeVisible();

  // Escape cancels an inline edit in the list without closing the review composer popover.
  await page.getByRole("button", { name: "Edit comment" }).first().click();
  const editor = page.getByRole("textbox", { name: "Edit comment" });
  await expect.element(editor).toHaveValue("Check expiry before refreshing.");
  await editor.fill("Temporary text");
  await userEvent.keyboard("{Escape}");
  await expect.element(editor).not.toBeInTheDocument();
  await expect.element(page.getByText("2 pending line comments")).toBeVisible();
  await expect.element(page.getByText("Check expiry before refreshing.")).toBeVisible();

  // Saving an inline edit updates the store and list immediately.
  await page.getByRole("button", { name: "Edit comment" }).first().click();
  await editor.fill("Verify expiry before refreshing.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(page.getByText("Verify expiry before refreshing.")).toBeVisible();
  expect(usePullRequestReviewStore.getState().drafts[reviewKey]?.[0]?.body).toBe(
    "Verify expiry before refreshing.",
  );

  // Discarding one item removes only that draft comment.
  await page.getByRole("button", { name: "Discard this comment" }).nth(1).click();
  await expect.element(page.getByText("1 pending line comment")).toBeVisible();
  await expect.element(page.getByText("Retry transient 502 responses.")).not.toBeInTheDocument();

  // Clicking a pending comment's location jumps to its file and line and closes the popover.
  await page.getByRole("button", { name: "Jump to src/auth/session.ts +42" }).click();
  expect(onOpenComment).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      id: "draft-1",
      path: "src/auth/session.ts",
      body: "Verify expiry before refreshing.",
    }),
  );
  await expect.element(page.getByText("1 pending line comment")).not.toBeVisible();
  usePullRequestReviewStore.setState({ drafts: {}, summaries: {}, commentBodies: {} });
});

it("keeps a reply typed while the previous one was sending", async () => {
  const sends: Array<(sent: boolean) => void> = [];
  const onReply = vi.fn(() => new Promise<boolean>((resolve) => sends.push(resolve)));
  await using screen = await render(
    <ReviewThreadCard
      thread={{ ...thread, id: "typing-while-sending" }}
      workspaceRoot="/workspace"
      canReply
      canResolve={false}
      canReact={false}
      environmentId={EnvironmentId.make("environment")}
      reference={{ projectId: ProjectId.make("project"), repository: "owner/repo", number: 1 }}
      completionScope={null}
      pending={false}
      onReply={onReply}
      onLoadMore={async () => null}
      canEditComment={() => false}
      onEditComment={async () => false}
      onToggleResolved={() => {}}
      onReacted={() => {}}
    />,
  );
  const reply = () => screen.getByRole("textbox", { name: "Reply to this conversation" });
  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  await reply().fill("First");
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await reply().fill("Second");
  await act(() => sends[0]?.(true));
  await expect.element(reply()).toHaveValue("Second");

  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await act(() => sends[1]?.(true));
  expect(onReply.mock.calls).toEqual([["First"], ["Second"]]);
  await expect.element(reply()).not.toBeInTheDocument();
});
