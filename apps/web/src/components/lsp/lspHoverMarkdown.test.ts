import { describe, expect, it } from "vite-plus/test";

import { parseHoverMarkdown } from "./lspHoverMarkdown";

describe("parseHoverMarkdown", () => {
  it("parses gopls-style hover with fenced code, dividers, doc prose, and link wrapping inline code", () => {
    const hover = [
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

    const blocks = parseHoverMarkdown(hover);
    expect(blocks.map((b) => b.kind)).toEqual([
      "code",
      "divider",
      "paragraph",
      "divider",
      "paragraph",
    ]);

    const codeBlock = blocks[0];
    expect(codeBlock?.kind).toBe("code");
    if (codeBlock?.kind === "code") {
      expect(codeBlock.language).toBe("go");
      expect(codeBlock.content).toContain("type PeerCredentials struct");
    }

    const linkParagraph = blocks[4];
    expect(linkParagraph?.kind).toBe("paragraph");
    if (linkParagraph?.kind === "paragraph") {
      expect(linkParagraph.children).toHaveLength(1);
      const link = linkParagraph.children[0];
      expect(link?.kind).toBe("link");
      if (link?.kind === "link") {
        expect(link.href).toBe("https://pkg.go.dev/example.com/api#PeerCredentials");
        expect(link.children.map((c) => c.kind)).toEqual(["code", "text"]);
        expect(link.children[0]?.kind === "code" ? link.children[0].value : "").toBe(
          "api.PeerCredentials",
        );
        expect(link.children[1]?.kind === "text" ? link.children[1].value : "").toBe(
          " on pkg.go.dev",
        );
      }
    }
  });

  it("strips unsafe javascript links while keeping readable label text", () => {
    const blocks = parseHoverMarkdown("See [click me](javascript:alert(1)) for details.");
    const para = blocks[0];
    expect(para?.kind).toBe("paragraph");
    if (para?.kind === "paragraph") {
      expect(para.children.some((c) => c.kind === "link")).toBe(false);
      expect(para.children.map((c) => (c.kind === "text" ? c.value : "")).join("")).toBe(
        "See click me for details.",
      );
    }
  });
});
