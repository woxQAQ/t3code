import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const scriptDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const defaultLexerPath = NodePath.join(scriptDir, "nushell.js");

function writeReplacingLink(filePath, content) {
  try {
    NodeFS.unlinkSync(filePath);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  NodeFS.writeFileSync(filePath, content, "utf8");
}

function replaceExact(filePath, target, replacement) {
  const original = NodeFS.readFileSync(filePath, "utf8");
  const occurrences = original.split(target).length - 1;
  if (occurrences !== 1) {
    throw new Error(
      `Expected 1 occurrence in ${filePath}, found ${occurrences} for:\n${target.slice(0, 200)}`,
    );
  }
  writeReplacingLink(filePath, original.replace(target, replacement));
}

function findPackageDirs(scope, pkgName, markerRelPath, rootDir) {
  const found = new Set();
  const pnpmDir = NodePath.join(rootDir, "node_modules", ".pnpm");
  const prefix = `${scope}+${pkgName}@`;
  if (NodeFS.existsSync(pnpmDir)) {
    for (const entry of NodeFS.readdirSync(pnpmDir)) {
      if (!entry.startsWith(prefix)) continue;
      const candidate = NodePath.join(pnpmDir, entry, "node_modules", scope, pkgName);
      if (NodeFS.existsSync(NodePath.join(candidate, markerRelPath))) {
        found.add(NodeFS.realpathSync(candidate));
      }
    }
  }
  for (const rel of [
    NodePath.join("node_modules", scope, pkgName),
    NodePath.join("apps", "web", "node_modules", scope, pkgName),
  ]) {
    const direct = NodePath.join(rootDir, rel);
    if (NodeFS.existsSync(NodePath.join(direct, markerRelPath))) {
      found.add(NodeFS.realpathSync(direct));
    }
  }
  return [...found];
}

export function patchPierreHighlights(rootDir = process.cwd(), lexerPath = defaultLexerPath) {
  const nushellLexerSource = NodeFS.readFileSync(lexerPath, "utf8");
  const dirs = findPackageDirs(
    "@pierre",
    "highlights",
    NodePath.join("dist", "highlighter.js"),
    rootDir,
  );
  if (dirs.length === 0) {
    throw new Error("Could not find installed @pierre/highlights under node_modules");
  }

  for (const dir of dirs) {
    const highlighterPath = NodePath.join(dir, "dist", "highlighter.js");
    if (NodeFS.readFileSync(highlighterPath, "utf8").includes("isNushell")) {
      continue;
    }

    writeReplacingLink(NodePath.join(dir, "dist", "nushell.js"), nushellLexerSource);

    replaceExact(
      highlighterPath,
      `import { AnsiState, ansiTokens, isAnsi } from "./ansi.js";`,
      `import { AnsiState, ansiTokens, isAnsi } from "./ansi.js";
import { createNushellState, isNushell, nushellHtml, nushellTokens } from "./nushell.js";`,
    );

    replaceExact(
      highlighterPath,
      `function isSupportedLanguage(lang) {
\treturn typeof LANGS[String(lang).toLowerCase()] === "number" || isAnsi(lang);
}`,
      `function isSupportedLanguage(lang) {
\treturn typeof LANGS[String(lang).toLowerCase()] === "number" || isAnsi(lang) || isNushell(lang);
}`,
    );

    replaceExact(
      highlighterPath,
      `\tcodeToHtml(input, options) {
\t\tconst cssVariablePrefix = options.cssVariablePrefix ?? "--hls-";
\t\tif (isAnsi(options.lang)) {`,
      `\tcodeToHtml(input, options) {
\t\tconst cssVariablePrefix = options.cssVariablePrefix ?? "--hls-";
\t\tif (isNushell(options.lang)) {
\t\t\tconst themes = resolveOptionThemes(options);
\t\t\treturn nushellHtml(toCode(input), themes, cssVariablePrefix, options.tokenizeMaxLineLength);
\t\t}
\t\tif (isAnsi(options.lang)) {`,
    );

    replaceExact(
      highlighterPath,
      `\t\treturn {
\t\t\ttokens: isAnsi(options.lang) ? ansiTokens(code, themes, cssVariablePrefix, options.tokenizeMaxLineLength) : lineRecordsToTokens(code, this.tokenizeLineRecords(langIdOf(options.lang), this.writeInput(input)), themes, cssVariablePrefix, options.tokenizeMaxLineLength),
\t\t\t...themeMeta(themes, cssVariablePrefix)
\t\t};`,
      `\t\treturn {
\t\t\ttokens: isNushell(options.lang) ? nushellTokens(code, themes, cssVariablePrefix, options.tokenizeMaxLineLength) : isAnsi(options.lang) ? ansiTokens(code, themes, cssVariablePrefix, options.tokenizeMaxLineLength) : lineRecordsToTokens(code, this.tokenizeLineRecords(langIdOf(options.lang), this.writeInput(input)), themes, cssVariablePrefix, options.tokenizeMaxLineLength),
\t\t\t...themeMeta(themes, cssVariablePrefix)
\t\t};`,
    );

    replaceExact(
      highlighterPath,
      `\t#langId;
\t#ansi;`,
      `\t#langId;
\t#ansi;
\t#nushell;`,
    );

    replaceExact(
      highlighterPath,
      `\t\tthis.#ansi = isAnsi(options.lang) ? new AnsiState() : void 0;
\t\tthis.#langId = this.#ansi === void 0 ? langIdOf(options.lang) : 0;`,
      `\t\tthis.#ansi = isAnsi(options.lang) ? new AnsiState() : void 0;
\t\tthis.#nushell = isNushell(options.lang) ? createNushellState() : void 0;
\t\tthis.#langId = this.#ansi === void 0 && this.#nushell === void 0 ? langIdOf(options.lang) : 0;`,
    );

    replaceExact(
      highlighterPath,
      `\t\tif (this.#ansi === void 0) {
\t\t\tlet byteLen = prefix === "" ? 0 : hl.writeInput(prefix);
\t\t\tbyteLen += hl.writeInput(input, byteLen);
\t\t\tconst recs = hl.tokenizeLineRecords(this.#langId, byteLen, !this.#streamStarted);
\t\t\tthis.#streamStarted = true;
\t\t\tlines = lineRecordsToTokens(code, recs, this.#themes, this.#cssVariablePrefix, this.#maxLineLength, this.#streamChar);
\t\t} else lines = ansiTokens(code, this.#themes, this.#cssVariablePrefix, this.#maxLineLength, this.#ansi, this.#streamChar);`,
      `\t\tif (this.#nushell !== void 0) lines = nushellTokens(code, this.#themes, this.#cssVariablePrefix, this.#maxLineLength, this.#nushell, this.#streamChar);
\t\telse if (this.#ansi === void 0) {
\t\t\tlet byteLen = prefix === "" ? 0 : hl.writeInput(prefix);
\t\t\tbyteLen += hl.writeInput(input, byteLen);
\t\t\tconst recs = hl.tokenizeLineRecords(this.#langId, byteLen, !this.#streamStarted);
\t\t\tthis.#streamStarted = true;
\t\t\tlines = lineRecordsToTokens(code, recs, this.#themes, this.#cssVariablePrefix, this.#maxLineLength, this.#streamChar);
\t\t} else lines = ansiTokens(code, this.#themes, this.#cssVariablePrefix, this.#maxLineLength, this.#ansi, this.#streamChar);`,
    );

    const livePath = NodePath.join(dir, "dist", "live.js");
    replaceExact(
      livePath,
      `import { isAnsi } from "./ansi.js";`,
      `import { isAnsi } from "./ansi.js";
import { NushellLiveTokenizer, isNushell } from "./nushell.js";`,
    );

    replaceExact(
      livePath,
      `\tconstructor(options) {
\t\tthis.#langId = isAnsi(options.lang) ? 0 : langIdOf(options.lang);`,
      `\tconstructor(options) {
\t\tif (isNushell(options.lang)) return new NushellLiveTokenizer(options);
\t\tthis.#langId = isAnsi(options.lang) ? 0 : langIdOf(options.lang);`,
    );

    replaceExact(
      livePath,
      `export { LiveTokenizer, tokenNames };`,
      `Object.setPrototypeOf(NushellLiveTokenizer.prototype, LiveTokenizer.prototype);
export { LiveTokenizer, tokenNames };`,
    );

    console.log(`Patched @pierre/highlights for Nushell at ${dir}`);
  }

  const diffsDirs = findPackageDirs(
    "@pierre",
    "diffs",
    NodePath.join("dist", "utils", "getFiletypeFromFileName.js"),
    rootDir,
  );
  for (const dir of diffsDirs) {
    const filetypePath = NodePath.join(dir, "dist", "utils", "getFiletypeFromFileName.js");
    const content = NodeFS.readFileSync(filetypePath, "utf8");
    if (content.includes("nuon:")) continue;
    replaceExact(
      filetypePath,
      `\tnu: "nushell",`,
      `\tnu: "nushell",
\tnuon: "nushell",`,
    );
    console.log(`Patched @pierre/diffs filetype table for .nuon at ${dir}`);
  }
}

if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  patchPierreHighlights(process.argv[2] ?? process.cwd());
}
