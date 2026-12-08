import { getResolvedOrResolveTheme } from "@pierre/diffs";
import {
  THEME_SYNTAX_ROLES,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
  type ThemeSyntaxColors,
  type ThemeSyntaxRole,
} from "@t3tools/shared/themePalettes";
import "culori/css";
import { converter, parse } from "culori/fn";

import {
  SYNTAX_CSS_VARIABLE_PREFIX,
  SYNTAX_ROLE_TO_CSS_TOKEN,
  extractSyntaxColorsFromZedTheme,
  type SyntaxCssToken,
} from "./readableSyntaxTheme";

type RgbColor = { r: number; g: number; b: number };
type OklchColor = { L: number; C: number; h: number };

const convertToOklch = converter("oklch");

export const SYNTAX_ROLE_CSS_VARIABLES: Readonly<Record<ThemeSyntaxRole, string>> =
  Object.fromEntries(
    THEME_SYNTAX_ROLES.map((role) => [
      role,
      `${SYNTAX_CSS_VARIABLE_PREFIX}${SYNTAX_ROLE_TO_CSS_TOKEN[role]}`,
    ]),
  ) as Record<ThemeSyntaxRole, string>;

const EXTRA_SYNTAX_CSS_TOKENS: ReadonlyArray<SyntaxCssToken> = [
  "background",
  "foreground",
  "link",
  "editor-selection",
  "editor-active-line",
  "editor-cursor",
];

export const ALL_SYNTAX_CSS_VARIABLES: ReadonlyArray<string> = [
  ...EXTRA_SYNTAX_CSS_TOKENS.map((token) => `${SYNTAX_CSS_VARIABLE_PREFIX}${token}`),
  ...Object.values(SYNTAX_ROLE_CSS_VARIABLES),
];

const BUNDLED_HIGHLIGHTS_THEMES: ReadonlyMap<string, ThemeAppearance> = new Map([
  ["andromeeda", "dark"],
  ["aurora-x", "dark"],
  ["ayu-dark", "dark"],
  ["ayu-light", "light"],
  ["ayu-mirage", "dark"],
  ["catppuccin-frappe", "dark"],
  ["catppuccin-latte", "light"],
  ["catppuccin-macchiato", "dark"],
  ["catppuccin-mocha", "dark"],
  ["dark-plus", "dark"],
  ["dracula", "dark"],
  ["dracula-soft", "dark"],
  ["everforest-dark", "dark"],
  ["everforest-light", "light"],
  ["github-dark", "dark"],
  ["github-dark-default", "dark"],
  ["github-dark-dimmed", "dark"],
  ["github-dark-high-contrast", "dark"],
  ["github-light", "light"],
  ["github-light-default", "light"],
  ["github-light-high-contrast", "light"],
  ["gruvbox-dark-hard", "dark"],
  ["gruvbox-dark-medium", "dark"],
  ["gruvbox-dark-soft", "dark"],
  ["gruvbox-light-hard", "light"],
  ["gruvbox-light-medium", "light"],
  ["gruvbox-light-soft", "light"],
  ["horizon", "dark"],
  ["horizon-bright", "light"],
  ["houston", "dark"],
  ["kanagawa-dragon", "dark"],
  ["kanagawa-lotus", "light"],
  ["kanagawa-wave", "dark"],
  ["laserwave", "dark"],
  ["light-plus", "light"],
  ["material-theme", "dark"],
  ["material-theme-darker", "dark"],
  ["material-theme-lighter", "light"],
  ["material-theme-ocean", "dark"],
  ["material-theme-palenight", "dark"],
  ["min-dark", "dark"],
  ["min-light", "light"],
  ["monokai", "dark"],
  ["night-owl", "dark"],
  ["night-owl-light", "light"],
  ["nord", "dark"],
  ["one-dark-pro", "dark"],
  ["one-light", "light"],
  ["pierre-dark-protanopia-deuteranopia", "dark"],
  ["pierre-dark-soft", "dark"],
  ["pierre-dark-tritanopia", "dark"],
  ["pierre-dark-vibrant", "dark"],
  ["pierre-light-protanopia-deuteranopia", "light"],
  ["pierre-light-soft", "light"],
  ["pierre-light-tritanopia", "light"],
  ["pierre-light-vibrant", "light"],
  ["plastic", "dark"],
  ["poimandres", "dark"],
  ["rose-pine", "dark"],
  ["rose-pine-dawn", "light"],
  ["rose-pine-moon", "dark"],
  ["slack-dark", "dark"],
  ["slack-ochin", "light"],
  ["snazzy-light", "light"],
  ["solarized-dark", "dark"],
  ["solarized-light", "light"],
  ["synthwave-84", "dark"],
  ["tokyo-night", "dark"],
  ["vesper", "dark"],
  ["vitesse-black", "dark"],
  ["vitesse-dark", "dark"],
  ["vitesse-light", "light"],
]);

const BUNDLED_THEME_ALIASES: Readonly<Record<string, Partial<Record<ThemeAppearance, string>>>> = {
  ayu: { light: "ayu-light", dark: "ayu-dark" },
  catppuccin: { light: "catppuccin-latte", dark: "catppuccin-mocha" },
  "dracula-official": { dark: "dracula" },
  "dracula-theme": { dark: "dracula" },
  everforest: { light: "everforest-light", dark: "everforest-dark" },
  github: { light: "github-light-default", dark: "github-dark-default" },
  gruvbox: { light: "gruvbox-light-medium", dark: "gruvbox-dark-medium" },
  "gruvbox-dark": { dark: "gruvbox-dark-medium" },
  "gruvbox-light": { light: "gruvbox-light-medium" },
  kanagawa: { light: "kanagawa-lotus", dark: "kanagawa-wave" },
  "material-theme": { light: "material-theme-lighter", dark: "material-theme" },
  "night-owl": { light: "night-owl-light", dark: "night-owl" },
  "nord-dark": { dark: "nord" },
  "one-dark": { dark: "one-dark-pro" },
  "one-dark-pro-darker": { dark: "one-dark-pro" },
  "one-dark-pro-flat": { dark: "one-dark-pro" },
  "rose-pine": { light: "rose-pine-dawn", dark: "rose-pine" },
  "rose-pine-main": { dark: "rose-pine" },
  solarized: { light: "solarized-light", dark: "solarized-dark" },
  "tokyo-night-dark": { dark: "tokyo-night" },
  "tokyo-night-storm": { dark: "tokyo-night" },
  tokyonight: { dark: "tokyo-night" },
  vitesse: { light: "vitesse-light", dark: "vitesse-dark" },
};

function normalizeSlug(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Matches a custom/imported theme's id or label to a bundled Highlights theme with the same
 * appearance. Lets previously-imported popular themes (Catppuccin, Tokyo Night, Gruvbox, etc.)
 * inherit their authentic syntax palette without requiring re-import.
 */
export function matchBundledHighlightsThemeName(
  themeId: string,
  label: string,
  appearance: ThemeAppearance,
): string | null {
  const candidates = new Set<string>();
  for (const raw of [themeId, label]) {
    const slug = normalizeSlug(raw);
    if (!slug) continue;
    candidates.add(slug);
    candidates.add(slug.replace(/-vscode$/, ""));
    candidates.add(`${slug}-${appearance}`);
  }
  for (const candidate of candidates) {
    const bundledAppearance = BUNDLED_HIGHLIGHTS_THEMES.get(candidate);
    if (bundledAppearance === appearance) return candidate;
    const aliased = BUNDLED_THEME_ALIASES[candidate]?.[appearance];
    if (aliased && BUNDLED_HIGHLIGHTS_THEMES.get(aliased) === appearance) return aliased;
  }
  return null;
}

function parseColorOklch(value: string | undefined): OklchColor | null {
  if (!value) return null;
  const parsed = parse(value.trim());
  if (!parsed) return null;
  const oklch = convertToOklch(parsed);
  const L = oklch.l ?? 0;
  const C = oklch.c ?? 0;
  const h = oklch.h ?? 0;
  if (![L, C, h].every(Number.isFinite)) return null;
  return {
    L: Math.min(1, Math.max(0, L)),
    C: Math.max(0, C),
    h: ((h % 360) + 360) % 360,
  };
}

function linearChannelToSrgb(channel: number, round = true): number {
  const c = channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
  const srgb = Math.min(1, Math.max(0, c)) * 255;
  return round ? Math.round(srgb) : srgb;
}

function oklchToLinearRgb({ L, C, h }: OklchColor): { r: number; g: number; b: number } {
  const hr = (h * Math.PI) / 180;
  const a = C * Math.cos(hr);
  const bb = C * Math.sin(hr);
  const l = (L + 0.3963377774 * a + 0.2158037573 * bb) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * bb) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * bb) ** 3;
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

function mapToSrgbGamut(color: OklchColor): OklchColor {
  const inGamut = (C: number) => {
    const linear = oklchToLinearRgb({ ...color, C });
    return [linear.r, linear.g, linear.b].every((ch) => ch >= -0.0001 && ch <= 1.0001);
  };
  if (inGamut(color.C)) return color;
  let low = 0;
  let high = color.C;
  for (let step = 0; step < 18; step += 1) {
    const mid = (low + high) / 2;
    if (inGamut(mid)) low = mid;
    else high = mid;
  }
  return { ...color, C: low };
}

function oklchToRgb(color: OklchColor, round = true): RgbColor {
  const linear = oklchToLinearRgb(mapToSrgbGamut(color));
  return {
    r: linearChannelToSrgb(linear.r, round),
    g: linearChannelToSrgb(linear.g, round),
    b: linearChannelToSrgb(linear.b, round),
  };
}

function rgbToHex(color: RgbColor): string {
  return `#${[color.r, color.g, color.b]
    .map((ch) =>
      Math.round(Math.min(255, Math.max(0, ch)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function mixRgb(base: RgbColor, overlay: RgbColor, amount: number): RgbColor {
  return {
    r: base.r + (overlay.r - base.r) * amount,
    g: base.g + (overlay.g - base.g) * amount,
    b: base.b + (overlay.b - base.b) * amount,
  };
}

function relativeLuminance(color: RgbColor): number {
  const linearize = (ch: number) => {
    const value = ch / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(color.r) + 0.7152 * linearize(color.g) + 0.0722 * linearize(color.b);
}

function contrastRatio(first: RgbColor, second: RgbColor): number {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function minContrastAgainst(color: RgbColor, surfaces: ReadonlyArray<RgbColor>): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (const surface of surfaces) {
    const ratio = contrastRatio(color, surface);
    if (ratio < lowest) lowest = ratio;
  }
  return lowest;
}

function solveReadableOklch(
  base: OklchColor,
  surfaces: ReadonlyArray<RgbColor>,
  minContrast: number,
  direction: "lighter" | "darker",
): string {
  const initialRgb = oklchToRgb(base);
  if (minContrastAgainst(initialRgb, surfaces) >= minContrast) {
    return rgbToHex(initialRgb);
  }
  let low = direction === "lighter" ? base.L : 0;
  let high = direction === "lighter" ? 1 : base.L;
  let best: OklchColor = { ...base, L: direction === "lighter" ? high : low };
  for (let step = 0; step < 18; step += 1) {
    const mid = (low + high) / 2;
    const candidate = { ...base, L: mid };
    if (minContrastAgainst(oklchToRgb(candidate), surfaces) >= minContrast) {
      best = candidate;
      if (direction === "lighter") high = mid;
      else low = mid;
    } else {
      if (direction === "lighter") low = mid;
      else high = mid;
    }
  }
  return rgbToHex(oklchToRgb(best));
}

function hueDelta(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

function lerpHue(from: number, to: number, weight: number): number {
  return (((from + hueDelta(from, to) * weight) % 360) + 360) % 360;
}

function mixOklab(first: OklchColor, second: OklchColor, weight: number): OklchColor {
  const rad1 = (first.h * Math.PI) / 180;
  const rad2 = (second.h * Math.PI) / 180;
  const L = first.L + (second.L - first.L) * weight;
  const a = first.C * Math.cos(rad1) * (1 - weight) + second.C * Math.cos(rad2) * weight;
  const b = first.C * Math.sin(rad1) * (1 - weight) + second.C * Math.sin(rad2) * weight;
  return {
    L: Math.min(1, Math.max(0, L)),
    C: Math.hypot(a, b),
    h: (((Math.atan2(b, a) * 180) / Math.PI) + 360) % 360,
  };
}

type ChromaticSyntaxRole = Exclude<ThemeSyntaxRole, "comment" | "punctuation" | "parameter">;

const BASE_SYNTAX_ANCHORS: Readonly<
  Record<ThemeAppearance, Readonly<Record<ChromaticSyntaxRole, OklchColor>>>
> = {
  light: {
    keyword: { L: 0.49, C: 0.175, h: 356 },
    tag: { L: 0.5, C: 0.165, h: 28 },
    variable: { L: 0.5, C: 0.135, h: 52 },
    variableBuiltin: { L: 0.5, C: 0.13, h: 68 },
    constant: { L: 0.49, C: 0.125, h: 86 },
    string: { L: 0.48, C: 0.14, h: 148 },
    attribute: { L: 0.47, C: 0.13, h: 164 },
    stringEscape: { L: 0.47, C: 0.12, h: 184 },
    operator: { L: 0.48, C: 0.13, h: 208 },
    number: { L: 0.46, C: 0.135, h: 220 },
    property: { L: 0.48, C: 0.145, h: 244 },
    decorator: { L: 0.46, C: 0.15, h: 256 },
    function: { L: 0.47, C: 0.175, h: 284 },
    type: { L: 0.48, C: 0.165, h: 316 },
  },
  dark: {
    keyword: { L: 0.74, C: 0.175, h: 358 },
    tag: { L: 0.76, C: 0.155, h: 32 },
    variable: { L: 0.8, C: 0.135, h: 58 },
    variableBuiltin: { L: 0.81, C: 0.145, h: 76 },
    constant: { L: 0.85, C: 0.135, h: 92 },
    string: { L: 0.79, C: 0.145, h: 148 },
    attribute: { L: 0.79, C: 0.13, h: 164 },
    stringEscape: { L: 0.8, C: 0.12, h: 186 },
    operator: { L: 0.78, C: 0.135, h: 214 },
    number: { L: 0.8, C: 0.125, h: 222 },
    property: { L: 0.77, C: 0.14, h: 244 },
    decorator: { L: 0.78, C: 0.135, h: 254 },
    function: { L: 0.75, C: 0.175, h: 286 },
    type: { L: 0.76, C: 0.165, h: 318 },
  },
};

const CHROMATIC_ROLES = Object.keys(BASE_SYNTAX_ANCHORS.dark) as ReadonlyArray<ChromaticSyntaxRole>;

function buildCodeSurfaces(colors: ThemeColors, isDark: boolean): ReadonlyArray<RgbColor> {
  const codeBg = oklchToRgb(
    parseColorOklch(colors.codeBackground) ?? { L: isDark ? 0.14 : 0.98, C: 0, h: 0 },
    false,
  );
  const canvasBg = oklchToRgb(
    parseColorOklch(colors.canvas) ?? { L: isDark ? 0.1 : 0.99, C: 0, h: 0 },
    false,
  );
  // Mirror DIFF_SURFACE_THEME_UNSAFE_CSS addition/deletion row tints so tokens remain legible on
  // highlighted diff rows as well as plain code surfaces.
  const additionTint = isDark ? { r: 24, g: 58, b: 44 } : { r: 214, g: 242, b: 229 };
  const deletionTint = isDark ? { r: 62, g: 24, b: 30 } : { r: 248, g: 216, b: 218 };
  const mixAmount = isDark ? 0.3 : 0.45;
  return [
    codeBg,
    canvasBg,
    mixRgb(codeBg, additionTint, mixAmount),
    mixRgb(codeBg, deletionTint, mixAmount),
    mixRgb(canvasBg, additionTint, mixAmount),
    mixRgb(canvasBg, deletionTint, mixAmount),
  ];
}

/**
 * Derives `--t3-syntax-*` CSS variables from the active App theme's palette (and optional explicit
 * syntax colors from VS Code / OpenVSX / bundled Highlights themes).
 */
export function deriveAppSyntaxVariables(
  colors: ThemeColors,
  appearance: ThemeAppearance,
  explicitSyntax?: ThemeSyntaxColors,
): Readonly<Record<string, string>> {
  const codeBgOklch = parseColorOklch(colors.codeBackground) ?? {
    L: appearance === "dark" ? 0.16 : 0.98,
    C: 0,
    h: 0,
  };
  const canvasOklch = parseColorOklch(colors.canvas) ?? codeBgOklch;
  const codeFgOklch = parseColorOklch(colors.codeForeground) ??
    parseColorOklch(colors.text) ?? { L: appearance === "dark" ? 0.95 : 0.22, C: 0, h: 0 };
  const mutedOklch = parseColorOklch(colors.textMuted) ??
    parseColorOklch(colors.mutedForeground) ?? {
      L: appearance === "dark" ? 0.65 : 0.52,
      C: 0,
      h: codeBgOklch.h,
    };
  const accentOklch = parseColorOklch(colors.accent) ?? parseColorOklch(colors.focus);
  const errorOklch = parseColorOklch(colors.errorForeground) ?? parseColorOklch(colors.error);
  const warningOklch = parseColorOklch(colors.warningForeground) ?? parseColorOklch(colors.warning);

  const isDark = relativeLuminance(oklchToRgb(codeBgOklch, false)) < 0.179;
  const effectiveAppearance: ThemeAppearance = isDark ? "dark" : "light";
  const direction: "lighter" | "darker" = isDark ? "lighter" : "darker";
  const surfaces = buildCodeSurfaces(colors, isDark);
  const primarySurfaces = surfaces.slice(0, 2);

  // Pull chromatic tokens gently toward the theme's canvas/accent atmosphere and match its chroma
  // character (muted palettes stay calm; vivid palettes stay crisp).
  const accentChroma = accentOklch?.C ?? 0;
  const chromaScale =
    accentChroma >= 0.04 ? Math.min(1.04, Math.max(0.82, 0.72 + accentChroma * 1.6)) : 0.92;
  const atmosphereSource: OklchColor =
    canvasOklch.C >= 0.012
      ? { L: isDark ? 0.74 : 0.48, C: Math.min(0.08, canvasOklch.C * 2.4), h: canvasOklch.h }
      : accentOklch && accentChroma >= 0.04
        ? { L: isDark ? 0.74 : 0.48, C: Math.min(0.06, accentChroma * 0.35), h: accentOklch.h }
        : { L: isDark ? 0.74 : 0.48, C: 0, h: 0 };

  // Find the chromatic role whose base hue sits closest to the theme's signature accent so the
  // theme's accent visibly anchors syntax highlighting without turning code monochromatic.
  let accentAnchorRole: ChromaticSyntaxRole | null = null;
  if (accentOklch && accentChroma >= 0.04) {
    let bestDistance = 55;
    for (const role of CHROMATIC_ROLES) {
      const distance = Math.abs(
        hueDelta(BASE_SYNTAX_ANCHORS[effectiveAppearance][role].h, accentOklch.h),
      );
      if (distance < bestDistance) {
        bestDistance = distance;
        accentAnchorRole = role;
      }
    }
  }

  const variables: Record<string, string> = {
    [`${SYNTAX_CSS_VARIABLE_PREFIX}background`]: rgbToHex(oklchToRgb(codeBgOklch)),
    [`${SYNTAX_CSS_VARIABLE_PREFIX}foreground`]: solveReadableOklch(
      codeFgOklch,
      primarySurfaces,
      4.5,
      direction,
    ),
  };

  // Neutral syntax roles inherit directly from the theme's foreground & muted text hierarchy.
  const derivedComment: OklchColor = {
    L: mutedOklch.L,
    C: Math.min(mutedOklch.C, 0.075),
    h: mutedOklch.C >= 0.008 ? mutedOklch.h : canvasOklch.h,
  };
  const derivedPunctuation = mixOklab(
    { ...codeFgOklch, C: Math.min(codeFgOklch.C, 0.045) },
    derivedComment,
    0.45,
  );
  const derivedParameter =
    accentOklch && accentChroma >= 0.04
      ? mixOklab(codeFgOklch, { ...accentOklch, C: Math.min(accentChroma, 0.09) }, 0.24)
      : mixOklab(codeFgOklch, derivedComment, 0.2);

  const assignRole = (role: ThemeSyntaxRole, derived: OklchColor, minContrast: number) => {
    const explicit = parseColorOklch(explicitSyntax?.[role]);
    const variable = SYNTAX_ROLE_CSS_VARIABLES[role];
    if (explicit) {
      // Respect explicit author colors while guaranteeing legibility on the actual code surfaces.
      const explicitFloor =
        role === "comment" || role === "punctuation" ? (isDark ? 3.0 : 3.6) : isDark ? 4.0 : 4.5;
      variables[variable] = solveReadableOklch(explicit, primarySurfaces, explicitFloor, direction);
      return;
    }
    variables[variable] = solveReadableOklch(derived, surfaces, minContrast, direction);
  };

  assignRole("comment", derivedComment, isDark ? 3.8 : 4.5);
  assignRole("punctuation", derivedPunctuation, isDark ? 4.2 : 4.6);
  assignRole("parameter", derivedParameter, 4.5);

  for (const role of CHROMATIC_ROLES) {
    const anchor = BASE_SYNTAX_ANCHORS[effectiveAppearance][role];
    let target: OklchColor = {
      L: anchor.L,
      C: anchor.C * chromaScale,
      h: anchor.h,
    };

    if (accentOklch && accentChroma >= 0.04) {
      if (role === accentAnchorRole) {
        target = {
          L: anchor.L,
          C: Math.min(0.19, Math.max(anchor.C * 0.85, accentChroma)),
          h: lerpHue(anchor.h, accentOklch.h, 0.85),
        };
      } else if (role === "property" || role === "decorator") {
        target = {
          L: anchor.L,
          C: Math.min(0.17, Math.max(anchor.C * 0.85, accentChroma * 0.85)),
          h: lerpHue(anchor.h, accentOklch.h, role === "decorator" ? 0.55 : 0.35),
        };
      }
    }

    if (
      errorOklch &&
      errorOklch.C >= 0.06 &&
      (role === "keyword" || role === "tag") &&
      role !== accentAnchorRole &&
      Math.abs(hueDelta(target.h, errorOklch.h)) <= 45
    ) {
      target = { ...target, h: lerpHue(target.h, errorOklch.h, 0.4) };
    }

    if (
      warningOklch &&
      warningOklch.C >= 0.06 &&
      (role === "constant" || role === "variableBuiltin") &&
      role !== accentAnchorRole &&
      Math.abs(hueDelta(target.h, warningOklch.h)) <= 45
    ) {
      target = { ...target, h: lerpHue(target.h, warningOklch.h, 0.45) };
    }

    if (atmosphereSource.C > 0) {
      target = mixOklab(target, atmosphereSource, 0.14);
    }

    assignRole(role, target, 4.5);
  }

  // Link & CSS property-name token follows accent (or explicit property/decorator color).
  const linkBase =
    parseColorOklch(explicitSyntax?.property) ??
    parseColorOklch(explicitSyntax?.decorator) ??
    (accentOklch && accentChroma >= 0.04
      ? { L: isDark ? 0.77 : 0.47, C: Math.min(0.18, Math.max(0.11, accentChroma)), h: accentOklch.h }
      : BASE_SYNTAX_ANCHORS[effectiveAppearance].property);
  variables[`${SYNTAX_CSS_VARIABLE_PREFIX}link`] = solveReadableOklch(
    linkBase,
    surfaces,
    4.5,
    direction,
  );
  variables[`${SYNTAX_CSS_VARIABLE_PREFIX}editor-selection`] =
    `color-mix(in srgb, ${colors.accent} ${isDark ? "32%" : "22%"}, transparent)`;
  variables[`${SYNTAX_CSS_VARIABLE_PREFIX}editor-active-line`] =
    `color-mix(in srgb, ${colors.codeForeground} ${isDark ? "7%" : "5%"}, transparent)`;
  variables[`${SYNTAX_CSS_VARIABLE_PREFIX}editor-cursor`] = colors.accent;

  return variables;
}

let syntaxApplyGeneration = 0;

function writeSyntaxVariables(root: HTMLElement, variables: Readonly<Record<string, string>>): void {
  for (const [variable, value] of Object.entries(variables)) {
    root.style.setProperty(variable, value);
  }
}

export function clearAppSyntaxPalette(root: HTMLElement): void {
  syntaxApplyGeneration += 1;
  for (const variable of ALL_SYNTAX_CSS_VARIABLES) {
    root.style.removeProperty(variable);
  }
}

export function applyAppSyntaxPalette(
  root: HTMLElement,
  options: {
    readonly theme?: ThemeDefinition | null;
    readonly colors: ThemeColors;
    readonly appearance: ThemeAppearance;
    readonly explicitSyntax?: ThemeSyntaxColors;
  },
): void {
  const generation = ++syntaxApplyGeneration;
  const { theme, colors, appearance, explicitSyntax } = options;

  // Apply synchronously so the very first paint inherits the active theme with zero flash.
  writeSyntaxVariables(root, deriveAppSyntaxVariables(colors, appearance, explicitSyntax));

  // If a custom theme has no stored syntax map yet, check whether it corresponds to one of the
  // bundled Highlights themes and upgrade to its authentic token palette asynchronously.
  if (!theme || (explicitSyntax && Object.keys(explicitSyntax).length > 0)) return;
  const matchedBundled = matchBundledHighlightsThemeName(theme.id, theme.label, appearance);
  if (!matchedBundled) return;

  const applyResolved = (resolved: Awaited<ReturnType<typeof getResolvedOrResolveTheme>>) => {
    if (generation !== syntaxApplyGeneration || !resolved.zed) return;
    const bundledSyntax = extractSyntaxColorsFromZedTheme(resolved.zed);
    if (Object.keys(bundledSyntax).length === 0) return;
    writeSyntaxVariables(root, deriveAppSyntaxVariables(colors, appearance, bundledSyntax));
  };

  try {
    const resolvedOrPromise = getResolvedOrResolveTheme(matchedBundled, "highlights");
    if (resolvedOrPromise instanceof Promise) {
      void resolvedOrPromise.then(applyResolved).catch(() => {
        // Keep the synchronously derived theme-harmonized palette on any resolution failure.
      });
    } else {
      applyResolved(resolvedOrPromise);
    }
  } catch {
    // Keep the synchronously derived theme-harmonized palette on any resolution failure.
  }
}
