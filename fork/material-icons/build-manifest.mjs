import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const [manifestPath, iconsDir, outputPath] = process.argv.slice(2);
if (!manifestPath || !iconsDir || !outputPath) {
  console.error("Usage: build-manifest.mjs <material-icons.json> <icons-dir> <output.json>");
  process.exit(1);
}

const raw = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));

const availableIcons = new Set(
  NodeFS.readdirSync(iconsDir)
    .filter((file) => file.endsWith(".svg"))
    .map((file) => file.slice(0, -4)),
);

const iconIdToStem = new Map();
for (const [id, def] of Object.entries(raw.iconDefinitions ?? {})) {
  const iconPath = def?.iconPath;
  if (typeof iconPath !== "string") continue;
  const stem = NodePath.basename(iconPath, ".svg");
  if (availableIcons.has(stem)) {
    iconIdToStem.set(id, stem);
  }
}
for (const stem of availableIcons) {
  if (!iconIdToStem.has(stem)) {
    iconIdToStem.set(stem, stem);
  }
}

function resolveStem(id) {
  const stem = iconIdToStem.get(id);
  if (!stem || !availableIcons.has(stem)) {
    throw new Error(`Missing SVG icon for definition "${id}"`);
  }
  return stem;
}

function normalizeMap(source) {
  const out = {};
  for (const [key, value] of Object.entries(source ?? {})) {
    if (typeof value !== "string") continue;
    const stem = iconIdToStem.get(value);
    if (!stem) continue;
    out[key.trim().toLowerCase()] = stem;
  }
  return out;
}

const fileNames = normalizeMap(raw.fileNames);
const fileExtensions = normalizeMap(raw.fileExtensions);
const folderNames = normalizeMap(raw.folderNames);
const folderNamesExpanded = normalizeMap(raw.folderNamesExpanded);
const languageIds = normalizeMap(raw.languageIds);

// Ensure Nix, Nushell, and media formats recognized by T3 Code map to dedicated icons.
fileExtensions.nix = resolveStem("nix");
fileExtensions.nu = resolveStem("nushell");
fileExtensions.nuon = resolveStem("nushell");
fileExtensions.heic ??= resolveStem("image");
fileExtensions.heif ??= resolveStem("image");

languageIds.nix = resolveStem("nix");
languageIds.nu = resolveStem("nushell");
languageIds.nushell = resolveStem("nushell");
languageIds.nuon = resolveStem("nushell");

const light = {
  fileNames: normalizeMap(raw.light?.fileNames),
  fileExtensions: normalizeMap(raw.light?.fileExtensions),
  folderNames: normalizeMap(raw.light?.folderNames),
  folderNamesExpanded: normalizeMap(raw.light?.folderNamesExpanded),
};

const result = {
  defaultFile: resolveStem(raw.file ?? "file"),
  defaultFolder: resolveStem(raw.folder ?? "folder"),
  defaultFolderExpanded: resolveStem(raw.folderExpanded ?? "folder-open"),
  fileNames,
  fileExtensions,
  folderNames,
  folderNamesExpanded,
  languageIds,
  light,
};

// Verify every referenced icon exists on disk.
const referenced = new Set([
  result.defaultFile,
  result.defaultFolder,
  result.defaultFolderExpanded,
  ...Object.values(result.fileNames),
  ...Object.values(result.fileExtensions),
  ...Object.values(result.folderNames),
  ...Object.values(result.folderNamesExpanded),
  ...Object.values(result.languageIds),
  ...Object.values(result.light.fileNames),
  ...Object.values(result.light.fileExtensions),
  ...Object.values(result.light.folderNames),
  ...Object.values(result.light.folderNamesExpanded),
]);
for (const stem of referenced) {
  if (!availableIcons.has(stem)) {
    throw new Error(`Referenced icon "${stem}.svg" does not exist in ${iconsDir}`);
  }
}

NodeFS.writeFileSync(outputPath, JSON.stringify(result));
console.log(
  `Generated Material Icon manifest (${referenced.size} icons, ${Object.keys(fileNames).length} fileNames, ${Object.keys(fileExtensions).length} fileExtensions, ${Object.keys(folderNames).length} folderNames)`,
);
