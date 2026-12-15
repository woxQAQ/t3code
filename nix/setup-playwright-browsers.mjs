import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const [srcDir, browsersJsonPath, outDir, stampPath, stampKey] = process.argv.slice(2);
if (!srcDir || !browsersJsonPath || !outDir) {
  console.error(
    "Usage: setup-playwright-browsers.mjs <src-dir> <browsers.json> <out-dir> [stamp-path] [stamp-key]",
  );
  process.exit(1);
}

function writeStamp(resolvedPath) {
  if (!stampPath || !stampKey) return;
  NodeFS.mkdirSync(NodePath.dirname(stampPath), { recursive: true });
  const tmpStamp = `${stampPath}.tmp.${process.pid}`;
  NodeFS.writeFileSync(tmpStamp, `${stampKey}\n${resolvedPath}\n`);
  NodeFS.renameSync(tmpStamp, stampPath);
}

function replaceSymlinkAtomically(linkPath, target, seq) {
  try {
    if (NodeFS.readlinkSync(linkPath) === target) return;
  } catch {
    // Missing or not a symlink.
  }

  try {
    const stat = NodeFS.lstatSync(linkPath);
    if (stat.isDirectory()) {
      NodeFS.rmSync(linkPath, { recursive: true, force: true });
    }
  } catch {
    // Missing.
  }

  const tmpLink = NodePath.join(
    NodePath.dirname(linkPath),
    `.${NodePath.basename(linkPath)}.tmp.${process.pid}.${seq}`,
  );
  NodeFS.rmSync(tmpLink, { force: true });
  NodeFS.symlinkSync(target, tmpLink);
  try {
    NodeFS.renameSync(tmpLink, linkPath);
  } catch (error) {
    NodeFS.rmSync(tmpLink, { force: true });
    throw error;
  }
}

const { browsers } = JSON.parse(NodeFS.readFileSync(browsersJsonPath, "utf8"));
const entries = NodeFS.readdirSync(srcDir);
const prefixes = ["chromium", "chromium_headless_shell", "ffmpeg"];

const desired = new Map();
for (const entry of entries) {
  desired.set(entry, NodePath.join(srcDir, entry));
}

let needsAlias = false;
for (const browser of browsers) {
  const prefix = browser.name.replaceAll("-", "_");
  if (!prefixes.includes(prefix)) continue;
  const expected = `${prefix}-${browser.revision}`;
  if (desired.has(expected)) continue;
  const actual = entries.find((entry) => entry.startsWith(`${prefix}-`));
  if (actual) {
    desired.set(expected, NodePath.join(srcDir, actual));
    needsAlias = true;
  }
}

if (!needsAlias) {
  writeStamp(srcDir);
  process.stdout.write(srcDir);
  process.exit(0);
}

NodeFS.mkdirSync(outDir, { recursive: true });

let seq = 0;
for (const [name, target] of desired) {
  replaceSymlinkAtomically(NodePath.join(outDir, name), target, seq++);
}

for (const existing of NodeFS.readdirSync(outDir)) {
  if (existing.startsWith(".") || desired.has(existing)) continue;
  NodeFS.rmSync(NodePath.join(outDir, existing), { recursive: true, force: true });
}

writeStamp(outDir);
process.stdout.write(outDir);
