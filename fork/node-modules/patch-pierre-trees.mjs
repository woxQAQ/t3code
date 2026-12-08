import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function writeReplacingLink(filePath, content) {
  try {
    fs.unlinkSync(filePath);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  fs.writeFileSync(filePath, content, "utf8");
}

function replaceExact(filePath, target, replacement) {
  const original = fs.readFileSync(filePath, "utf8");
  const occurrences = original.split(target).length - 1;
  if (occurrences !== 1) {
    throw new Error(
      `Expected 1 occurrence in ${filePath}, found ${occurrences} for:\n${target.slice(0, 200)}`,
    );
  }
  writeReplacingLink(filePath, original.replace(target, replacement));
}

function findPierreTreesDirs(rootDir) {
  const found = new Set();
  const pnpmDir = path.join(rootDir, "node_modules", ".pnpm");
  if (fs.existsSync(pnpmDir)) {
    for (const entry of fs.readdirSync(pnpmDir)) {
      if (!entry.startsWith("@pierre+trees@")) continue;
      const candidate = path.join(pnpmDir, entry, "node_modules", "@pierre", "trees");
      if (fs.existsSync(path.join(candidate, "dist", "render", "FileTreeView.js"))) {
        found.add(fs.realpathSync(candidate));
      }
    }
  }
  const direct = path.join(rootDir, "apps", "web", "node_modules", "@pierre", "trees");
  if (fs.existsSync(path.join(direct, "dist", "render", "FileTreeView.js"))) {
    found.add(fs.realpathSync(direct));
  }
  return [...found];
}

export function patchPierreTrees(rootDir = process.cwd()) {
  const dirs = findPierreTreesDirs(rootDir);
  if (dirs.length === 0) {
    throw new Error("Could not find installed @pierre/trees under node_modules");
  }

  for (const dir of dirs) {
    const iconJs = path.join(dir, "dist", "components", "Icon.js");
    const fileTreeViewJs = path.join(dir, "dist", "render", "FileTreeView.js");
    if (
      fs.readFileSync(iconJs, "utf8").includes("if (src != null)") &&
      fs.readFileSync(fileTreeViewJs, "utf8").includes('"folder-icon"')
    ) {
      continue;
    }

    replaceExact(
      iconJs,
      `function Icon({ name, remappedFrom, token, width: propWidth, height: propHeight, viewBox: propViewBox, label, alignCapitals = false }) {
\t"use no memo";
\tconst href = \`#\${name.replace(/^#/, "")}\`;
\tconst { width: iconWidth, height: iconHeight, viewBox: overrideViewBox } = ICON_SIZE_OVERRIDES[name] ?? {
\t\twidth: DEFAULT_WIDTH,
\t\theight: DEFAULT_HEIGHT
\t};
\tconst width = propWidth ?? iconWidth;
\tconst height = propHeight ?? iconHeight;
\tconst viewBox = propViewBox ?? overrideViewBox ?? \`0 0 \${iconWidth} \${iconHeight}\`;
\treturn /* @__PURE__ */ jsx("svg", {`,
      `function Icon({ name, src, remappedFrom, token, width: propWidth, height: propHeight, viewBox: propViewBox, label, alignCapitals = false }) {
\t"use no memo";
\tconst href = \`#\${name.replace(/^#/, "")}\`;
\tconst { width: iconWidth, height: iconHeight, viewBox: overrideViewBox } = ICON_SIZE_OVERRIDES[name] ?? {
\t\twidth: DEFAULT_WIDTH,
\t\theight: DEFAULT_HEIGHT
\t};
\tconst width = propWidth ?? iconWidth;
\tconst height = propHeight ?? iconHeight;
\tif (src != null) {
\t\treturn /* @__PURE__ */ jsx("img", {
\t\t\tsrc,
\t\t\talt: label ?? "",
\t\t\tdraggable: false,
\t\t\t"data-icon-name": remappedFrom ?? name,
\t\t\t"data-icon-token": token,
\t\t\t...label != null ? { role: "img" } : { "aria-hidden": true },
\t\t\twidth,
\t\t\theight,
\t\t\tstyle: {
\t\t\t\twidth: \`\${width}px\`,
\t\t\t\theight: \`\${height}px\`,
\t\t\t\tflexShrink: 0,
\t\t\t\tdisplay: "block"
\t\t\t}
\t\t});
\t}
\tconst viewBox = propViewBox ?? overrideViewBox ?? \`0 0 \${iconWidth} \${iconHeight}\`;
\treturn /* @__PURE__ */ jsx("svg", {`,
    );

    replaceExact(
      path.join(dir, "dist", "render", "iconResolver.js"),
      `const getBaseFileName = (path) => {
\treturn path.split("/").at(-1) ?? path;
};`,
      `const getBaseFileName = (path) => {
\treturn path.split("/").at(-1) ?? path;
};
const getBaseFolderName = (path) => {
\tconst trimmed = path.replace(/\\/+$/, "");
\treturn trimmed.split("/").at(-1) ?? trimmed;
};`,
    );

    replaceExact(
      path.join(dir, "dist", "render", "iconResolver.js"),
      `\tconst iconByFileNameContains = Object.entries(normalizedIcons.byFileNameContains ?? {}).map(([needle, icon]) => [needle.toLowerCase(), icon]);
\tconst resolveIcon = (name, filePath) => {`,
      `\tconst iconByFileNameContains = Object.entries(normalizedIcons.byFileNameContains ?? {}).map(([needle, icon]) => [needle.toLowerCase(), icon]);
\tconst iconByFolderName = /* @__PURE__ */ new Map();
\tfor (const [folderName, icon] of Object.entries(normalizedIcons.byFolderName ?? {})) iconByFolderName.set(folderName.toLowerCase(), icon);
\tconst iconByFolderNameExpanded = /* @__PURE__ */ new Map();
\tfor (const [folderName, icon] of Object.entries(normalizedIcons.byFolderNameExpanded ?? {})) iconByFolderNameExpanded.set(folderName.toLowerCase(), icon);
\tconst resolveIcon = (name, filePath) => {
\t\tif ((name === "file-tree-icon-folder" || name === "file-tree-icon-folder-open") && filePath != null) {
\t\t\tconst lowerFolderName = getBaseFolderName(filePath).toLowerCase();
\t\t\tconst folderEntry = name === "file-tree-icon-folder-open"
\t\t\t\t? iconByFolderNameExpanded.get(lowerFolderName) ?? iconByFolderName.get(lowerFolderName)
\t\t\t\t: iconByFolderName.get(lowerFolderName);
\t\t\tif (folderEntry != null) return remapEntryToIcon(folderEntry, name);
\t\t}`,
    );

    replaceExact(
      path.join(dir, "dist", "render", "FileTreeView.js"),
      `\t\t/* @__PURE__ */ jsx("div", {
\t\t\t"data-item-section": "icon",
\t\t\tchildren: row.kind === "directory" ? /* @__PURE__ */ jsx(Icon, { ...resolveIcon("file-tree-icon-chevron") }) : /* @__PURE__ */ jsx(Icon, { ...resolveIcon("file-tree-icon-file", targetPath) })
\t\t}),`,
      `\t\t/* @__PURE__ */ jsx("div", {
\t\t\t"data-item-section": "icon",
\t\t\tchildren: row.kind === "directory" ? /* @__PURE__ */ jsx(Icon, { ...resolveIcon("file-tree-icon-chevron") }) : /* @__PURE__ */ jsx(Icon, { ...resolveIcon("file-tree-icon-file", targetPath) })
\t\t}),
\t\trow.kind === "directory" ? /* @__PURE__ */ jsx("div", {
\t\t\t"data-item-section": "folder-icon",
\t\t\tchildren: /* @__PURE__ */ jsx(Icon, { ...resolveIcon(row.isExpanded ? "file-tree-icon-folder-open" : "file-tree-icon-folder", targetPath) })
\t\t}) : null,`,
    );

    const iconConfigDts = path.join(dir, "dist", "iconConfig.d.ts");
    if (fs.existsSync(iconConfigDts)) {
      replaceExact(
        iconConfigDts,
        `type RemappedIcon = string | {
  name: string;
  width?: number;
  height?: number;
  viewBox?: string;
};`,
        `type RemappedIcon = string | {
  name: string;
  src?: string;
  token?: string;
  width?: number;
  height?: number;
  viewBox?: string;
};`,
      );
      replaceExact(
        iconConfigDts,
        `  byFileNameContains?: Record<string, RemappedIcon>;
}`,
        `  byFileNameContains?: Record<string, RemappedIcon>;
  byFolderName?: Record<string, RemappedIcon>;
  byFolderNameExpanded?: Record<string, RemappedIcon>;
}`,
      );
    }

    console.log(`Patched @pierre/trees at ${dir}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  patchPierreTrees(process.argv[2] ?? process.cwd());
}
