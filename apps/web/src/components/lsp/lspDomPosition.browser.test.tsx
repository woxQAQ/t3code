import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { render } from "../../../test/render";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";

import ReadOnlySourcePreview from "../files/ReadOnlySourcePreview";
import { LspHoverPopover } from "./LspHoverPopover";
import {
  LSP_LINK_HIGHLIGHT_NAME,
  resolveShadowCodePosition,
  setLspLinkHighlight,
} from "./lspDomPosition";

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
    expect(resolved!.wordRange?.toString()).toBe("computeGreeting");

    // Highlighting the resolved symbol range styles it as a clickable link and switches cursor to pointer.
    setLspLinkHighlight(window, resolved!.wordRange);
    resolved!.diffsContainer.dataset.lspJumpReady = "true";
    expect(CSS.highlights.has(LSP_LINK_HIGHLIGHT_NAME)).toBe(true);
    expect(getComputedStyle(row).cursor).toBe("pointer");

    setLspLinkHighlight(window, null);
    delete resolved!.diffsContainer.dataset.lspJumpReady;
    expect(CSS.highlights.has(LSP_LINK_HIGHLIGHT_NAME)).toBe(false);
  });

  it("renders Zed-style syntax-highlighted Go hover with dividers and inline code inside links", async () => {
    const hoverMarkdown = [
      "```go",
      "type PeerCredentials struct { // size=12 (0xc), class=16 (0x10)",
      "\tUID uint32",
      "\tGID uint32",
      "\tPID int32",
      "}",
      "```",
      "",
      "---",
      "",
      "PeerCredentials holds kernel-verified SO_PEERCRED identity extracted from a local Unix domain socket client connection.",
      "",
      "---",
      "",
      "[`api.PeerCredentials` on pkg.go.dev](https://pkg.go.dev/example.com/api#PeerCredentials)",
    ].join("\n");

    await getSyntaxHighlighterPromise("go");
    await using _screen = await render(
      <LspHoverPopover
        environmentId={EnvironmentId.make("env-1")}
        relativePath="pkg/api/cred.go"
        markdown={hoverMarkdown}
        anchorRect={new DOMRect(80, 120, 90, 20)}
        canNavigate
        onGoToDefinition={() => {}}
        onFindReferences={() => {}}
        onMouseEnter={() => {}}
        onMouseLeave={() => {}}
      />,
    );

    const popover = document.querySelector<HTMLElement>("[data-lsp-hover-popover]")!;
    expect(popover).not.toBeNull();
    await vi.waitFor(() => {
      const coloredTokens = popover.querySelectorAll("pre span[style*='color']");
      expect(coloredTokens.length).toBeGreaterThan(3);
    });

    expect(popover.querySelectorAll("hr")).toHaveLength(2);
    const link = popover.querySelector<HTMLAnchorElement>(
      "a[href='https://pkg.go.dev/example.com/api#PeerCredentials']",
    );
    expect(link).not.toBeNull();
    expect(link!.querySelector("code")?.textContent).toBe("api.PeerCredentials");
    expect(link!.textContent).toBe("api.PeerCredentials on pkg.go.dev");
  });
});
