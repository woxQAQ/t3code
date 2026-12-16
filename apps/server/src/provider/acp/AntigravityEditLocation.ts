// oxlint-disable effecttsgo/node-builtin-import -- the tool-call normalizer is synchronous
import * as NodeFS from "node:fs";

import { PositiveInt } from "@t3tools/contracts";
import { FILE_HEADERS_ONLY, formatPatch, structuredPatch, type StructuredPatchHunk } from "diff";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const PRE_EDIT_FILE_LIMIT = 1024 * 1024;
const RAW_FULL_FILE_CRLF_LIMIT = 4 * PRE_EDIT_FILE_LIMIT;
const TRIMMED_FULL_FILE_DIFF_LIMIT = 2 * PRE_EDIT_FILE_LIMIT;
const FULL_FILE_DIFF_CONTEXT = 3;
// The live preview runs synchronously. One budget covers every chunk in a call: the generic
// ACP formatter's edit-distance limit, plus a size limit that skips diffing entirely.
const EDIT_DIFF_BUDGET = 1_000;
const EDIT_TEXT_BUDGET = 256 * 1024;

/** Stay under WireProjection's 32 KiB storage cap so stored patches are never cut mid-hunk. */
export const ANTIGRAVITY_EDIT_PATCH_LIMIT = 32_000;

/** The edit is too large to preview cheaply; the turn's checkpoint diff still shows it. */
export const ANTIGRAVITY_EDIT_DIFF_OMITTED = Symbol("AntigravityEditDiffOmitted");
const SNIPPET_LABEL = " snippet, line unknown";

/** True when no chunk could be placed; a patch never mixes placed and unplaced chunks. */
export function isAntigravitySnippetPatch(patch: string): boolean {
  return /^@@ .* @@.*$/m.exec(patch)?.[0].endsWith(SNIPPET_LABEL) === true;
}

interface AntigravityEditChunk {
  readonly TargetContent: string;
  readonly ReplacementContent: string;
  readonly StartLine?: unknown;
  readonly EndLine?: unknown;
}

// The runtime reads a missing, 0 or invalid line as unspecified.
const Line = Schema.optional(Schema.Unknown);
const decodeLine = Schema.decodeUnknownOption(PositiveInt);
const lineOf = (value: unknown) => Option.getOrUndefined(decodeLine(value));
const ReplacementChunk = Schema.Struct({
  TargetContent: Schema.String,
  ReplacementContent: Schema.String,
  StartLine: Line,
  EndLine: Line,
});
const EditFileChunk = Schema.Struct({
  Target: Schema.String,
  Replacement: Schema.String,
  StartLine: Line,
  EndLine: Line,
});
// agy 1.4 uses replace_file_content / multi_replace_file_content; 1.5+ uses edit_file (Target/Replacement or Edits).
const decodeEditInput = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ ReplacementChunks: Schema.NonEmptyArray(ReplacementChunk) }),
    ReplacementChunk,
    Schema.Struct({ Edits: Schema.NonEmptyArray(EditFileChunk) }),
    EditFileChunk,
  ]),
);
const decodeLocations = Schema.decodeUnknownOption(Schema.Array(Schema.Struct({ line: Line })));
// The runtime accepts edit arguments in either casing.
const PASCAL_KEYS: Readonly<Record<string, string>> = {
  replacement_chunks: "ReplacementChunks",
  target_content: "TargetContent",
  replacement_content: "ReplacementContent",
  edits: "Edits",
  target: "Target",
  replacement: "Replacement",
  start_line: "StartLine",
  end_line: "EndLine",
};
const pascalKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(pascalKeys);
  if (typeof value !== "object" || value === null) return value;
  const fields: Record<string, unknown> = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(fields)) {
    const pascal = PASCAL_KEYS[key];
    // Like the runtime, a present PascalCase value wins over its snake_case alias.
    if (pascal === undefined) result[key] ??= pascalKeys(entry);
    else if (fields[pascal] == null) result[pascal] = pascalKeys(entry);
  }
  return result;
};

const toEditChunk = (
  chunk: typeof ReplacementChunk.Type | typeof EditFileChunk.Type,
): AntigravityEditChunk =>
  "TargetContent" in chunk
    ? chunk
    : {
        TargetContent: chunk.Target,
        ReplacementContent: chunk.Replacement,
        StartLine: chunk.StartLine,
        EndLine: chunk.EndLine,
      };

export function decodeAntigravityEditChunks(
  rawInput: unknown,
): ReadonlyArray<AntigravityEditChunk> | undefined {
  const edit = Option.getOrUndefined(decodeEditInput(pascalKeys(rawInput)));
  if (edit === undefined) return undefined;
  const listed =
    "ReplacementChunks" in edit ? edit.ReplacementChunks : "Edits" in edit ? edit.Edits : [edit];
  return listed.map(toEditChunk);
}

/** Reads a small file for snippet matching; edits to large or unreadable files stay unlocated. */
export function readAntigravityPreEditFile(path: string): string | undefined {
  try {
    const stat = NodeFS.statSync(path);
    return stat.isFile() && stat.size <= PRE_EDIT_FILE_LIMIT
      ? NodeFS.readFileSync(path, "utf8")
      : undefined;
  } catch {
    return undefined;
  }
}

/** The line of the snippet's only match starting within `from`..`to`, if it spans whole lines. */
function uniqueStartLine(
  text: string | undefined,
  snippet: string,
  from = 1,
  to = Number.POSITIVE_INFINITY,
): number | undefined {
  if (text === undefined || snippet === "") return undefined;
  let found: { readonly line: number; readonly whole: boolean } | undefined;
  let line = 1;
  let lineStart = 0;
  let nextBreak = text.indexOf("\n");
  for (let index = text.indexOf(snippet); index !== -1; index = text.indexOf(snippet, index + 1)) {
    while (nextBreak !== -1 && nextBreak < index) {
      line++;
      lineStart = nextBreak + 1;
      nextBreak = text.indexOf("\n", lineStart);
    }
    if (line > to) break;
    if (line < from) continue;
    if (found !== undefined) return undefined;
    const end = index + snippet.length;
    // A hunk replaces whole lines.
    const whole =
      index === lineStart && (end === text.length || snippet.endsWith("\n") || text[end] === "\n");
    found = { line, whole };
  }
  return found?.whole === true ? found.line : undefined;
}

function snippetHunks(
  oldText: string,
  newText: string,
  maxEditLength: number,
): StructuredPatchHunk[] | undefined {
  const before = oldText.replaceAll("\r\n", "\n");
  const after = newText.replaceAll("\r\n", "\n");
  // A target without its newline keeps the line's own newline, on both sides.
  const eol = before.endsWith("\n") ? "" : "\n";
  return structuredPatch("", "", before + eol, after + eol, undefined, undefined, {
    maxEditLength,
  })?.hunks;
}

const changedLines = (hunks: ReadonlyArray<StructuredPatchHunk>) =>
  hunks.reduce(
    (total, hunk) =>
      total + hunk.lines.filter((line) => line.startsWith("+") || line.startsWith("-")).length,
    0,
  );

/**
 * Antigravity reports replacements as bare old/new snippets. `StartLine` only starts the
 * runtime's search range, so a chunk is placed at its unique match in the pre-edit file within
 * that range. All-unplaced chunks get hunks labeled as snippets; a mix is omitted.
 */
export function antigravityEditPatch(input: {
  readonly path: string;
  readonly rawInput: unknown;
  readonly locations?: unknown;
  /** Pass only while the edit is pending, when the file still holds the old text. */
  readonly readPreEditFile?: ((path: string) => string | undefined) | undefined;
}): string | typeof ANTIGRAVITY_EDIT_DIFF_OMITTED | undefined {
  const listed = decodeAntigravityEditChunks(input.rawInput);
  if (listed === undefined) return undefined;
  const announced = lineOf(Option.getOrUndefined(decodeLocations(input.locations))?.[0]?.line);
  const chunks = listed.map((chunk) => ({
    ...chunk,
    StartLine: lineOf(chunk.StartLine) ?? (listed.length === 1 ? announced : undefined),
    EndLine: lineOf(chunk.EndLine),
  }));
  let file: string | undefined;
  let fileRead = false;
  const textSize = chunks.reduce(
    (total, chunk) => total + chunk.TargetContent.length + chunk.ReplacementContent.length,
    0,
  );
  if (textSize > EDIT_TEXT_BUDGET) return ANTIGRAVITY_EDIT_DIFF_OMITTED;
  let budget = EDIT_DIFF_BUDGET;
  const placed: Array<{
    readonly start: number;
    readonly oldSpan: number;
    readonly hunks: StructuredPatchHunk[];
  }> = [];
  const snippets: StructuredPatchHunk[] = [];
  for (const chunk of chunks) {
    // Whether a changed final line break, or a cleared line, splits, joins or removes lines
    // depends on what follows the match. Only a whole-line delete is certain.
    const targetEndsLine = chunk.TargetContent.endsWith("\n");
    if (
      chunk.ReplacementContent === ""
        ? !targetEndsLine
        : targetEndsLine !== chunk.ReplacementContent.endsWith("\n")
    )
      return ANTIGRAVITY_EDIT_DIFF_OMITTED;
    const hunks = snippetHunks(chunk.TargetContent, chunk.ReplacementContent, budget);
    // A change to the line ending alone leaves no LF hunk to show.
    if (
      hunks === undefined ||
      (hunks.length === 0 && chunk.TargetContent !== chunk.ReplacementContent)
    )
      return ANTIGRAVITY_EDIT_DIFF_OMITTED;
    budget -= changedLines(hunks);
    if (budget < 0) return ANTIGRAVITY_EDIT_DIFF_OMITTED;
    const normalizedTarget = chunk.TargetContent.replaceAll("\r\n", "\n");
    let start: number | undefined;
    if (input.readPreEditFile !== undefined) {
      // Line numbers do not depend on CRLF, so search with LF on both sides.
      if (!fileRead) file = input.readPreEditFile(input.path)?.replaceAll("\r\n", "\n");
      fileRead = true;
      start = uniqueStartLine(file, normalizedTarget, chunk.StartLine, chunk.EndLine);
    }
    if (start === undefined) {
      snippets.push(...hunks);
    } else {
      const oldSpan = normalizedTarget.replace(/\n$/u, "").split("\n").length;
      placed.push({ start, oldSpan, hunks });
    }
  }
  // A placed hunk beside an unplaced one would still number the unplaced one from line 1.
  if (placed.length > 0 && snippets.length > 0) return ANTIGRAVITY_EDIT_DIFF_OMITTED;
  const sortedPlaced = placed.toSorted((left, right) => left.start - right.start);
  let nextOldLine = 1;
  for (const entry of sortedPlaced) {
    if (entry.start < nextOldLine) return ANTIGRAVITY_EDIT_DIFF_OMITTED;
    nextOldLine = entry.start + entry.oldSpan;
  }
  let shift = 0;
  const placedHunks = sortedPlaced.flatMap(({ start, hunks }) => {
    const shifted = hunks.map((hunk) => ({
      ...hunk,
      oldStart: hunk.oldStart + start - 1,
      newStart: hunk.newStart + start - 1 + shift,
    }));
    for (const hunk of hunks) shift += hunk.newLines - hunk.oldLines;
    return shifted;
  });
  const section = (hunks: StructuredPatchHunk[]) =>
    hunks.length === 0
      ? ""
      : formatPatch(
          {
            oldFileName: input.path,
            newFileName: input.path,
            oldHeader: undefined,
            newHeader: undefined,
            hunks,
          },
          FILE_HEADERS_ONLY,
        );
  const patch = [
    section(placedHunks),
    section(snippets).replace(/^@@ .* @@$/gm, `$&${SNIPPET_LABEL}`),
  ]
    .filter(Boolean)
    .join("\n");
  return patch || undefined;
}

/**
 * Diffs full before/after file contents before tool-payload bounding cuts strings at 8 KiB.
 * Trims identical outer lines in O(N) first so small edits in large files avoid full tokenization.
 */
export function antigravityFullFileEditPatch(input: {
  readonly path: string;
  readonly oldText?: string | null | undefined;
  readonly newText: string;
}): string | typeof ANTIGRAVITY_EDIT_DIFF_OMITTED | undefined {
  if (input.oldText === undefined || input.oldText === null) {
    if (input.newText.length === 0) return undefined;
    if (Buffer.byteLength(input.newText, "utf8") > ANTIGRAVITY_EDIT_PATCH_LIMIT) {
      return ANTIGRAVITY_EDIT_DIFF_OMITTED;
    }
    const after = input.newText.includes("\r\n")
      ? input.newText.replaceAll("\r\n", "\n")
      : input.newText;
    const structured = structuredPatch("/dev/null", input.path, "", after, undefined, undefined, {
      context: FULL_FILE_DIFF_CONTEXT,
      maxEditLength: Number.POSITIVE_INFINITY,
    });
    if (structured === undefined || structured.hunks.length === 0) return undefined;
    const patch = formatPatch(structured, FILE_HEADERS_ONLY);
    return Buffer.byteLength(patch, "utf8") <= ANTIGRAVITY_EDIT_PATCH_LIMIT
      ? patch
      : ANTIGRAVITY_EDIT_DIFF_OMITTED;
  }

  if (
    (input.oldText.includes("\r\n") || input.newText.includes("\r\n")) &&
    input.oldText.length + input.newText.length > RAW_FULL_FILE_CRLF_LIMIT
  ) {
    return ANTIGRAVITY_EDIT_DIFF_OMITTED;
  }
  const before = input.oldText.includes("\r\n")
    ? input.oldText.replaceAll("\r\n", "\n")
    : input.oldText;
  const after = input.newText.includes("\r\n")
    ? input.newText.replaceAll("\r\n", "\n")
    : input.newText;
  const minLength = Math.min(before.length, after.length);
  let prefixChars = 0;
  while (
    prefixChars < minLength &&
    before.charCodeAt(prefixChars) === after.charCodeAt(prefixChars)
  ) {
    prefixChars += 1;
  }
  if (prefixChars === before.length && prefixChars === after.length) return undefined;

  let startOffset = prefixChars;
  while (startOffset > 0 && before.charCodeAt(startOffset - 1) !== 10) startOffset -= 1;
  for (let count = 0; count < FULL_FILE_DIFF_CONTEXT && startOffset > 0; count += 1) {
    startOffset -= 1;
    while (startOffset > 0 && before.charCodeAt(startOffset - 1) !== 10) startOffset -= 1;
  }
  let prefixLines = 0;
  for (
    let newline = before.indexOf("\n");
    newline !== -1 && newline < startOffset;
    newline = before.indexOf("\n", newline + 1)
  ) {
    prefixLines += 1;
  }

  let beforeEnd = before.length - 1;
  let afterEnd = after.length - 1;
  while (
    beforeEnd >= startOffset &&
    afterEnd >= startOffset &&
    before.charCodeAt(beforeEnd) === after.charCodeAt(afterEnd)
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }
  const suffixChars = before.length - 1 - beforeEnd;
  let tailKeep = 0;
  if (suffixChars > 0) {
    const beforeSuffixStart = before.length - suffixChars;
    const afterSuffixStart = after.length - suffixChars;
    const alignedLineStart =
      (beforeSuffixStart === 0 || before.charCodeAt(beforeSuffixStart - 1) === 10) &&
      (afterSuffixStart === 0 || after.charCodeAt(afterSuffixStart - 1) === 10);
    let boundary = alignedLineStart
      ? beforeSuffixStart - 1
      : before.indexOf("\n", beforeSuffixStart);
    for (
      let count = 0;
      count < FULL_FILE_DIFF_CONTEXT && (boundary === beforeSuffixStart - 1 || boundary !== -1);
      count += 1
    ) {
      boundary = before.indexOf("\n", boundary + 1);
    }
    if (boundary >= 0) {
      tailKeep = before.length - (boundary + 1);
    }
  }

  const trimmedBefore = before.slice(startOffset, before.length - tailKeep);
  const trimmedAfter = after.slice(startOffset, after.length - tailKeep);
  if (trimmedBefore.length + trimmedAfter.length > TRIMMED_FULL_FILE_DIFF_LIMIT) {
    return ANTIGRAVITY_EDIT_DIFF_OMITTED;
  }
  const structured = structuredPatch(
    input.path,
    input.path,
    trimmedBefore,
    trimmedAfter,
    undefined,
    undefined,
    { context: FULL_FILE_DIFF_CONTEXT, maxEditLength: EDIT_DIFF_BUDGET },
  );
  if (structured === undefined) return ANTIGRAVITY_EDIT_DIFF_OMITTED;
  if (structured.hunks.length === 0) return undefined;
  for (const hunk of structured.hunks) {
    hunk.oldStart += prefixLines;
    hunk.newStart += prefixLines;
  }
  const patch = formatPatch(structured, FILE_HEADERS_ONLY);
  return Buffer.byteLength(patch, "utf8") <= ANTIGRAVITY_EDIT_PATCH_LIMIT
    ? patch
    : ANTIGRAVITY_EDIT_DIFF_OMITTED;
}

const WriteFileFields = Schema.Struct({
  Content: Schema.optional(Schema.String),
  CodeContent: Schema.optional(Schema.String),
  new_str: Schema.optional(Schema.String),
  newText: Schema.optional(Schema.String),
  old_str: Schema.optional(Schema.String),
  oldText: Schema.optional(Schema.String),
});
const decodeWriteFileFields = Schema.decodeUnknownOption(WriteFileFields);

/** Builds a unified diff from a subagent transcript's raw edit/write arguments. */
export function antigravitySubagentEditPatch(input: {
  readonly path: string;
  readonly rawInput: unknown;
}): string | typeof ANTIGRAVITY_EDIT_DIFF_OMITTED | undefined {
  const chunks = decodeAntigravityEditChunks(input.rawInput);
  if (chunks !== undefined) {
    const textSize = chunks.reduce(
      (total, chunk) => total + chunk.TargetContent.length + chunk.ReplacementContent.length,
      0,
    );
    if (textSize > EDIT_TEXT_BUDGET) return ANTIGRAVITY_EDIT_DIFF_OMITTED;
    let budget = EDIT_DIFF_BUDGET;
    const allHunks: StructuredPatchHunk[] = [];
    for (const chunk of chunks) {
      const before = chunk.TargetContent.replaceAll("\r\n", "\n");
      const after = chunk.ReplacementContent.replaceAll("\r\n", "\n");
      const eol = before.endsWith("\n") && (after === "" || after.endsWith("\n")) ? "" : "\n";
      const hunks = structuredPatch("", "", before + eol, after + eol, undefined, undefined, {
        context: FULL_FILE_DIFF_CONTEXT,
        maxEditLength: budget,
      })?.hunks;
      if (hunks === undefined) return ANTIGRAVITY_EDIT_DIFF_OMITTED;
      budget -= changedLines(hunks);
      if (budget < 0) return ANTIGRAVITY_EDIT_DIFF_OMITTED;
      allHunks.push(...hunks);
    }
    if (allHunks.length === 0) return undefined;
    const patch = formatPatch(
      {
        oldFileName: input.path,
        newFileName: input.path,
        oldHeader: undefined,
        newHeader: undefined,
        hunks: allHunks,
      },
      FILE_HEADERS_ONLY,
    );
    return Buffer.byteLength(patch, "utf8") <= ANTIGRAVITY_EDIT_PATCH_LIMIT
      ? patch
      : ANTIGRAVITY_EDIT_DIFF_OMITTED;
  }

  const writeFields = Option.getOrUndefined(decodeWriteFileFields(input.rawInput));
  const newText =
    writeFields?.Content ??
    writeFields?.CodeContent ??
    writeFields?.new_str ??
    writeFields?.newText;
  if (newText === undefined) return undefined;
  return antigravityFullFileEditPatch({
    path: input.path,
    oldText: writeFields?.old_str ?? writeFields?.oldText,
    newText,
  });
}
