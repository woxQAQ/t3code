import { getBuiltInSpriteSheet, type FileTreeIconConfig, type RemappedIcon } from "@pierre/trees";
import { VIDEO_FILE_EXTENSIONS } from "@t3tools/shared/video";
import { fileIconPathForMimeType } from "@t3tools/shared/mediaPreview";

import type { ContextChipAccentKind } from "~/lib/contextChipAccents";
import materialIconManifest from "./material-icon-manifest.json";

export interface PierreIconResolution {
  name: string;
  token?: string;
  src?: string;
}

type ThemeMode = "light" | "dark";

interface MaterialIconManifest {
  defaultFile: string;
  defaultFolder: string;
  defaultFolderExpanded: string;
  fileNames: Record<string, string>;
  fileExtensions: Record<string, string>;
  folderNames: Record<string, string>;
  folderNamesExpanded: Record<string, string>;
  languageIds: Record<string, string>;
  light: {
    fileNames: Record<string, string>;
    fileExtensions: Record<string, string>;
    folderNames: Record<string, string>;
    folderNamesExpanded: Record<string, string>;
  };
}

type MaterialRemappedIcon = RemappedIcon & {
  src?: string;
  token?: string;
};

interface MaterialFileTreeIconConfig extends FileTreeIconConfig {
  byFolderName?: Record<string, MaterialRemappedIcon>;
  byFolderNameExpanded?: Record<string, MaterialRemappedIcon>;
}

const manifest = materialIconManifest as MaterialIconManifest;

const PIERRE_ICON_SPRITE_ID = "t3code-pierre-file-icon-sprite";

const T3_TREE_LOADING_SPRITE = `
<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" aria-hidden="true">
  <!-- Lucide Loader Circle icon, ISC license. -->
  <symbol id="t3-tree-icon-loading" viewBox="0 0 24 24">
    <path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M21 12a9 9 0 1 1-6.219-8.56" />
  </symbol>
</svg>`;

function materialIconUrl(iconId: string): string {
  const base = import.meta.env.BASE_URL || "/";
  return `${base.endsWith("/") ? base : `${base}/`}material-icons/${iconId}.svg`;
}

function toMaterialEntry(iconId: string, token = iconId): PierreIconResolution {
  return {
    name: `material-icon-${iconId}`,
    src: materialIconUrl(iconId),
    token,
  };
}

function mapToMaterialEntries(
  base: Record<string, string>,
  overrides?: Record<string, string>,
): Record<string, MaterialRemappedIcon> {
  const result: Record<string, MaterialRemappedIcon> = {};
  for (const [key, iconId] of Object.entries(base)) {
    result[key] = toMaterialEntry(iconId);
  }
  if (overrides) {
    for (const [key, iconId] of Object.entries(overrides)) {
      result[key] = toMaterialEntry(iconId);
    }
  }
  return result;
}

const iconConfigCache: Partial<Record<ThemeMode, MaterialFileTreeIconConfig>> = {};

export function getT3PierreIcons(theme: ThemeMode = "dark"): MaterialFileTreeIconConfig {
  const cached = iconConfigCache[theme];
  if (cached) return cached;

  const isLight = theme === "light";
  const videoExtensions: Record<string, string> = {};
  for (const extension of VIDEO_FILE_EXTENSIONS) {
    videoExtensions[extension.toLowerCase()] = "video";
  }

  const byFileName = mapToMaterialEntries(
    manifest.fileNames,
    isLight ? manifest.light.fileNames : undefined,
  );
  const byFileExtension = mapToMaterialEntries(
    { ...videoExtensions, ...manifest.fileExtensions },
    isLight ? manifest.light.fileExtensions : undefined,
  );
  const byFolderName = mapToMaterialEntries(
    manifest.folderNames,
    isLight ? manifest.light.folderNames : undefined,
  );
  const byFolderNameExpanded = mapToMaterialEntries(
    manifest.folderNamesExpanded,
    isLight ? manifest.light.folderNamesExpanded : undefined,
  );

  const config: MaterialFileTreeIconConfig = {
    set: "none",
    colored: false,
    spriteSheet: T3_TREE_LOADING_SPRITE,
    remap: {
      "file-tree-icon-file": toMaterialEntry(manifest.defaultFile, "default"),
      "file-tree-icon-folder": toMaterialEntry(manifest.defaultFolder, "folder"),
      "file-tree-icon-folder-open": toMaterialEntry(manifest.defaultFolderExpanded, "folder"),
    },
    byFileName,
    byFileExtension,
    byFolderName,
    byFolderNameExpanded,
  };

  iconConfigCache[theme] = config;
  return config;
}

const LANGUAGE_EXTENSION_ALIASES: Record<string, string> = {
  bash: "sh",
  csharp: "cs",
  elixir: "ex",
  haskell: "hs",
  javascript: "js",
  jsx: "jsx",
  kotlin: "kt",
  markdown: "md",
  mdx: "mdx",
  nix: "nix",
  nu: "nu",
  nuon: "nuon",
  nushell: "nu",
  plaintext: "txt",
  powershell: "ps1",
  python: "py",
  ruby: "rb",
  rust: "rs",
  shell: "sh",
  shellscript: "sh",
  swift: "swift",
  typescript: "ts",
  tsx: "tsx",
  yaml: "yml",
};

export function basenameOfPath(pathValue: string): string {
  const slashIndex = pathValue.lastIndexOf("/");
  return slashIndex === -1 ? pathValue : pathValue.slice(slashIndex + 1);
}

const LANGUAGE_FILE_NAMES: Record<string, string> = {
  dockerfile: "Dockerfile",
};

export function syntheticFileNameForLanguageId(languageId: string): string {
  const normalized = languageId.toLowerCase();
  const lookup = (names: Record<string, string>) =>
    Object.hasOwn(names, normalized) ? names[normalized] : undefined;
  return lookup(LANGUAGE_FILE_NAMES) ?? `file.${lookup(LANGUAGE_EXTENSION_ALIASES) ?? normalized}`;
}

function extensionCandidates(fileName: string): string[] {
  const segments = fileName.toLowerCase().split(".");
  const candidates: string[] = [];
  for (let index = 1; index < segments.length; index += 1) {
    candidates.push(segments.slice(index).join("."));
  }
  return candidates;
}

function lookupOwn(record: Record<string, string>, key: string): string | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function resolveMaterialFileIcon(pathValue: string, theme: ThemeMode): PierreIconResolution {
  const fileName = basenameOfPath(pathValue);
  const lower = fileName.toLowerCase();
  const isLight = theme === "light";

  const byName =
    (isLight ? lookupOwn(manifest.light.fileNames, lower) : undefined) ??
    lookupOwn(manifest.fileNames, lower);
  if (byName) return toMaterialEntry(byName);

  for (const ext of extensionCandidates(fileName)) {
    const byExt =
      (isLight ? lookupOwn(manifest.light.fileExtensions, ext) : undefined) ??
      lookupOwn(manifest.fileExtensions, ext) ??
      (VIDEO_FILE_EXTENSIONS.includes(ext as (typeof VIDEO_FILE_EXTENSIONS)[number])
        ? "video"
        : undefined);
    if (byExt) return toMaterialEntry(byExt);
  }

  return toMaterialEntry(manifest.defaultFile, "default");
}

function resolveMaterialFolderIcon(
  pathValue: string,
  theme: ThemeMode,
  expanded: boolean,
): PierreIconResolution {
  const trimmed = pathValue.replace(/\/+$/, "");
  const folderName = basenameOfPath(trimmed).toLowerCase();
  const isLight = theme === "light";

  if (expanded) {
    const iconId =
      (isLight ? lookupOwn(manifest.light.folderNamesExpanded, folderName) : undefined) ??
      lookupOwn(manifest.folderNamesExpanded, folderName) ??
      (isLight ? lookupOwn(manifest.light.folderNames, folderName) : undefined) ??
      lookupOwn(manifest.folderNames, folderName) ??
      manifest.defaultFolderExpanded;
    return toMaterialEntry(iconId);
  }

  const iconId =
    (isLight ? lookupOwn(manifest.light.folderNames, folderName) : undefined) ??
    lookupOwn(manifest.folderNames, folderName) ??
    manifest.defaultFolder;
  return toMaterialEntry(iconId);
}

export function resolvePierreIconForEntry(
  pathValue: string,
  kind: "file" | "directory",
  mimeType?: string,
  theme: ThemeMode = "dark",
  expanded = false,
): PierreIconResolution | null {
  if (kind === "directory") {
    return resolveMaterialFolderIcon(pathValue, theme, expanded);
  }
  const icon = resolveMaterialFileIcon(pathValue, theme);
  if (icon.token === "default" && mimeType) {
    return resolveMaterialFileIcon(fileIconPathForMimeType(pathValue, mimeType), theme);
  }
  return icon;
}

const DOCUMENT_CHIP_KINDS_BY_EXT: Readonly<Record<string, ContextChipAccentKind>> = {
  pdf: "doc-pdf",
  doc: "doc-word",
  docx: "doc-word",
  odt: "doc-word",
  rtf: "doc-word",
  xls: "doc-spreadsheet",
  xlsx: "doc-spreadsheet",
  ods: "doc-spreadsheet",
  csv: "doc-spreadsheet",
  tsv: "doc-spreadsheet",
  ppt: "doc-slides",
  pptx: "doc-slides",
  odp: "doc-slides",
  epub: "doc-epub",
};

export function documentChipKindForFileName(fileName: string) {
  const base = basenameOfPath(fileName);
  const dotIndex = base.lastIndexOf(".");
  if (dotIndex === -1) return undefined;
  return DOCUMENT_CHIP_KINDS_BY_EXT[base.slice(dotIndex + 1).toLowerCase()];
}

export function hasSpecificPierreIconForFileName(fileName: string): boolean {
  return resolvePierreIconForEntry(fileName, "file")?.token !== "default";
}

/** Puts the icon sprite in `target` once. An icon finds its symbol only in its own document. */
export function ensurePierreIconSprite(
  target = typeof document === "undefined" ? undefined : document,
): void {
  if (!target?.body || target.getElementById(PIERRE_ICON_SPRITE_ID)) return;
  const container = target.createElement("div");
  container.id = PIERRE_ICON_SPRITE_ID;
  container.setAttribute("aria-hidden", "true");
  container.style.position = "absolute";
  container.style.width = "0";
  container.style.height = "0";
  container.style.overflow = "hidden";
  container.style.pointerEvents = "none";
  container.innerHTML = `${getBuiltInSpriteSheet("minimal")}${T3_TREE_LOADING_SPRITE}`;
  target.body.append(container);
}
