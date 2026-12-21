import { describe, expect, it } from "vite-plus/test";
import type { LspDocumentSymbol } from "@t3tools/contracts";

import {
  filterLspDocumentSymbols,
  formatLspLocationLabel,
  identifierBoundsAtCharacter,
  lspPositionToOneBasedLine,
} from "./lsp.ts";

describe("client-runtime lsp helpers", () => {
  it("resolves identifier bounds and ignores whitespace or punctuation", () => {
    const line = "  const result = computeValue(fooBar);";
    expect(identifierBoundsAtCharacter(line, 0)).toBeNull();
    expect(identifierBoundsAtCharacter(line, 15)).toBeNull();
    expect(identifierBoundsAtCharacter(line, 10)).toEqual({
      start: 8,
      end: 14,
      word: "result",
    });
    expect(identifierBoundsAtCharacter(line, 20)).toEqual({
      start: 17,
      end: 29,
      word: "computeValue",
    });
    expect(identifierBoundsAtCharacter(line, 33)).toEqual({
      start: 30,
      end: 36,
      word: "fooBar",
    });
  });

  it("filters document symbols by fuzzy/prefix rank", () => {
    const zeroRange = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
    const symbols: ReadonlyArray<LspDocumentSymbol> = [
      {
        name: "WorkspaceLspService",
        kind: "class",
        range: zeroRange,
        selectionRange: zeroRange,
        depth: 0,
      },
      {
        name: "resolveTargetFile",
        kind: "function",
        range: zeroRange,
        selectionRange: zeroRange,
        depth: 1,
      },
      { name: "hover", kind: "method", range: zeroRange, selectionRange: zeroRange, depth: 1 },
    ];
    expect(filterLspDocumentSymbols(symbols, "").map((s) => s.name)).toEqual([
      "WorkspaceLspService",
      "resolveTargetFile",
      "hover",
    ]);
    expect(filterLspDocumentSymbols(symbols, "hov").map((s) => s.name)).toEqual(["hover"]);
    expect(filterLspDocumentSymbols(symbols, "lsp").map((s) => s.name)).toEqual([
      "WorkspaceLspService",
    ]);
  });

  it("formats 1-based line numbers for navigation", () => {
    expect(lspPositionToOneBasedLine({ line: 0, character: 5 })).toBe(1);
    expect(
      formatLspLocationLabel({
        path: "src/index.ts",
        range: { start: { line: 41, character: 2 }, end: { line: 41, character: 10 } },
      }),
    ).toBe("src/index.ts:42");
  });
});
