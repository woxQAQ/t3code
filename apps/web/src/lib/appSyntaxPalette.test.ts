import { getResolvedOrResolveTheme } from "@pierre/diffs";
import { BUILT_IN_THEMES, type ThemeAppearance } from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";

import {
  ALL_SYNTAX_CSS_VARIABLES,
  SYNTAX_ROLE_CSS_VARIABLES,
  applyAppSyntaxPalette,
  clearAppSyntaxPalette,
  deriveAppSyntaxVariables,
  matchBundledHighlightsThemeName,
} from "./appSyntaxPalette";
import { DIFF_THEME_NAMES } from "./diffRendering";
import {
  READABLE_DARK_THEME_NAME,
  READABLE_LIGHT_THEME_NAME,
  SYNTAX_CSS_VARIABLE_PREFIX,
  extractSyntaxColorsFromZedTheme,
} from "./readableSyntaxTheme";
import { getSyntaxHighlighterPromise } from "./syntaxHighlighting";
import {
  getThemeColorsForMode,
  getThemeSyntaxForMode,
  parseThemeFile,
  serializeThemeFile,
  themeColorToHex,
} from "../themePalette";
import { pairVsCodeThemes, parseVsCodeThemeFile } from "@t3tools/shared/vscodeThemeImport";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(first: string, second: string): number {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function createFakeRoot() {
  const properties = new Map<string, string>();
  return {
    properties,
    root: {
      style: {
        setProperty: (key: string, value: string) => properties.set(key, value),
        removeProperty: (key: string) => properties.delete(key),
      },
    } as unknown as HTMLElement,
  };
}

describe("CSS-variable-backed syntax themes", () => {
  it("emits clean --t3-syntax-* variables with fallbacks for both t3-light and t3-dark", async () => {
    const highlighter = await getSyntaxHighlighterPromise("typescript");
    const sample = `// comment\nexport const count = 42;\nfunction greet(name: string) { return \`hi \${name}\`; }\n`;

    for (const theme of [READABLE_LIGHT_THEME_NAME, READABLE_DARK_THEME_NAME] as const) {
      expect(Object.values(DIFF_THEME_NAMES)).toContain(theme);
      const { tokens } = highlighter.codeToTokens(sample, { lang: "typescript", theme });
      const colors = tokens
        .flat()
        .map((token) => token.color)
        .filter((color): color is string => typeof color === "string");

      expect(colors.length).toBeGreaterThan(5);
      for (const color of colors) {
        expect(color).toMatch(
          new RegExp(`^var\\(${SYNTAX_CSS_VARIABLE_PREFIX}[a-z-]+, #[0-9a-f]{6}\\)$`, "i"),
        );
      }
      expect(new Set(colors).size).toBeGreaterThan(4);

      const resolved = await getResolvedOrResolveTheme(theme, "highlights");
      expect(resolved.colors?.["editor.selectionBackground"]).toMatch(
        new RegExp(`^var\\(${SYNTAX_CSS_VARIABLE_PREFIX}editor-selection, #[0-9a-f]{6,8}\\)$`, "i"),
      );
      expect(resolved.colors?.["editorCursor.foreground"]).toMatch(
        new RegExp(`^var\\(${SYNTAX_CSS_VARIABLE_PREFIX}editor-cursor, #[0-9a-f]{6,8}\\)$`, "i"),
      );
    }
  });

  it("extracts syntax roles from bundled Highlights themes", async () => {
    const mocha = await getResolvedOrResolveTheme("catppuccin-mocha", "highlights");
    expect(mocha.zed).toBeDefined();
    const extracted = extractSyntaxColorsFromZedTheme(mocha.zed!);
    expect(extracted.keyword).toMatch(/^#[0-9a-f]{6}$/i);
    expect(extracted.string).toMatch(/^#[0-9a-f]{6}$/i);
    expect(extracted.function).toMatch(/^#[0-9a-f]{6}$/i);
    expect(extracted.comment).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe("deriveAppSyntaxVariables", () => {
  it("produces readable, distinct syntax tokens on every built-in theme in light and dark mode", () => {
    for (const theme of BUILT_IN_THEMES) {
      for (const mode of ["light", "dark"] as const satisfies ReadonlyArray<ThemeAppearance>) {
        const colors = getThemeColorsForMode(theme, mode);
        if (!colors) continue;

        const vars = deriveAppSyntaxVariables(colors, mode);
        const codeBg = themeColorToHex(colors.codeBackground)!;
        const canvasBg = themeColorToHex(colors.canvas)!;

        const EDITOR_CSS_VARIABLES = new Set([
          "--t3-syntax-editor-selection",
          "--t3-syntax-editor-active-line",
          "--t3-syntax-editor-cursor",
        ]);
        for (const variable of ALL_SYNTAX_CSS_VARIABLES) {
          if (EDITOR_CSS_VARIABLES.has(variable)) {
            expect(vars[variable], `${theme.id}:${mode}:${variable}`).toBeTruthy();
          } else {
            expect(vars[variable], `${theme.id}:${mode}:${variable}`).toMatch(/^#[0-9a-f]{6}$/i);
          }
        }

        // Primary syntax tokens stay readable against both codeBackground and canvas.
        for (const role of [
          "keyword",
          "string",
          "function",
          "type",
          "number",
          "variable",
        ] as const) {
          const tokenHex = vars[SYNTAX_ROLE_CSS_VARIABLES[role]]!;
          expect(
            contrast(tokenHex, codeBg),
            `${theme.id}:${mode}:${role} on codeBackground`,
          ).toBeGreaterThanOrEqual(4.45);
          expect(
            contrast(tokenHex, canvasBg),
            `${theme.id}:${mode}:${role} on canvas`,
          ).toBeGreaterThanOrEqual(4.45);
        }

        // Comment stays legible too.
        const commentHex = vars[SYNTAX_ROLE_CSS_VARIABLES.comment]!;
        const minComment = mode === "dark" ? 3.75 : 4.45;
        expect(contrast(commentHex, codeBg), `${theme.id}:${mode}:comment`).toBeGreaterThanOrEqual(
          minComment,
        );

        // Chromatic roles remain distinct rather than collapsing to one accent hue.
        const distinct = new Set([
          vars[SYNTAX_ROLE_CSS_VARIABLES.keyword],
          vars[SYNTAX_ROLE_CSS_VARIABLES.string],
          vars[SYNTAX_ROLE_CSS_VARIABLES.function],
          vars[SYNTAX_ROLE_CSS_VARIABLES.type],
          vars[SYNTAX_ROLE_CSS_VARIABLES.number],
        ]);
        expect(distinct.size).toBeGreaterThanOrEqual(4);
      }
    }
  });

  it("adapts syntax palette to the active app theme rather than emitting identical colors", () => {
    const groveDark = deriveAppSyntaxVariables(
      getThemeColorsForMode(
        BUILT_IN_THEMES.find((theme) => theme.id === "grove")!,
        "dark",
      )!,
      "dark",
    );
    const emberDark = deriveAppSyntaxVariables(
      getThemeColorsForMode(
        BUILT_IN_THEMES.find((theme) => theme.id === "ember")!,
        "dark",
      )!,
      "dark",
    );

    expect(groveDark[SYNTAX_ROLE_CSS_VARIABLES.string]).not.toBe(
      emberDark[SYNTAX_ROLE_CSS_VARIABLES.string],
    );
    expect(groveDark[SYNTAX_ROLE_CSS_VARIABLES.property]).not.toBe(
      emberDark[SYNTAX_ROLE_CSS_VARIABLES.property],
    );
  });

  it("applies and clears --t3-syntax-* variables cleanly on the document root", () => {
    const { root, properties } = createFakeRoot();
    const ocean = BUILT_IN_THEMES.find((theme) => theme.id === "ocean")!;
    applyAppSyntaxPalette(root, {
      theme: ocean,
      colors: getThemeColorsForMode(ocean, "dark")!,
      appearance: "dark",
    });

    expect(properties.size).toBe(ALL_SYNTAX_CSS_VARIABLES.length);
    const editorVariables = new Set([
      "--t3-syntax-editor-selection",
      "--t3-syntax-editor-active-line",
      "--t3-syntax-editor-cursor",
    ]);
    for (const variable of ALL_SYNTAX_CSS_VARIABLES) {
      if (editorVariables.has(variable)) {
        expect(properties.get(variable)).toBeTruthy();
      } else {
        expect(properties.get(variable)).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }

    clearAppSyntaxPalette(root);
    expect(properties.size).toBe(0);
  });
});

describe("matchBundledHighlightsThemeName", () => {
  it("matches bundled themes by id or label only when appearance agrees", () => {
    expect(matchBundledHighlightsThemeName("ovx-123", "Catppuccin Mocha", "dark")).toBe(
      "catppuccin-mocha",
    );
    expect(matchBundledHighlightsThemeName("ovx-123", "Catppuccin Mocha", "light")).toBeNull();
    expect(matchBundledHighlightsThemeName("ovx-456", "Catppuccin", "light")).toBe(
      "catppuccin-latte",
    );
    expect(matchBundledHighlightsThemeName("ovx-456", "Catppuccin", "dark")).toBe(
      "catppuccin-mocha",
    );
    expect(matchBundledHighlightsThemeName("tokyo-night-storm", "Tokyo Night Storm", "dark")).toBe(
      "tokyo-night",
    );
    expect(matchBundledHighlightsThemeName("ovx-789", "Rosé Pine", "light")).toBe("rose-pine-dawn");
    expect(matchBundledHighlightsThemeName("ovx-789", "Rosé Pine", "dark")).toBe("rose-pine");
    expect(matchBundledHighlightsThemeName("grove", "Grove", "dark")).toBeNull();
  });
});

describe("VS Code tokenColors syntax import", () => {
  it("extracts tokenColors and semanticTokenColors, pairs variants, and round-trips through ThemeFile", () => {
    const light = parseVsCodeThemeFile({
      name: "Studio Light",
      type: "light",
      colors: {
        "editor.background": "#ffffff",
        "editor.foreground": "#1f2328",
        focusBorder: "#0969da",
      },
      tokenColors: [
        {
          scope: ["comment", "punctuation.definition.comment"],
          settings: { foreground: "#57606a" },
        },
        { scope: "keyword, storage.type", settings: { foreground: "#cf222e" } },
        { scope: "string", settings: { foreground: "#0a3069" } },
        { scope: "entity.name.function", settings: { foreground: "#8250df" } },
      ],
    });
    const dark = parseVsCodeThemeFile({
      name: "Studio Dark",
      type: "dark",
      colors: {
        "editor.background": "#0d1117",
        "editor.foreground": "#e6edf3",
        focusBorder: "#58a6ff",
      },
      tokenColors: [
        { scope: "comment", settings: { foreground: "#8b949e" } },
        { scope: "keyword", settings: { foreground: "#ff7b72" } },
        { scope: "string", settings: { foreground: "#a5d6ff" } },
        { scope: "entity.name.function", settings: { foreground: "#d2a8ff" } },
      ],
    });

    expect(themeColorToHex(getThemeSyntaxForMode(light, "light")!.keyword!)).toBe("#cf222e");
    expect(themeColorToHex(getThemeSyntaxForMode(light, "light")!.string!)).toBe("#0a3069");
    expect(themeColorToHex(getThemeSyntaxForMode(light, "light")!.function!)).toBe("#8250df");
    expect(themeColorToHex(getThemeSyntaxForMode(dark, "dark")!.keyword!)).toBe("#ff7b72");
    expect(themeColorToHex(getThemeSyntaxForMode(dark, "dark")!.function!)).toBe("#d2a8ff");

    const [paired] = pairVsCodeThemes([light, dark]);
    expect(paired).toBeDefined();
    expect(themeColorToHex(getThemeSyntaxForMode(paired!, "light")!.keyword!)).toBe("#cf222e");
    expect(themeColorToHex(getThemeSyntaxForMode(paired!, "dark")!.keyword!)).toBe("#ff7b72");

    const restored = parseThemeFile(JSON.parse(serializeThemeFile(paired!)));
    expect(restored.syntax).toEqual(paired!.syntax);
  });
});
