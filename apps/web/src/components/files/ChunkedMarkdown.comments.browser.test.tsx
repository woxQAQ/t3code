import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { splitMarkdown } from "@t3tools/shared/markdownChunks";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import appCss from "~/index.css?inline";
import { useComposerDraftStore } from "~/composerDraftStore";

vi.mock("~/state/review", () => ({
  reviewEnvironment: {},
  readLoadedDiffPreviewPaths: () => null,
}));
vi.mock("~/state/vcs", () => ({
  vcsEnvironment: {},
  readLoadedVcsStatus: () => null,
}));

import { ChunkedMarkdown } from "./ChunkedMarkdown";

const environmentId = EnvironmentId.make("env-1");
const threadRef = {
  environmentId,
  threadId: ThreadId.make("thread-md-comments"),
};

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

describe("ChunkedMarkdown inline comments", () => {
  it("renders draft and submitted comments directly below the corresponding paragraph, list item, table row, and duplicate paragraph", async () => {
    useComposerDraftStore.getState().clearDraftThread(threadRef);
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };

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

    await using screen = await render(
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

    // 1. Select text in the first paragraph and open the draft inline directly below it.
    selectElementText(firstParagraph!, "repeated phrase");
    const commentButton = await vi.waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        "[data-markdown-selection-comment-button]",
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    expect(commentButton.textContent).toContain("L3");
    await userEvent.click(commentButton);

    const draftBox = await vi.waitFor(() => {
      const box = document.querySelector<HTMLElement>("[data-markdown-comment-draft]");
      expect(box).not.toBeNull();
      return box!;
    });
    // Draft must be mounted in a slot immediately after the first paragraph (BEFORE the list!).
    const draftSlot = firstParagraph!.nextElementSibling as HTMLElement | null;
    expect(draftSlot?.hasAttribute("data-markdown-comment-slot")).toBe(true);
    expect(draftSlot?.contains(draftBox)).toBe(true);
    expect(draftSlot!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      list.getBoundingClientRect().top + 2,
    );

    // 2. Submit the comment and verify it stays directly below the first paragraph.
    const textarea = draftBox.querySelector<HTMLTextAreaElement>("textarea")!;
    await userEvent.fill(textarea, "Clarify this opening sentence");
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));

    await vi.waitFor(() => {
      expect(document.querySelector("[data-markdown-comment-draft]")).toBeNull();
      const slot = firstParagraph!.nextElementSibling as HTMLElement | null;
      expect(slot?.hasAttribute("data-markdown-comment-slot")).toBe(true);
      expect(slot?.textContent).toContain("Clarify this opening sentence");
      expect(slot?.textContent).toContain("L3");
    });
    // Must not render in the bottom fallback container.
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
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));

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
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));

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
    await userEvent.click(screen.getByRole("button", { name: "Comment" }));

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
  });
});
