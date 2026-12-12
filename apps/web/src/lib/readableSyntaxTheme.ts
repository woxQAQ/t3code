import { getResolvedOrResolveTheme, registerCustomTheme, type DiffsTheme } from "@pierre/diffs";
import type {
  ThemeSyntax,
  ThemeSyntaxColors,
  ThemeSyntaxRole,
} from "@t3tools/shared/themePalettes";

/** pierre-light with every syntax color darkened until it reads on every light code surface. */
export const READABLE_LIGHT_THEME_NAME = "t3-light";

/** pierre-dark backed by app-theme CSS custom properties with pierre-dark fallbacks. */
export const READABLE_DARK_THEME_NAME = "t3-dark";

export const SYNTAX_CSS_VARIABLE_PREFIX = "--t3-syntax-";

export type SyntaxCssToken =
  | "background"
  | "foreground"
  | "comment"
  | "string"
  | "string-escape"
  | "constant"
  | "number"
  | "keyword"
  | "operator"
  | "function"
  | "type"
  | "variable"
  | "variable-builtin"
  | "parameter"
  | "property"
  | "link"
  | "tag"
  | "attribute"
  | "punctuation"
  | "decorator"
  | "diff-plus"
  | "diff-minus"
  | "diff-delta"
  | "editor-selection"
  | "editor-active-line"
  | "editor-cursor";

export const SYNTAX_ROLE_TO_CSS_TOKEN: Readonly<Record<ThemeSyntaxRole, SyntaxCssToken>> = {
  comment: "comment",
  string: "string",
  stringEscape: "string-escape",
  constant: "constant",
  number: "number",
  keyword: "keyword",
  operator: "operator",
  function: "function",
  type: "type",
  variable: "variable",
  variableBuiltin: "variable-builtin",
  parameter: "parameter",
  property: "property",
  tag: "tag",
  attribute: "attribute",
  punctuation: "punctuation",
  decorator: "decorator",
};

const SYNTAX_SCOPE_TO_TOKEN: ReadonlyMap<string, SyntaxCssToken> = new Map<string, SyntaxCssToken>([
  ["comment", "comment"],
  ["comment.doc", "comment"],
  ["markup.strikethrough", "comment"],
  ["markup.quote", "comment"],
  ["hint", "comment"],
  ["predictive", "comment"],

  ["string", "string"],
  ["string.template", "string"],
  ["template_string", "string"],
  ["text.literal", "string"],
  ["markup.raw", "string"],
  ["markup.raw.inline", "string"],
  ["markup.raw.block", "string"],

  ["string.escape", "string-escape"],
  ["string.special", "string-escape"],
  ["string.regex", "string-escape"],

  ["constant", "constant"],
  ["string.special.symbol", "constant"],
  ["constant.css", "constant"],
  ["color", "constant"],
  ["constant.color", "constant"],
  ["markup.bold", "constant"],
  ["variant", "constant"],

  ["number", "number"],
  ["boolean", "number"],
  ["value", "number"],
  ["string.plain", "number"],
  ["plain_value", "number"],
  ["unit", "number"],
  ["number.unit", "number"],

  ["keyword", "keyword"],
  ["keyword.directive", "keyword"],
  ["keyword.control.at-rule", "keyword"],
  ["at_keyword", "keyword"],
  ["keyword.important", "keyword"],
  ["punctuation.special", "keyword"],
  ["preproc", "keyword"],
  ["markup.italic", "keyword"],
  ["link_uri", "keyword"],

  ["operator", "operator"],
  ["keyword.operator", "operator"],
  ["selector.pseudo", "operator"],
  ["pseudo_class_selector", "operator"],
  ["pseudo_element_selector", "operator"],

  ["function", "function"],
  ["function.method", "function"],
  ["function.builtin", "function"],
  ["function.special.definition", "function"],
  ["function.call", "function"],
  ["selector.id", "function"],
  ["id_name", "function"],
  ["method_definition", "function"],
  ["function.method.call", "function"],
  ["markup.link.text", "function"],

  ["type", "type"],
  ["type.builtin", "type"],
  ["constructor", "type"],
  ["type.class", "type"],
  ["tag.component", "type"],
  ["enum", "type"],

  ["variable", "variable"],
  ["variable.scss", "variable"],
  ["variable.css", "variable"],

  ["variable.member", "property"],
  ["property", "property"],
  ["property.custom", "property"],
  ["property.object", "property"],
  ["property_identifier", "property"],
  ["shorthand_property_identifier", "property"],
  ["shorthand_property_identifier_pattern", "property"],

  ["variable.builtin", "variable-builtin"],
  ["variable.special", "variable-builtin"],
  ["variable.language", "variable-builtin"],
  ["this", "variable-builtin"],
  ["self", "variable-builtin"],
  ["label", "variable-builtin"],
  ["namespace", "variable-builtin"],

  ["variable.parameter", "parameter"],

  ["property.css", "link"],
  ["property.definition", "link"],
  ["property_name", "link"],
  ["markup.link.url", "link"],
  ["link_text", "link"],
  ["primary", "link"],

  ["tag", "tag"],
  ["tag.css", "tag"],
  ["tag_name", "tag"],
  ["tag.jsx", "tag"],
  ["markup.heading", "tag"],
  ["markup.list", "tag"],
  ["markup.list.numbered", "tag"],
  ["markup.list.unnumbered", "tag"],
  ["title", "tag"],
  ["selector", "tag"],

  ["attribute", "attribute"],
  ["class", "attribute"],
  ["class_name", "attribute"],
  ["selector.class", "attribute"],

  ["punctuation", "punctuation"],
  ["punctuation.bracket", "punctuation"],
  ["punctuation.delimiter", "punctuation"],
  ["punctuation.list_marker", "punctuation"],

  ["decorator", "decorator"],
  ["attribute.builtin", "decorator"],

  ["embedded", "foreground"],

  ["diff.plus", "diff-plus"],
  ["diff.minus", "diff-minus"],
  ["diff.delta", "diff-delta"],
]);

const ROLE_EXTRACTION_SCOPES: Readonly<Record<ThemeSyntaxRole, ReadonlyArray<string>>> = {
  comment: ["comment", "comment.doc"],
  string: ["string", "string.template", "text.literal"],
  stringEscape: ["string.escape", "string.regex", "string.special"],
  constant: ["constant", "enum", "variant", "string.special.symbol"],
  number: ["number", "boolean", "constant"],
  keyword: ["keyword", "preproc", "keyword.directive"],
  operator: ["operator", "keyword.operator"],
  function: ["function", "function.method", "function.call", "function.builtin"],
  type: ["type", "type.builtin", "constructor", "type.class"],
  variable: ["variable", "variable.member"],
  variableBuiltin: ["variable.builtin", "variable.special", "variable.language", "this"],
  parameter: ["variable.parameter"],
  property: ["property", "property.css", "property.definition", "link_text"],
  tag: ["tag", "tag.jsx", "selector", "title"],
  attribute: ["attribute", "class"],
  punctuation: ["punctuation", "punctuation.bracket", "punctuation.delimiter"],
  decorator: ["decorator", "attribute.builtin", "label"],
};

const MIN_CONTRAST = 4.5;
// The darkest light code surface is a changed word on a deleted line (#f8d3d4, luminance
// 0.71), rounded down for margin.
const DARKEST_SURFACE_LUMINANCE = 0.69;

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function contrastOnLightCode(rgb: readonly [number, number, number]): number {
  const [r, g, b] = rgb.map(channelLuminance) as [number, number, number];
  return (DARKEST_SURFACE_LUMINANCE + 0.05) / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

/** Darkens a #rrggbb(aa) color in steps that keep its hue until it reads on light code. */
export function readableOnLightCode(color: string, minContrast = MIN_CONTRAST): string {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  if (!match) return color;
  let rgb = [0, 2, 4].map((start) => Number.parseInt(match[1]!.slice(start, start + 2), 16)) as [
    number,
    number,
    number,
  ];
  if (contrastOnLightCode(rgb) >= minContrast) return color;
  while (contrastOnLightCode(rgb) < minContrast) {
    rgb = rgb.map((channel) => Math.floor(channel * 0.96)) as [number, number, number];
  }
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}${match[2] ?? ""}`;
}

export type ZedTheme = NonNullable<DiffsTheme["zed"]>;

// Pairs that differ only in lightness would merge at one floor. The darker color of each pair
// goes further, keeping pierre-light's order: numbers stay darker than operators, punctuation
// darker than comments, and decorators darker than property names.
const FURTHER_COLORS = new Set(["#1ca1c7", "#636363", "#1a85d4"]);
const FURTHER_MIN_CONTRAST = 6;

/** The t3-light color for a pierre-light syntax color. */
function readableSyntaxColor(color: string): string {
  return readableOnLightCode(
    color,
    FURTHER_COLORS.has(color.toLowerCase()) ? FURTHER_MIN_CONTRAST : MIN_CONTRAST,
  );
}

function syntaxStyleColor(style: unknown): string | null {
  if (typeof style === "string") return style;
  return style && typeof style === "object" && "color" in style && typeof style.color === "string"
    ? style.color
    : null;
}

function resolveScopeToken(scope: string): SyntaxCssToken {
  const direct = SYNTAX_SCOPE_TO_TOKEN.get(scope);
  if (direct) return direct;
  const segments = scope.split(".");
  while (segments.length > 1) {
    segments.pop();
    const candidate = SYNTAX_SCOPE_TO_TOKEN.get(segments.join("."));
    if (candidate) return candidate;
  }
  return "foreground";
}

/** Extract canonical syntax role colors from a Highlights/Zed syntax token map. */
export function extractSyntaxColorsFromThemeSyntax(
  syntax: ThemeSyntax | Record<string, unknown>,
): ThemeSyntaxColors {
  const result: Partial<Record<ThemeSyntaxRole, string>> = {};
  for (const [role, scopes] of Object.entries(ROLE_EXTRACTION_SCOPES) as Array<
    [ThemeSyntaxRole, ReadonlyArray<string>]
  >) {
    for (const scope of scopes) {
      const color = syntaxStyleColor(syntax[scope]);
      if (color) {
        result[role] = color;
        break;
      }
    }
  }
  return result;
}

/** Extract canonical syntax role colors from any bundled Zed/Highlights theme. */
export function extractSyntaxColorsFromZedTheme(theme: ZedTheme): ThemeSyntaxColors {
  return extractSyntaxColorsFromThemeSyntax(theme.style.syntax ?? {});
}

function toCssVariableZedTheme(
  theme: ZedTheme,
  name: string,
  mapColor: (color: string) => string,
): ZedTheme {
  const isLight = theme.appearance === "light";
  const baseStyle = theme.style;
  const baseSyntax = baseStyle.syntax ?? {};

  const pickString = (value: unknown, fallback: string): string =>
    typeof value === "string" ? value : fallback;

  const basePlayer = Array.isArray(baseStyle.players) ? baseStyle.players[0] : undefined;

  const defaults: Record<string, string> = {
    background: pickString(
      baseStyle["editor.background"] ?? baseStyle.background,
      isLight ? "#ffffff" : "#0a0a0a",
    ),
    foreground: pickString(
      baseStyle["editor.foreground"] ?? baseStyle.text,
      isLight ? "#0a0a0a" : "#fafafa",
    ),
    "diff-plus": pickString(baseStyle.created, isLight ? "#18a46c" : "#07c480"),
    "diff-minus": pickString(baseStyle.deleted, isLight ? "#d52c36" : "#ff2e3f"),
    "diff-delta": pickString(baseStyle.modified, "#009fff"),
    "editor-selection": pickString(
      basePlayer?.selection ?? baseStyle["element.selected"],
      isLight ? "#009fff2e" : "#009fff4d",
    ),
    "editor-active-line": pickString(
      baseStyle["editor.active_line.background"],
      isLight ? "#dfebff8c" : "#19283c8c",
    ),
    "editor-cursor": pickString(basePlayer?.cursor, "#009fff"),
  };

  // Seed each syntax role's default from its canonical scope so stock theme colors stay exact.
  const roleDefaults = extractSyntaxColorsFromZedTheme(theme);
  for (const [role, color] of Object.entries(roleDefaults) as Array<[ThemeSyntaxRole, string]>) {
    defaults[SYNTAX_ROLE_TO_CSS_TOKEN[role]] = mapColor(color);
  }
  const linkColor = syntaxStyleColor(baseSyntax["property.css"] ?? baseSyntax.link_text);
  if (linkColor) {
    defaults.link = mapColor(linkColor);
  }

  const syntax: NonNullable<ZedTheme["style"]["syntax"]> = {};
  for (const [scope, style] of Object.entries(baseSyntax)) {
    const token = resolveScopeToken(scope);
    const originalColor = syntaxStyleColor(style);
    if (originalColor && !(token in defaults)) {
      defaults[token] = mapColor(originalColor);
    }
    if (typeof style === "string") {
      syntax[scope] = { color: token };
    } else if (style.color) {
      syntax[scope] = { ...style, color: token };
    } else {
      syntax[scope] = style;
    }
  }

  return {
    name,
    appearance: theme.appearance,
    cssVariables: {
      prefix: SYNTAX_CSS_VARIABLE_PREFIX,
      defaults,
    },
    style: {
      background: "background",
      text: "foreground",
      "editor.background": "background",
      "editor.foreground": "foreground",
      "editor.active_line.background": "editor-active-line",
      players: [{ cursor: "editor-cursor", selection: "editor-selection" }],
      created: "diff-plus",
      deleted: "diff-minus",
      modified: "diff-delta",
      syntax,
    },
  };
}

// Themes resolve on the main thread and reach the diff workers already resolved.
registerCustomTheme(
  READABLE_LIGHT_THEME_NAME,
  async () => {
    const base = await getResolvedOrResolveTheme("pierre-light", "highlights");
    if (!base.zed) throw new Error("pierre-light has no Highlights palette");
    return toCssVariableZedTheme(base.zed, READABLE_LIGHT_THEME_NAME, readableSyntaxColor);
  },
  "zed",
);

registerCustomTheme(
  READABLE_DARK_THEME_NAME,
  async () => {
    const base = await getResolvedOrResolveTheme("pierre-dark", "highlights");
    if (!base.zed) throw new Error("pierre-dark has no Highlights palette");
    return toCssVariableZedTheme(base.zed, READABLE_DARK_THEME_NAME, (color) => color);
  },
  "zed",
);
