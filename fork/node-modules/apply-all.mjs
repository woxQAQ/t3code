import { patchPierreHighlights } from "./patch-pierre-highlights.mjs";
import { patchPierreTrees } from "./patch-pierre-trees.mjs";

const rootDir = process.argv[2] ?? process.cwd();
patchPierreHighlights(rootDir);
patchPierreTrees(rootDir);
