import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { render } from "../../../test/render";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";

import ReadOnlySourcePreview from "../files/ReadOnlySourcePreview";
import { resolveShadowCodePosition } from "./lspDomPosition";

describe("lspDomPosition in Pierre Shadow DOM", () => {
  it("maps pointer coordinates inside a rendered code row to 0-based LSP line and identifier offset", async () => {
    const source = "export function computeGreeting(name: string) {\n  return name;\n}\n";
    await getSyntaxHighlighterPromise("typescript");
    await using screen = await render(
      <div className="flex h-80 flex-col">
        <ReadOnlySourcePreview name="greet.ts" text={source} />
      </div>,
    );

    let root: ShadowRoot | null = null;
    await vi.waitFor(() => {
      root = screen.container.querySelector("diffs-container")?.shadowRoot ?? null;
      const firstRow = root?.querySelector<HTMLElement>('[data-line="1"]');
      expect(firstRow?.textContent).toContain("computeGreeting");
    });

    const row = root!.querySelector<HTMLElement>('[data-line="1"]')!;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let targetNode: Text | null = null;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (node.data.includes("computeGreeting")) {
        targetNode = node;
        break;
      }
    }
    expect(targetNode).not.toBeNull();
    const indexInNode = targetNode!.data.indexOf("computeGreeting");
    const range = document.createRange();
    range.setStart(targetNode!, indexInNode + 2);
    range.setEnd(targetNode!, indexInNode + 3);
    const rect = range.getBoundingClientRect();

    const resolved = resolveShadowCodePosition(
      screen.container,
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    expect(resolved).not.toBeNull();
    expect(resolved!.lineNumber).toBe(1);
    expect(resolved!.position).toEqual({ line: 0, character: source.indexOf("computeGreeting") });
    expect(resolved!.word).toBe("computeGreeting");
  });
});
