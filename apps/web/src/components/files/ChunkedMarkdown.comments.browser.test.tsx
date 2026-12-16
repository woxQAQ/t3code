import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { splitMarkdown } from "@t3tools/shared/markdownChunks";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import "~/index.css";
import { useComposerDraftStore } from "~/composerDraftStore";
import { isMacPlatform } from "~/lib/utils";
import { RightPanelSheet } from "../RightPanelSheet";

import { ChunkedMarkdown } from "./ChunkedMarkdown";

const environmentId = EnvironmentId.make("env-1");

function makeThreadRef(suffix: string) {
  return {
    environmentId,
    threadId: ThreadId.make(`thread-md-comments-${suffix}`),
  };
}

function selectElementText(element: Element, substring?: string): void {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const value = node.textContent ?? "";
    if (!substring || value.includes(substring)) {
      const start = substring ? value.indexOf(substring) : 0;
      const end = substring ? start + substring.length : value.length;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      return;
    }
    node = walker.nextNode();
  }
  throw new Error(`Could not find text "${substring ?? ""}" inside ${element.tagName}`);
}

async function openSelectionPopover(target: Element, substring?: string) {
  selectElementText(target, substring);
  const citeButton = await vi.waitFor(() => {
    const btn = document.querySelector<HTMLButtonElement>(
      "[data-markdown-selection-comment-button]",
    );
    expect(btn).not.toBeNull();
    return btn!;
  });
  await userEvent.click(citeButton);
  const popover = await vi.waitFor(() => {
    const el = document.querySelector<HTMLElement>("[data-markdown-comment-draft]");
    expect(el).not.toBeNull();
    return el!;
  });
  const textarea = popover.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Comment on selected text"]',
  )!;
  expect(textarea).not.toBeNull();
  return { citeButton, popover, textarea };
}

describe("ChunkedMarkdown inline comments", () => {
  it("opens a floating popover with highlight and anchors submitted comments below paragraph, list item, table row, and duplicate paragraph", async () => {
    const threadRef = makeThreadRef("anchoring");
    useComposerDraftStore.getState().clearDraftThread(threadRef);
    const onSendReviewComment = vi.fn();

    const contents = [
      "# Guide",
      "",
      "First paragraph with repeated phrase.",
      "",
      "- Alpha item",
      "  - Nested child",
      "- Beta item",
      "",
      "| Name | Value |",
      "| --- | --- |",
      "| row-one | 100 |",
      "| row-two | 200 |",
      "",
      "```ts",
      "const value = 42;",
      "```",
      "",
      "Second paragraph with repeated phrase.",
    ].join("\n");

    const split = splitMarkdown(contents);
    expect(split.chunks).toHaveLength(1);

    await using _screen = await render(
      <div style={{ height: 900, width: 760, display: "flex", flexDirection: "column" }}>
        <ChunkedMarkdown
          {...split}
          cwd="/workspace"
          relativePath="docs/guide.md"
          threadRef={threadRef}
          workspaceMutationId={null}
          commenting={{
            environmentId,
            composerDraftTarget: threadRef,
            onSendReviewComment,
          }}
        />
      </div>,
    );

    const paragraphs = await vi.waitFor(() => {
      const found = [...document.querySelectorAll<HTMLParagraphElement>(".chat-markdown > p")];
      expect(found).toHaveLength(2);
      return found;
    });
    const [firstParagraph, secondParagraph] = paragraphs;
    const list = document.querySelector<HTMLUListElement>(".chat-markdown > ul")!;
    expect(list).not.toBeNull();

    // 1. Select text in the first paragraph -> toolbar shows Cite + L3, clicking opens a floating popover (no inline slot yet).
    selectElementText(firstParagraph!, "repeated phrase");
    const commentButton = await vi.waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        "[data-markdown-selection-comment-button]",
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    expect(commentButton.textContent).toContain("Cite");
    expect(commentButton.textContent).toContain("L3");
    await userEvent.click(commentButton);

    const draftBox = await vi.waitFor(() => {
      const box = document.querySelector<HTMLElement>("[data-markdown-comment-draft]");
      expect(box).not.toBeNull();
      return box!;
    });
    expect(firstParagraph!.nextElementSibling).toBe(list);
    expect(document.querySelector("[data-markdown-comment-slot]")).toBeNull();
    if (typeof window.Highlight === "function" && window.CSS?.highlights) {
      expect(document.body.hasAttribute("data-citation-comment-highlights")).toBe(true);
      expect(window.CSS.highlights.get("t3-assistant-citation-comment")?.size).toBe(1);
    }

    const textarea = draftBox.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Comment on selected text"]',
    )!;
    expect(textarea.placeholder).toBe("Add an optional comment...");
    const saveButton = page.getByRole("button", { name: "Save" });
    const sendButton = page.getByRole("button", { name: "Send" });
    await expect.element(saveButton).toBeEnabled();
    await expect.element(sendButton).toBeEnabled();

    // 2. Submit the comment and verify the popover & highlight close and the card anchors directly below the first paragraph.
    await userEvent.fill(textarea, "Clarify this opening sentence");
    await userEvent.click(saveButton);

    await vi.waitFor(() => {
      expect(document.querySelector("[data-markdown-comment-draft]")).toBeNull();
      if (typeof window.Highlight === "function" && window.CSS?.highlights) {
        expect(document.body.hasAttribute("data-citation-comment-highlights")).toBe(false);
      }
      const slot = firstParagraph!.nextElementSibling as HTMLElement | null;
      expect(slot?.hasAttribute("data-markdown-comment-slot")).toBe(true);
      expect(slot?.textContent).toContain("Clarify this opening sentence");
      expect(slot?.textContent).toContain("L3");
    });
    expect(document.querySelector("[data-markdown-comment-fallback]")).toBeNull();

    // 3. Select the same duplicate phrase in the SECOND paragraph (L18) and confirm it anchors below paragraph 2 (not L3!).
    selectElementText(secondParagraph!, "repeated phrase");
    const secondButton = await vi.waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        "[data-markdown-selection-comment-button]",
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    expect(secondButton.textContent).toContain("L18");
    await userEvent.click(secondButton);
    const secondDraft = await vi.waitFor(() => {
      const box = document.querySelector<HTMLElement>("[data-markdown-comment-draft]");
      expect(box).not.toBeNull();
      return box!;
    });
    await userEvent.fill(secondDraft.querySelector("textarea")!, "Update closing note");
    await userEvent.click(page.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => {
      const slot2 = secondParagraph!.nextElementSibling as HTMLElement | null;
      expect(slot2?.hasAttribute("data-markdown-comment-slot")).toBe(true);
      expect(slot2?.textContent).toContain("Update closing note");
      expect(slot2?.textContent).toContain("L18");
    });

    // 4. Comment on the first table body row (`row-one`, L11) and verify it inserts a comment row right below it (above `row-two`).
    const bodyRows = [...document.querySelectorAll<HTMLTableRowElement>(".chat-markdown tbody tr")];
    expect(bodyRows).toHaveLength(2);
    const [rowOne, rowTwo] = bodyRows;
    selectElementText(rowOne!, "row-one");
    const rowButton = await vi.waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        "[data-markdown-selection-comment-button]",
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    expect(rowButton.textContent).toContain("L11");
    await userEvent.click(rowButton);
    const rowDraft = await vi.waitFor(() => {
      const box = document.querySelector<HTMLElement>("[data-markdown-comment-draft]");
      expect(box).not.toBeNull();
      return box!;
    });
    await userEvent.fill(rowDraft.querySelector("textarea")!, "Check row-one value");
    await userEvent.click(page.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => {
      const commentRow = rowOne!.nextElementSibling as HTMLElement | null;
      expect(commentRow?.hasAttribute("data-markdown-comment-row")).toBe(true);
      expect(commentRow?.nextElementSibling).toBe(rowTwo);
      expect(commentRow?.textContent).toContain("Check row-one value");
    });

    // 5. Comment on the parent list item (`Alpha item`, L5) and verify it sits BEFORE the nested child list.
    const topItems = [...list.children].filter((el): el is HTMLLIElement => el.tagName === "LI");
    const alphaItem = topItems[0]!;
    const nestedList = alphaItem.querySelector("ul")!;
    selectElementText(alphaItem, "Alpha item");
    const listButton = await vi.waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        "[data-markdown-selection-comment-button]",
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    expect(listButton.textContent).toContain("L5");
    await userEvent.click(listButton);
    const listDraft = await vi.waitFor(() => {
      const box = document.querySelector<HTMLElement>("[data-markdown-comment-draft]");
      expect(box).not.toBeNull();
      return box!;
    });
    await userEvent.fill(listDraft.querySelector("textarea")!, "Parent item note");
    await userEvent.click(page.getByRole("button", { name: "Save" }));

    await vi.waitFor(() => {
      const slotBeforeNested = nestedList.previousElementSibling as HTMLElement | null;
      expect(slotBeforeNested?.hasAttribute("data-markdown-comment-slot")).toBe(true);
      expect(slotBeforeNested?.textContent).toContain("Parent item note");
    });

    // 6. Delete the first paragraph's comment and confirm its slot is removed cleanly.
    const firstDeleteButton = firstParagraph!.nextElementSibling!.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete comment"]',
    )!;
    await userEvent.click(firstDeleteButton);
    await vi.waitFor(() => {
      expect(firstParagraph!.nextElementSibling).toBe(list);
    });
    expect(onSendReviewComment).not.toHaveBeenCalled();
  });

  it("saves an optional empty comment as a file excerpt without rendering an inline card", async () => {
    const threadRef = makeThreadRef("optional-empty");
    useComposerDraftStore.getState().clearDraftThread(threadRef);
    const split = splitMarkdown("Alpha line.\n\nBeta line.");

    await using _screen = await render(
      <div style={{ height: 500, width: 700, display: "flex", flexDirection: "column" }}>
        <ChunkedMarkdown
          {...split}
          cwd="/workspace"
          relativePath="docs/notes.md"
          threadRef={threadRef}
          workspaceMutationId={null}
          commenting={{
            environmentId,
            composerDraftTarget: threadRef,
          }}
        />
      </div>,
    );

    const paragraph = await vi.waitFor(() => {
      const el = document.querySelector<HTMLParagraphElement>(".chat-markdown > p");
      expect(el).not.toBeNull();
      return el!;
    });
    const { textarea } = await openSelectionPopover(paragraph, "Alpha line.");
    textarea.focus();
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() => {
      expect(document.querySelector("[data-markdown-comment-draft]")).toBeNull();
      const comments =
        useComposerDraftStore.getState().getComposerDraft(threadRef)?.reviewComments ?? [];
      expect(comments).toHaveLength(1);
      expect(comments[0]).toMatchObject({
        filePath: "docs/notes.md",
        sectionId: "file:docs/notes.md",
        sectionTitle: "File excerpt",
        rangeLabel: "L1",
        text: "",
      });
    });
    expect(document.querySelector("[data-markdown-comment-slot]")).toBeNull();
  });

  it("supports Save and Send via both the Send button and Mod+Enter", async () => {
    const threadRef = makeThreadRef("send");
    useComposerDraftStore.getState().clearDraftThread(threadRef);
    const onSendReviewComment = vi.fn();
    const split = splitMarkdown("First line.\n\nSecond line.");

    await using _screen = await render(
      <div style={{ height: 500, width: 700, display: "flex", flexDirection: "column" }}>
        <ChunkedMarkdown
          {...split}
          cwd="/workspace"
          relativePath="docs/send.md"
          threadRef={threadRef}
          workspaceMutationId={null}
          commenting={{
            environmentId,
            composerDraftTarget: threadRef,
            onSendReviewComment,
          }}
        />
      </div>,
    );

    const paragraphs = await vi.waitFor(() => {
      const els = [...document.querySelectorAll<HTMLParagraphElement>(".chat-markdown > p")];
      expect(els).toHaveLength(2);
      return els;
    });

    const first = await openSelectionPopover(paragraphs[0]!, "First line.");
    await userEvent.fill(first.textarea, "Tighten this intro");
    await userEvent.click(page.getByRole("button", { name: "Send" }));

    await vi.waitFor(() => {
      expect(document.querySelector("[data-markdown-comment-draft]")).toBeNull();
      expect(onSendReviewComment).toHaveBeenCalledTimes(1);
    });
    expect(onSendReviewComment.mock.calls[0]?.[0]).toMatchObject({
      filePath: "docs/send.md",
      rangeLabel: "L1",
      text: "Tighten this intro",
    });

    const second = await openSelectionPopover(paragraphs[1]!, "Second line.");
    second.textarea.focus();
    await userEvent.keyboard(
      isMacPlatform(navigator.platform) ? "{Meta>}{Enter}{/Meta}" : "{Control>}{Enter}{/Control}",
    );

    await vi.waitFor(() => {
      expect(document.querySelector("[data-markdown-comment-draft]")).toBeNull();
      expect(onSendReviewComment).toHaveBeenCalledTimes(2);
    });
    expect(onSendReviewComment.mock.calls[1]?.[0]).toMatchObject({
      filePath: "docs/send.md",
      sectionTitle: "File excerpt",
      rangeLabel: "L3",
      text: "",
    });
  });

  it("confirms before discarding a typed comment and keeps RightPanelSheet open on Escape", async () => {
    const threadRef = makeThreadRef("escape-sheet");
    useComposerDraftStore.getState().clearDraftThread(threadRef);
    const onCloseSheet = vi.fn();
    const split = splitMarkdown("Sheet paragraph.");

    await using _screen = await render(
      <RightPanelSheet animationDurationMs={0} open onClose={onCloseSheet}>
        <div style={{ height: 500, width: 420, display: "flex", flexDirection: "column" }}>
          <ChunkedMarkdown
            {...split}
            cwd="/workspace"
            relativePath="docs/sheet.md"
            threadRef={threadRef}
            workspaceMutationId={null}
            commenting={{
              environmentId,
              composerDraftTarget: threadRef,
            }}
          />
        </div>
      </RightPanelSheet>,
    );

    const paragraph = await vi.waitFor(() => {
      const el = document.querySelector<HTMLParagraphElement>(".chat-markdown > p");
      expect(el).not.toBeNull();
      return el!;
    });

    const first = await openSelectionPopover(paragraph, "Sheet paragraph.");
    await userEvent.fill(first.textarea, "Needs clarification");
    first.textarea.focus();

    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Discard your comment?")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Keep editing" })).toHaveFocus();
    expect(onCloseSheet).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Discard your comment?")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(first.textarea);
    expect(onCloseSheet).not.toHaveBeenCalled();

    await userEvent.click(page.getByRole("button", { name: "Cancel" }));
    await userEvent.click(page.getByRole("button", { name: "Discard" }));
    await vi.waitFor(() => {
      expect(document.querySelector("[data-markdown-comment-draft]")).toBeNull();
    });
    expect(
      useComposerDraftStore.getState().getComposerDraft(threadRef)?.reviewComments ?? [],
    ).toEqual([]);
    expect(onCloseSheet).not.toHaveBeenCalled();

    // Clean Escape closes only the popover, not the enclosing RightPanelSheet.
    const clean = await openSelectionPopover(paragraph, "Sheet paragraph.");
    clean.textarea.focus();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(document.querySelector("[data-markdown-comment-draft]")).toBeNull();
    });
    expect(onCloseSheet).not.toHaveBeenCalled();
  });

  it("auto-saves non-empty drafts and dismisses empty drafts on outside click", async () => {
    const threadRef = makeThreadRef("outside-click");
    useComposerDraftStore.getState().clearDraftThread(threadRef);
    const split = splitMarkdown("First outside line.\n\nSecond outside line.");

    await using _screen = await render(
      <div>
        <button type="button">Outside target</button>
        <div style={{ height: 500, width: 700, display: "flex", flexDirection: "column" }}>
          <ChunkedMarkdown
            {...split}
            cwd="/workspace"
            relativePath="docs/outside.md"
            threadRef={threadRef}
            workspaceMutationId={null}
            commenting={{
              environmentId,
              composerDraftTarget: threadRef,
            }}
          />
        </div>
      </div>,
    );

    const paragraphs = await vi.waitFor(() => {
      const els = [...document.querySelectorAll<HTMLParagraphElement>(".chat-markdown > p")];
      expect(els).toHaveLength(2);
      return els;
    });

    await openSelectionPopover(paragraphs[0]!, "First outside line.");
    await userEvent.click(page.getByRole("button", { name: "Outside target" }));
    await vi.waitFor(() => {
      expect(document.querySelector("[data-markdown-comment-draft]")).toBeNull();
    });
    expect(
      useComposerDraftStore.getState().getComposerDraft(threadRef)?.reviewComments ?? [],
    ).toEqual([]);

    const second = await openSelectionPopover(paragraphs[1]!, "Second outside line.");
    await userEvent.fill(second.textarea, "Saved on blur");
    await userEvent.click(page.getByRole("button", { name: "Outside target" }));
    await vi.waitFor(() => {
      expect(document.querySelector("[data-markdown-comment-draft]")).toBeNull();
      const slot = paragraphs[1]!.nextElementSibling as HTMLElement | null;
      expect(slot?.hasAttribute("data-markdown-comment-slot")).toBe(true);
      expect(slot?.textContent).toContain("Saved on blur");
    });
    expect(
      useComposerDraftStore.getState().getComposerDraft(threadRef)?.reviewComments,
    ).toHaveLength(1);
  });
});
