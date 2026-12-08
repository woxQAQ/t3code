import tokenTypes from "./token-types.js";
import { escapeAttribute } from "./theme.js";
import {
  rangeToToken,
  resolveOptionThemes,
  standardTypes,
  themeHtmlStyle,
  themeMeta,
} from "./tokens.js";

const enc = new TextEncoder();

const TOK = Object.create(null);
for (let i = 0; i < tokenTypes.length; i++) TOK[tokenTypes[i]] = i;

const T_NONE = TOK["none"] ?? 0;
const T_ATTR = TOK["attribute"] ?? T_NONE;
const T_BOOL = TOK["boolean"] ?? T_NONE;
const T_COMMENT = TOK["comment"] ?? T_NONE;
const T_CONST_BUILTIN = TOK["constant.builtin"] ?? TOK["constant"] ?? T_NONE;
const T_FUNC = TOK["function"] ?? T_NONE;
const T_FUNC_DEF = TOK["function.definition"] ?? T_FUNC;
const T_FUNC_METHOD = TOK["function.method"] ?? T_FUNC;
const T_KW_CONTROL = TOK["keyword.control"] ?? TOK["keyword"] ?? T_NONE;
const T_KW_DECL = TOK["keyword.declaration"] ?? TOK["keyword"] ?? T_NONE;
const T_KW_IMPORT = TOK["keyword.import"] ?? TOK["keyword"] ?? T_NONE;
const T_KW_OP = TOK["keyword.operator"] ?? TOK["keyword"] ?? T_NONE;
const T_NUMBER = TOK["number"] ?? T_NONE;
const T_OP = TOK["operator"] ?? T_NONE;
const T_PROP = TOK["property"] ?? T_NONE;
const T_PUNC_BRACKET = TOK["punctuation.bracket"] ?? T_NONE;
const T_PUNC_DELIM = TOK["punctuation.delimiter"] ?? T_NONE;
const T_PUNC_SPECIAL = TOK["punctuation.special"] ?? T_NONE;
const T_STRING = TOK["string"] ?? T_NONE;
const T_STRING_ESCAPE = TOK["string.escape"] ?? T_STRING;
const T_TYPE_BUILTIN = TOK["type.builtin"] ?? TOK["type"] ?? T_NONE;
const T_VAR = TOK["variable"] ?? T_NONE;
const T_VAR_PARAM = TOK["variable.parameter"] ?? T_VAR;
const T_VAR_SPECIAL = TOK["variable.special"] ?? T_VAR;

const NUSHELL_LANGS = new Set(["nu", "nushell", "nuon"]);

const CONTROL_KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "loop",
  "match",
  "try",
  "catch",
  "return",
  "break",
  "continue",
  "do",
  "where",
]);

const DECL_KEYWORDS = new Set([
  "def",
  "extern",
  "alias",
  "module",
  "export",
  "export-env",
  "let",
  "mut",
  "const",
  "overlay",
  "hide",
  "hide-env",
]);

const IMPORT_KEYWORDS = new Set(["use", "source", "source-env"]);

const OPERATOR_KEYWORDS = new Set([
  "and",
  "or",
  "xor",
  "not",
  "mod",
  "in",
  "not-in",
  "has",
  "not-has",
  "starts-with",
  "ends-with",
  "like",
  "not-like",
  "bit-or",
  "bit-and",
  "bit-xor",
  "bit-shl",
  "bit-shr",
  "as",
]);

const BUILTIN_TYPES = new Set([
  "any",
  "binary",
  "block",
  "bool",
  "cell-path",
  "closure",
  "completer",
  "datetime",
  "directory",
  "duration",
  "error",
  "filesize",
  "float",
  "glob",
  "int",
  "list",
  "nothing",
  "number",
  "oneof",
  "path",
  "range",
  "record",
  "signature",
  "string",
  "table",
  "void",
]);

const SPECIAL_VARS = new Set(["$in", "$it", "$env", "$nu", "$nothing"]);

// Multi-word built-in command namespaces whose immediate subcommand is highlighted
// as a method (`str trim`, `path join`, `from json`, `error make`, etc.).
const SUBCOMMAND_NAMESPACES = new Set([
  "bits",
  "bytes",
  "cal",
  "char",
  "config",
  "date",
  "debug",
  "decode",
  "detect",
  "encode",
  "error",
  "explore",
  "format",
  "from",
  "hash",
  "help",
  "history",
  "http",
  "inspect",
  "into",
  "keybindings",
  "math",
  "metadata",
  "overlay",
  "path",
  "plugin",
  "polars",
  "port",
  "query",
  "random",
  "schema",
  "scope",
  "split",
  "std",
  "stor",
  "str",
  "sys",
  "term",
  "to",
  "ulid",
  "uname",
  "url",
  "view",
  "watch",
]);

const MAX_STACK_DEPTH = 32;

const RE_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[Tt]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})?)?(?=$|[\s()[\]{},;|])/;
const RE_HEX_OCT_BIN =
  /^0(?:[xX][0-9a-fA-F_]+|[oO][0-7_]+|[bB][01_]+)(?=$|[\s()[\]{},;|?:=<>!+\-*/.])/;
const RE_DECIMAL =
  /^\d[\d_]*(?:\.(?!\.)\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?(?:ns|us|µs|ms|sec|min|hr|day|wk|yr|dec|[kmgtpe]i?b|b)?(?=$|[\s()[\]{},;|?:=<>!+\-*/]|\.\.)/i;
const RE_REDIR = /^(?:out\+err|o\+e|out|err|o|e)(?:>>|>\|?|>(?=\s|$))/;
const RE_MULTI_OP =
  /^(?:\.\.\.|\.\.=|\.\.<|\.\.|==|!=|<=|>=|=~|!~|\+\+=|\+\+|\+=|-=|\*=|\/\/=|\/=|\*\*|\/\/|=>|->)/;

/** Check whether a language name or alias selects the Nushell lexer. */
function isNushell(lang) {
  return NUSHELL_LANGS.has(String(lang).toLowerCase());
}

function isSpace(ch) {
  return ch === 32 || ch === 9 || ch === 12 || ch === 11;
}

function isDigit(ch) {
  return ch >= 48 && ch <= 57;
}

function isAlpha(ch) {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122);
}

function isIdentChar(ch) {
  return isAlpha(ch) || isDigit(ch) || ch === 95 || ch === 45 || ch > 127;
}

function isVarChar(ch) {
  return isAlpha(ch) || isDigit(ch) || ch === 95 || ch === 45 || ch > 127;
}

function isDelimiter(ch) {
  return (
    isSpace(ch) ||
    ch === 40 || // (
    ch === 41 || // )
    ch === 91 || // [
    ch === 93 || // ]
    ch === 123 || // {
    ch === 125 || // }
    ch === 44 || // ,
    ch === 59 || // ;
    ch === 124 || // |
    ch === 34 || // "
    ch === 39 || // '
    ch === 96 || // `
    ch === 35 || // #
    ch === 58 || // :
    ch === 61 // =
  );
}

function isBarewordChar(ch) {
  return (
    !isSpace(ch) &&
    ch !== 40 && // (
    ch !== 41 && // )
    ch !== 91 && // [
    ch !== 93 && // ]
    ch !== 123 && // {
    ch !== 125 && // }
    ch !== 44 && // ,
    ch !== 59 && // ;
    ch !== 124 && // |
    ch !== 34 && // "
    ch !== 39 && // '
    ch !== 96 && // `
    ch !== 58 && // :
    ch !== 61 && // =
    ch !== 60 && // <
    ch !== 62 // >
  );
}

function serializeState(frames, declMode) {
  if (frames.length === 0 && declMode === 0) return "";
  let key = `${declMode}|`;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (i > 0) key += ";";
    switch (f.k) {
      case "str":
        key += `s:${f.q}:${f.interp ? 1 : 0}`;
        break;
      case "raw":
        key += `r:${f.hashes}`;
        break;
      case "interp":
        key += `i:${f.depth}:${f.cmdPos ? 1 : 0}`;
        break;
      case "sig":
        key += `g:${f.inType ? 1 : 0}:${f.angleDepth}:${f.inDefault ? 1 : 0}:${f.defaultDepth}`;
        break;
      case "bin":
        key += "b";
        break;
      case "paren":
        key += `p:${f.cmdPos ? 1 : 0}`;
        break;
      case "brace":
        key += `c:${f.isRecord ? 1 : 0}`;
        break;
      case "bracket":
        key += "k";
        break;
    }
  }
  return key;
}

function makeLineState(frames, declMode) {
  return {
    frames,
    declMode,
    key: serializeState(frames, declMode),
  };
}

const INITIAL_LINE_STATE = makeLineState([], 0);

// declMode values:
// 0 = none
// 1 = after def/extern (expecting flags or command name)
// 2 = after def/extern name (expecting signature `[` or return `:`)
// 3 = after def signature `]` (expecting optional `: in -> out` before `{`)
// 4 = inside return signature `: in -> out`
// 5 = after let/mut/const (expecting variable name)
// 6 = after let/mut/const variable name (expecting `: type` or `=`)
// 7 = inside let/mut/const `: type` before `=`
// 8 = after alias/module (expecting name)
// 9 = after for (expecting loop variable name)

function cloneFrames(frames) {
  const out = new Array(frames.length);
  for (let i = 0; i < frames.length; i++) out[i] = { ...frames[i] };
  return out;
}

/**
 * Lex one line of Nushell (without line terminators) from `inState`.
 * Returns `{ records: Uint32Array, outState }` where `records` holds
 * `[end0, tokId0, end1, tokId1, ...]` in UTF-16 code units.
 */
function tokenizeNushellLine(line, inState) {
  const len = line.length;
  const frames = cloneFrames(inState.frames);
  let declMode = inState.declMode;

  const rawRecords = [];
  const emit = (end, tok) => {
    if (end <= prevEmitEnd) return;
    if (rawRecords.length >= 2 && rawRecords[rawRecords.length - 1] === tok) {
      rawRecords[rawRecords.length - 2] = end;
    } else {
      rawRecords.push(end, tok);
    }
    prevEmitEnd = end;
  };
  let prevEmitEnd = 0;

  const top = () => (frames.length > 0 ? frames[frames.length - 1] : null);
  const pushFrame = (frame) => {
    if (frames.length < MAX_STACK_DEPTH) frames.push(frame);
  };

  // Determine initial command-position flag at the start of this line.
  const initialTop = top();
  let cmdPos =
    initialTop === null
      ? declMode === 0
      : initialTop.k === "brace"
        ? !initialTop.isRecord
        : initialTop.k === "paren" || initialTop.k === "interp"
          ? initialTop.cmdPos
          : false;
  let expectSubcmd = false;
  let angleDepth = 0;

  const setTopCmdPos = (val) => {
    cmdPos = val;
    const f = top();
    if (f !== null && (f.k === "paren" || f.k === "interp")) f.cmdPos = val;
  };

  // Helper: check if identifier starting at `start` (ending at `end`) is a record key `ident:`
  const isRecordKeyAt = (end) => {
    if (end >= len || line.charCodeAt(end) !== 58) return false; // ':'
    // Reject `://` (URL scheme) and `::` (path separator)
    if (end + 1 < len) {
      const next = line.charCodeAt(end + 1);
      if (next === 47 || next === 58) return false;
    }
    return true;
  };

  // Helper: scan cell path `.foo.bar.0?.baz` right after a variable or closing `)`/`]`/`}`
  const scanCellPath = (pos) => {
    while (pos < len && line.charCodeAt(pos) === 46) {
      // Stop before range operators `..`, `..<`, `..=`, `...`
      if (pos + 1 < len && line.charCodeAt(pos + 1) === 46) break;
      emit(pos + 1, T_PUNC_DELIM);
      pos++;
      if (pos < len && line.charCodeAt(pos) === 63) {
        emit(pos + 1, T_OP);
        pos++;
      }
      if (pos >= len) break;
      const ch = line.charCodeAt(pos);
      if (ch === 34 || ch === 39) {
        // Quoted column name like `$row."foo bar"`
        const q = ch;
        let j = pos + 1;
        while (j < len) {
          const c = line.charCodeAt(j);
          if (q === 34 && c === 92 && j + 1 < len) {
            j += 2;
            continue;
          }
          if (c === q) {
            j++;
            break;
          }
          j++;
        }
        emit(j, T_STRING);
        pos = j;
      } else if (isDigit(ch)) {
        let j = pos + 1;
        while (j < len && isDigit(line.charCodeAt(j))) j++;
        emit(j, T_NUMBER);
        pos = j;
      } else if (isIdentChar(ch)) {
        let j = pos + 1;
        while (j < len && isIdentChar(line.charCodeAt(j))) j++;
        emit(j, T_PROP);
        pos = j;
      } else {
        break;
      }
      if (pos < len && line.charCodeAt(pos) === 63) {
        emit(pos + 1, T_OP);
        pos++;
      }
    }
    return pos;
  };

  let i = 0;
  while (i < len) {
    const frame = top();

    // 1. Inside a string (`"..."`, `'...'`, `` `...` ``, `$"..."`, `$'...'`)
    if (frame !== null && frame.k === "str") {
      const qCode = frame.q.charCodeAt(0);
      const allowEscape = frame.q === '"';
      const interp = frame.interp;
      let segStart = i;
      while (i < len) {
        const ch = line.charCodeAt(i);
        if (allowEscape && ch === 92) {
          if (i > segStart) emit(i, T_STRING);
          let escEnd = i + 1;
          if (escEnd < len) {
            const next = line.charCodeAt(escEnd);
            if (next === 117 && escEnd + 1 < len && line.charCodeAt(escEnd + 1) === 123) {
              // \u{...}
              let k = escEnd + 2;
              while (k < len && line.charCodeAt(k) !== 125) k++;
              escEnd = k < len ? k + 1 : k;
            } else if (next === 120) {
              escEnd = Math.min(len, escEnd + 3);
            } else {
              escEnd++;
            }
          }
          emit(escEnd, T_STRING_ESCAPE);
          i = escEnd;
          segStart = i;
          continue;
        }
        if (interp && ch === 40) {
          // `(` begins interpolated expression
          if (i > segStart) emit(i, T_STRING);
          emit(i + 1, T_PUNC_SPECIAL);
          i++;
          pushFrame({ k: "interp", depth: 1, cmdPos: true });
          cmdPos = true;
          expectSubcmd = false;
          segStart = i;
          break;
        }
        if (ch === qCode) {
          emit(i + 1, T_STRING);
          i++;
          frames.pop();
          const parent = top();
          if (parent !== null && (parent.k === "paren" || parent.k === "interp")) {
            cmdPos = parent.cmdPos;
          }
          segStart = i;
          break;
        }
        i++;
      }
      if (i > segStart) emit(i, T_STRING);
      continue;
    }

    // 2. Inside a raw string (`r#'...'#`)
    if (frame !== null && frame.k === "raw") {
      const hashes = frame.hashes;
      let closed = false;
      while (i < len) {
        if (line.charCodeAt(i) === 39) {
          let h = 0;
          while (h < hashes && i + 1 + h < len && line.charCodeAt(i + 1 + h) === 35) h++;
          if (h === hashes) {
            i = i + 1 + hashes;
            emit(i, T_STRING);
            frames.pop();
            closed = true;
            break;
          }
        }
        i++;
      }
      if (!closed) emit(i, T_STRING);
      continue;
    }

    // 3. Inside a binary literal (`0x[...]`, `0b[...]`, `0o[...]`)
    if (frame !== null && frame.k === "bin") {
      const ch = line.charCodeAt(i);
      if (isSpace(ch)) {
        while (i < len && isSpace(line.charCodeAt(i))) i++;
        emit(i, T_NONE);
        continue;
      }
      if (ch === 35) {
        emit(len, T_COMMENT);
        i = len;
        break;
      }
      if (ch === 93) {
        emit(i + 1, T_PUNC_BRACKET);
        i++;
        frames.pop();
        continue;
      }
      if (ch === 44) {
        emit(i + 1, T_PUNC_DELIM);
        i++;
        continue;
      }
      let j = i;
      while (
        j < len &&
        !isSpace(line.charCodeAt(j)) &&
        line.charCodeAt(j) !== 93 &&
        line.charCodeAt(j) !== 44 &&
        line.charCodeAt(j) !== 35
      ) {
        j++;
      }
      emit(j, T_NUMBER);
      i = j;
      continue;
    }

    // 4. Inside a `def`/`extern` parameter signature `[...]`
    if (frame !== null && frame.k === "sig") {
      const ch = line.charCodeAt(i);
      if (isSpace(ch)) {
        while (i < len && isSpace(line.charCodeAt(i))) i++;
        emit(i, T_NONE);
        continue;
      }
      if (ch === 35) {
        emit(len, T_COMMENT);
        i = len;
        break;
      }
      if (ch === 93 && frame.defaultDepth === 0) {
        emit(i + 1, T_PUNC_BRACKET);
        i++;
        frames.pop();
        declMode = 3; // optional `: in -> out` return signature before `{`
        continue;
      }
      if (ch === 44 && frame.angleDepth === 0 && frame.defaultDepth === 0) {
        emit(i + 1, T_PUNC_DELIM);
        i++;
        frame.inType = false;
        frame.inDefault = false;
        continue;
      }
      if (frame.inDefault) {
        // Track nested delimiters inside default value expression
        if (ch === 40 || ch === 91 || ch === 123) {
          frame.defaultDepth++;
          emit(i + 1, T_PUNC_BRACKET);
          i++;
          continue;
        }
        if (ch === 41 || ch === 93 || ch === 125) {
          if (frame.defaultDepth > 0) frame.defaultDepth--;
          emit(i + 1, T_PUNC_BRACKET);
          i++;
          continue;
        }
        if (ch === 34 || ch === 39 || ch === 96) {
          const q = line[i];
          emit(i + 1, T_STRING);
          i++;
          pushFrame({ k: "str", q, interp: false });
          continue;
        }
        if (
          ch === 36 &&
          i + 1 < len &&
          (line.charCodeAt(i + 1) === 34 || line.charCodeAt(i + 1) === 39)
        ) {
          const q = line[i + 1];
          emit(i + 1, T_PUNC_SPECIAL);
          emit(i + 2, T_STRING);
          i += 2;
          pushFrame({ k: "str", q, interp: true });
          continue;
        }
        if (ch === 36 && i + 1 < len && isVarChar(line.charCodeAt(i + 1))) {
          let j = i + 2;
          while (j < len && isVarChar(line.charCodeAt(j))) j++;
          const name = line.slice(i, j);
          emit(j, SPECIAL_VARS.has(name) ? T_VAR_SPECIAL : T_VAR);
          i = scanCellPath(j);
          continue;
        }
        const rest = line.slice(i);
        const numMatch = RE_DATE.exec(rest) || RE_HEX_OCT_BIN.exec(rest) || RE_DECIMAL.exec(rest);
        if (numMatch !== null) {
          i += numMatch[0].length;
          emit(i, T_NUMBER);
          continue;
        }
        if (isIdentChar(ch)) {
          let j = i + 1;
          while (j < len && isIdentChar(line.charCodeAt(j))) j++;
          const w = line.slice(i, j);
          if (w === "true" || w === "false") emit(j, T_BOOL);
          else if (w === "null" || w === "inf" || w === "NaN") emit(j, T_CONST_BUILTIN);
          else emit(j, T_NONE);
          i = j;
          continue;
        }
        emit(i + 1, T_OP);
        i++;
        continue;
      }
      if (ch === 61 && frame.angleDepth === 0) {
        emit(i + 1, T_OP);
        i++;
        frame.inType = false;
        frame.inDefault = true;
        frame.defaultDepth = 0;
        continue;
      }
      if (ch === 58) {
        emit(i + 1, T_PUNC_DELIM);
        i++;
        frame.inType = true;
        continue;
      }
      if (frame.inType) {
        if (ch === 60) {
          frame.angleDepth++;
          emit(i + 1, T_PUNC_BRACKET);
          i++;
          continue;
        }
        if (ch === 62) {
          if (frame.angleDepth > 0) frame.angleDepth--;
          emit(i + 1, T_PUNC_BRACKET);
          i++;
          continue;
        }
        if (ch === 44) {
          emit(i + 1, T_PUNC_DELIM);
          i++;
          continue;
        }
        if (ch === 64) {
          // Custom completer `@my-completer`
          let j = i + 1;
          while (j < len && isIdentChar(line.charCodeAt(j))) j++;
          emit(j, T_ATTR);
          i = j;
          continue;
        }
        if (isIdentChar(ch)) {
          let j = i + 1;
          while (j < len && isIdentChar(line.charCodeAt(j))) j++;
          const w = line.slice(i, j);
          emit(j, BUILTIN_TYPES.has(w) ? T_TYPE_BUILTIN : T_PROP);
          i = j;
          continue;
        }
        emit(i + 1, T_PUNC_DELIM);
        i++;
        continue;
      }
      // Parameter name / flag / short flag `(-f)` / spread `...rest` / optional `?`
      if (ch === 40 || ch === 41) {
        emit(i + 1, T_PUNC_BRACKET);
        i++;
        continue;
      }
      if (
        ch === 46 &&
        i + 2 < len &&
        line.charCodeAt(i + 1) === 46 &&
        line.charCodeAt(i + 2) === 46
      ) {
        emit(i + 3, T_OP);
        i += 3;
        continue;
      }
      if (ch === 63) {
        emit(i + 1, T_OP);
        i++;
        continue;
      }
      if (ch === 64) {
        let j = i + 1;
        while (j < len && isIdentChar(line.charCodeAt(j))) j++;
        emit(j, T_ATTR);
        i = j;
        continue;
      }
      if (ch === 45 || isIdentChar(ch)) {
        let j = i + 1;
        while (j < len && isIdentChar(line.charCodeAt(j))) j++;
        emit(j, T_VAR_PARAM);
        i = j;
        continue;
      }
      emit(i + 1, T_PUNC_DELIM);
      i++;
      continue;
    }

    // 5. Normal Nushell code (top-level, paren, brace, bracket, or interp expression)
    const ch = line.charCodeAt(i);

    // Whitespace
    if (isSpace(ch)) {
      while (i < len && isSpace(line.charCodeAt(i))) i++;
      emit(i, T_NONE);
      continue;
    }

    // Comment `# ...`
    if (ch === 35) {
      emit(len, T_COMMENT);
      i = len;
      break;
    }

    // Return signature after `def name [...]`: `: input -> output` before `{`
    if (declMode === 3 || declMode === 4) {
      if (ch === 123) {
        declMode = 0;
        angleDepth = 0;
        // Fall through to `{` handling below
      } else if (declMode === 3 && ch === 58) {
        emit(i + 1, T_PUNC_DELIM);
        i++;
        declMode = 4;
        continue;
      } else if (declMode === 4) {
        if (ch === 45 && i + 1 < len && line.charCodeAt(i + 1) === 62) {
          emit(i + 2, T_OP);
          i += 2;
          continue;
        }
        if (ch === 60) {
          angleDepth++;
          emit(i + 1, T_PUNC_BRACKET);
          i++;
          continue;
        }
        if (ch === 62) {
          if (angleDepth > 0) angleDepth--;
          emit(i + 1, T_PUNC_BRACKET);
          i++;
          continue;
        }
        if (ch === 91 || ch === 93) {
          emit(i + 1, T_PUNC_BRACKET);
          i++;
          continue;
        }
        if (ch === 44 || ch === 58) {
          emit(i + 1, T_PUNC_DELIM);
          i++;
          continue;
        }
        if (isIdentChar(ch)) {
          let j = i + 1;
          while (j < len && isIdentChar(line.charCodeAt(j))) j++;
          const w = line.slice(i, j);
          emit(j, BUILTIN_TYPES.has(w) ? T_TYPE_BUILTIN : T_PROP);
          i = j;
          continue;
        }
        declMode = 0;
        angleDepth = 0;
      } else {
        declMode = 0;
      }
    }

    // Variable type annotation `let x: list<string> = ...`
    if (declMode === 6) {
      if (ch === 58) {
        emit(i + 1, T_PUNC_DELIM);
        i++;
        declMode = 7;
        angleDepth = 0;
        continue;
      }
      if (ch === 61) {
        emit(i + 1, T_OP);
        i++;
        declMode = 0;
        setTopCmdPos(true);
        expectSubcmd = false;
        continue;
      }
      declMode = 0;
    } else if (declMode === 7) {
      if (ch === 61 && angleDepth === 0) {
        emit(i + 1, T_OP);
        i++;
        declMode = 0;
        setTopCmdPos(true);
        expectSubcmd = false;
        continue;
      }
      if (ch === 60) {
        angleDepth++;
        emit(i + 1, T_PUNC_BRACKET);
        i++;
        continue;
      }
      if (ch === 62) {
        if (angleDepth > 0) angleDepth--;
        emit(i + 1, T_PUNC_BRACKET);
        i++;
        continue;
      }
      if (ch === 44 || ch === 58) {
        emit(i + 1, T_PUNC_DELIM);
        i++;
        continue;
      }
      if (isIdentChar(ch)) {
        let j = i + 1;
        while (j < len && isIdentChar(line.charCodeAt(j))) j++;
        const w = line.slice(i, j);
        emit(j, BUILTIN_TYPES.has(w) ? T_TYPE_BUILTIN : T_PROP);
        i = j;
        continue;
      }
      declMode = 0;
    }

    // Attribute `@example`, `@category`, etc.
    if (ch === 64 && cmdPos) {
      let j = i + 1;
      while (j < len && isIdentChar(line.charCodeAt(j))) j++;
      if (j > i + 1) {
        emit(j, T_ATTR);
        i = j;
        setTopCmdPos(false);
        continue;
      }
    }

    // Interpolated strings `$"..."` / `$'...'`
    if (
      ch === 36 &&
      i + 1 < len &&
      (line.charCodeAt(i + 1) === 34 || line.charCodeAt(i + 1) === 39)
    ) {
      const q = line[i + 1];
      emit(i + 1, T_PUNC_SPECIAL);
      emit(i + 2, T_STRING);
      i += 2;
      setTopCmdPos(false);
      expectSubcmd = false;
      pushFrame({ k: "str", q, interp: true });
      continue;
    }

    // Variables `$foo`, `$in`, `$env.PATH`, `$updates.0.status`
    if (ch === 36 && i + 1 < len && isVarChar(line.charCodeAt(i + 1))) {
      let j = i + 2;
      while (j < len && isVarChar(line.charCodeAt(j))) j++;
      const name = line.slice(i, j);
      emit(j, SPECIAL_VARS.has(name) ? T_VAR_SPECIAL : T_VAR);
      i = scanCellPath(j);
      if (declMode === 5) declMode = 6;
      else if (declMode === 9) declMode = 0;
      setTopCmdPos(false);
      expectSubcmd = false;
      continue;
    }

    // Raw strings `r'...'`, `r#'...'#`, `r##'...'##`, ...
    if (ch === 114) {
      let j = i + 1;
      while (j < len && line.charCodeAt(j) === 35) j++;
      if (j < len && line.charCodeAt(j) === 39) {
        const hashes = j - i - 1;
        emit(j + 1, T_STRING);
        i = j + 1;
        setTopCmdPos(false);
        expectSubcmd = false;
        pushFrame({ k: "raw", hashes });
        continue;
      }
    }

    // Quoted strings `"..."`, `'...'`, `` `...` ``
    if (ch === 34 || ch === 39 || ch === 96) {
      if (declMode === 1 || declMode === 8) {
        // Quoted command name in `def "git status" [...]` or `alias "foo" = ...`
        const q = ch;
        let j = i + 1;
        while (j < len) {
          const c = line.charCodeAt(j);
          if (q === 34 && c === 92 && j + 1 < len) {
            j += 2;
            continue;
          }
          if (c === q) {
            j++;
            break;
          }
          j++;
        }
        emit(j, T_FUNC_DEF);
        i = j;
        declMode = declMode === 1 ? 2 : 0;
        setTopCmdPos(false);
        continue;
      }
      const q = line[i];
      emit(i + 1, T_STRING);
      i++;
      setTopCmdPos(false);
      expectSubcmd = false;
      pushFrame({ k: "str", q, interp: false });
      continue;
    }

    // Binary literals `0x[...]`, `0b[...]`, `0o[...]`
    if (
      ch === 48 &&
      i + 2 < len &&
      (line.charCodeAt(i + 1) === 120 ||
        line.charCodeAt(i + 1) === 88 ||
        line.charCodeAt(i + 1) === 98 ||
        line.charCodeAt(i + 1) === 66 ||
        line.charCodeAt(i + 1) === 111 ||
        line.charCodeAt(i + 1) === 79) &&
      line.charCodeAt(i + 2) === 91
    ) {
      emit(i + 2, T_NUMBER);
      emit(i + 3, T_PUNC_BRACKET);
      i += 3;
      setTopCmdPos(false);
      expectSubcmd = false;
      pushFrame({ k: "bin" });
      continue;
    }

    // Brackets & delimiters
    if (ch === 40) {
      // `(`
      emit(i + 1, T_PUNC_BRACKET);
      i++;
      if (frame !== null && frame.k === "interp") {
        frame.depth++;
        frame.cmdPos = true;
        cmdPos = true;
      } else {
        setTopCmdPos(false);
        pushFrame({ k: "paren", cmdPos: true });
        cmdPos = true;
      }
      expectSubcmd = false;
      continue;
    }
    if (ch === 41) {
      // `)`
      if (frame !== null && frame.k === "interp") {
        frame.depth--;
        if (frame.depth === 0) {
          emit(i + 1, T_PUNC_SPECIAL);
          i++;
          frames.pop();
          continue;
        }
        emit(i + 1, T_PUNC_BRACKET);
        i++;
        cmdPos = false;
        frame.cmdPos = false;
        i = scanCellPath(i);
        continue;
      }
      emit(i + 1, T_PUNC_BRACKET);
      i++;
      if (frame !== null && frame.k === "paren") frames.pop();
      setTopCmdPos(false);
      expectSubcmd = false;
      i = scanCellPath(i);
      continue;
    }
    if (ch === 91) {
      // `[`
      emit(i + 1, T_PUNC_BRACKET);
      i++;
      if (declMode === 2) {
        declMode = 0;
        pushFrame({ k: "sig", inType: false, angleDepth: 0, inDefault: false, defaultDepth: 0 });
        cmdPos = false;
      } else {
        setTopCmdPos(false);
        pushFrame({ k: "bracket" });
        cmdPos = false;
      }
      expectSubcmd = false;
      continue;
    }
    if (ch === 93) {
      // `]`
      emit(i + 1, T_PUNC_BRACKET);
      i++;
      if (frame !== null && frame.k === "bracket") frames.pop();
      setTopCmdPos(false);
      expectSubcmd = false;
      i = scanCellPath(i);
      continue;
    }
    if (ch === 123) {
      // `{` — could be closure `{|x| ...}`, record `{ a: 1 }`, or block `{ ... }`
      emit(i + 1, T_PUNC_BRACKET);
      i++;
      declMode = 0;
      setTopCmdPos(false);
      expectSubcmd = false;

      // Look ahead past spaces on this line for closure parameter list `{|a, b| ...}`
      let look = i;
      while (look < len && isSpace(line.charCodeAt(look))) look++;
      if (look < len && line.charCodeAt(look) === 124) {
        if (look > i) emit(look, T_NONE);
        emit(look + 1, T_PUNC_SPECIAL);
        i = look + 1;
        pushFrame({ k: "brace", isRecord: false });
        // Scan closure params up to closing `|` on this line
        let inClosureType = false;
        let cAngle = 0;
        while (i < len) {
          const cc = line.charCodeAt(i);
          if (isSpace(cc)) {
            while (i < len && isSpace(line.charCodeAt(i))) i++;
            emit(i, T_NONE);
            continue;
          }
          if (cc === 124) {
            emit(i + 1, T_PUNC_SPECIAL);
            i++;
            break;
          }
          if (cc === 44 && cAngle === 0) {
            emit(i + 1, T_PUNC_DELIM);
            i++;
            inClosureType = false;
            continue;
          }
          if (cc === 58) {
            emit(i + 1, T_PUNC_DELIM);
            i++;
            inClosureType = true;
            continue;
          }
          if (inClosureType) {
            if (cc === 60) {
              cAngle++;
              emit(i + 1, T_PUNC_BRACKET);
              i++;
              continue;
            }
            if (cc === 62) {
              if (cAngle > 0) cAngle--;
              emit(i + 1, T_PUNC_BRACKET);
              i++;
              continue;
            }
            if (isIdentChar(cc)) {
              let j = i + 1;
              while (j < len && isIdentChar(line.charCodeAt(j))) j++;
              const w = line.slice(i, j);
              emit(j, BUILTIN_TYPES.has(w) ? T_TYPE_BUILTIN : T_PROP);
              i = j;
              continue;
            }
          }
          if (isIdentChar(cc)) {
            let j = i + 1;
            while (j < len && isIdentChar(line.charCodeAt(j))) j++;
            emit(j, T_VAR_PARAM);
            i = j;
            continue;
          }
          emit(i + 1, T_PUNC_DELIM);
          i++;
        }
        cmdPos = true;
        continue;
      }

      // Detect inline record `{ key: val }` vs code block `{ cmd }`
      let isRecord = false;
      if (look < len && isIdentChar(line.charCodeAt(look))) {
        let endWord = look + 1;
        while (endWord < len && isIdentChar(line.charCodeAt(endWord))) endWord++;
        if (isRecordKeyAt(endWord)) isRecord = true;
      }
      pushFrame({ k: "brace", isRecord });
      cmdPos = !isRecord;
      continue;
    }
    if (ch === 125) {
      // `}`
      emit(i + 1, T_PUNC_BRACKET);
      i++;
      if (frame !== null && frame.k === "brace") frames.pop();
      setTopCmdPos(false);
      expectSubcmd = false;
      i = scanCellPath(i);
      continue;
    }
    if (ch === 59) {
      // `;`
      emit(i + 1, T_PUNC_DELIM);
      i++;
      declMode = 0;
      setTopCmdPos(true);
      expectSubcmd = false;
      continue;
    }
    if (ch === 44) {
      // `,`
      emit(i + 1, T_PUNC_DELIM);
      i++;
      expectSubcmd = false;
      continue;
    }
    if (ch === 124) {
      // `|` pipe
      emit(i + 1, T_OP);
      i++;
      declMode = 0;
      setTopCmdPos(true);
      expectSubcmd = false;
      continue;
    }

    // External command prefix `^nix`, `^git`
    if (ch === 94) {
      emit(i + 1, T_OP);
      i++;
      if (i < len && isBarewordChar(line.charCodeAt(i))) {
        let j = i + 1;
        while (j < len && isBarewordChar(line.charCodeAt(j))) j++;
        emit(j, T_FUNC);
        i = j;
        setTopCmdPos(false);
        expectSubcmd = false;
      }
      continue;
    }

    const rest = line.slice(i);

    // Redirections: `o>`, `e>`, `o+e>`, `o>|`, `err>|`, `out+err>>`, etc.
    if (ch === 111 || ch === 101) {
      const rm = RE_REDIR.exec(rest);
      if (rm !== null) {
        const end = i + rm[0].length;
        emit(end, T_OP);
        i = end;
        if (rm[0].endsWith("|")) setTopCmdPos(true);
        expectSubcmd = false;
        continue;
      }
    }

    // Multi-character operators: `...`, `..=`, `..<`, `..`, `==`, `!=`, `<=`, `>=`, `=~`, `!~`, `++=`, `++`, `+=`, `=>`, `->`, etc.
    const opMatch = RE_MULTI_OP.exec(rest);
    if (opMatch !== null) {
      const op = opMatch[0];
      emit(i + op.length, T_OP);
      i += op.length;
      if (op === "=>" || op === "=") {
        setTopCmdPos(true);
      }
      expectSubcmd = false;
      continue;
    }

    // CLI flags: `--flag`, `--hash-type`, `-f`, `-la`
    if (ch === 45 && !cmdPos && i + 1 < len) {
      const next = line.charCodeAt(i + 1);
      if (next === 45) {
        // `--` or `--foo-bar`
        let j = i + 2;
        while (j < len && isIdentChar(line.charCodeAt(j))) j++;
        if (j > i + 2 || j === len || isSpace(line.charCodeAt(j))) {
          emit(j, T_VAR_PARAM);
          i = j;
          expectSubcmd = false;
          continue;
        }
      } else if (isAlpha(next)) {
        let j = i + 2;
        while (j < len && (isAlpha(line.charCodeAt(j)) || isDigit(line.charCodeAt(j)))) j++;
        if (j === len || isDelimiter(line.charCodeAt(j))) {
          emit(j, T_VAR_PARAM);
          i = j;
          expectSubcmd = false;
          continue;
        }
      }
    }

    // Flags immediately after `def` / `extern` (e.g., `export def --env --wrapped foo`)
    if (declMode === 1 && ch === 45 && i + 1 < len && line.charCodeAt(i + 1) === 45) {
      let j = i + 2;
      while (j < len && isIdentChar(line.charCodeAt(j))) j++;
      emit(j, T_VAR_PARAM);
      i = j;
      continue;
    }

    // Numbers, durations, filesizes, ISO dates (only at token start)
    if (isDigit(ch)) {
      const numMatch = RE_DATE.exec(rest) || RE_HEX_OCT_BIN.exec(rest) || RE_DECIMAL.exec(rest);
      if (numMatch !== null) {
        i += numMatch[0].length;
        emit(i, T_NUMBER);
        setTopCmdPos(false);
        expectSubcmd = false;
        continue;
      }
    }

    // Single-character operators & punctuation
    if (
      ch === 61 || // =
      ch === 43 || // +
      ch === 45 || // -
      ch === 42 || // *
      ch === 47 || // /
      ch === 60 || // <
      ch === 62 || // >
      ch === 33 || // !
      ch === 63 // ?
    ) {
      emit(i + 1, T_OP);
      i++;
      if (ch === 61) setTopCmdPos(true);
      expectSubcmd = false;
      continue;
    }

    if (ch === 58) {
      // `:`
      emit(i + 1, T_PUNC_DELIM);
      i++;
      expectSubcmd = false;
      continue;
    }

    // Word / identifier / bareword
    let j = i + 1;
    while (j < len && isBarewordChar(line.charCodeAt(j))) j++;
    const word = line.slice(i, j);

    // Declaration target positions
    if (declMode === 1) {
      emit(j, T_FUNC_DEF);
      i = j;
      declMode = 2;
      setTopCmdPos(false);
      continue;
    }
    if (declMode === 5) {
      emit(j, T_VAR);
      i = j;
      declMode = 6;
      setTopCmdPos(false);
      continue;
    }
    if (declMode === 8) {
      emit(j, T_FUNC_DEF);
      i = j;
      declMode = 0;
      setTopCmdPos(false);
      continue;
    }
    if (declMode === 9) {
      emit(j, T_VAR);
      i = j;
      declMode = 0;
      setTopCmdPos(false);
      continue;
    }

    // Record key `key: value` inside `{ ... }`
    if (frame !== null && frame.k === "brace" && isRecordKeyAt(j)) {
      emit(j, T_PROP);
      emit(j + 1, T_PUNC_DELIM);
      i = j + 1;
      frame.isRecord = true;
      cmdPos = false;
      expectSubcmd = false;
      continue;
    }

    // Booleans & builtin constants
    if (word === "true" || word === "false") {
      emit(j, T_BOOL);
      i = j;
      setTopCmdPos(false);
      expectSubcmd = false;
      continue;
    }
    if (word === "null" || word === "inf" || word === "NaN") {
      emit(j, T_CONST_BUILTIN);
      i = j;
      setTopCmdPos(false);
      expectSubcmd = false;
      continue;
    }

    // Keywords & command heads
    if (cmdPos) {
      if (DECL_KEYWORDS.has(word)) {
        emit(j, T_KW_DECL);
        i = j;
        expectSubcmd = false;
        if (word === "export") {
          // Keep cmdPos = true for `export def`, `export use`, `export const`, etc.
          setTopCmdPos(true);
        } else if (word === "def" || word === "extern") {
          declMode = 1;
          setTopCmdPos(false);
        } else if (word === "let" || word === "mut" || word === "const") {
          declMode = 5;
          setTopCmdPos(false);
        } else if (word === "alias" || word === "module") {
          declMode = 8;
          setTopCmdPos(false);
        } else if (word === "overlay") {
          expectSubcmd = true;
          setTopCmdPos(false);
        } else {
          setTopCmdPos(false);
        }
        continue;
      }
      if (IMPORT_KEYWORDS.has(word)) {
        emit(j, T_KW_IMPORT);
        i = j;
        setTopCmdPos(false);
        expectSubcmd = false;
        continue;
      }
      if (CONTROL_KEYWORDS.has(word)) {
        emit(j, T_KW_CONTROL);
        i = j;
        expectSubcmd = false;
        if (word === "else") {
          // `else if` keeps cmdPos = true
          setTopCmdPos(true);
        } else if (word === "for") {
          declMode = 9;
          setTopCmdPos(false);
        } else {
          setTopCmdPos(false);
        }
        continue;
      }
      if (OPERATOR_KEYWORDS.has(word)) {
        emit(j, T_KW_OP);
        i = j;
        setTopCmdPos(false);
        expectSubcmd = false;
        continue;
      }
      // Command head
      emit(j, T_FUNC);
      i = j;
      setTopCmdPos(false);
      expectSubcmd = SUBCOMMAND_NAMESPACES.has(word);
      continue;
    }

    // Argument / expression position
    if (expectSubcmd) {
      expectSubcmd = false;
      if (OPERATOR_KEYWORDS.has(word)) {
        emit(j, T_KW_OP);
      } else if (CONTROL_KEYWORDS.has(word)) {
        emit(j, T_KW_CONTROL);
      } else {
        emit(j, T_FUNC_METHOD);
      }
      i = j;
      continue;
    }

    if (word === "else" || word === "catch") {
      emit(j, T_KW_CONTROL);
      i = j;
      if (word === "else") setTopCmdPos(true);
      continue;
    }
    if (word === "if") {
      emit(j, T_KW_CONTROL);
      i = j;
      continue;
    }
    if (OPERATOR_KEYWORDS.has(word)) {
      emit(j, T_KW_OP);
      i = j;
      continue;
    }

    // Plain bareword / path argument
    emit(j, T_NONE);
    i = j;
  }

  // End-of-line normalization (strictly idempotent so StreamTokenizer and
  // LiveTokenizer agree across line boundaries).
  const endTop = top();
  if (endTop !== null && endTop.k === "sig") {
    endTop.inType = false;
    endTop.angleDepth = 0;
    if (endTop.defaultDepth === 0) endTop.inDefault = false;
  }
  if (declMode === 4 || declMode === 6 || declMode === 7 || declMode === 8 || declMode === 9) {
    declMode = 0;
  }

  return {
    records: new Uint32Array(rawRecords),
    outState: makeLineState(frames, declMode),
  };
}

/** Mutable stream state for `StreamTokenizer`. */
function createNushellState() {
  return { state: INITIAL_LINE_STATE };
}

/** Split `code` into `{ text, eol }[]` preserving exact `\r\n`, `\n`, `\r` terminators. */
function splitDocumentLines(code) {
  const lines = [];
  let start = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code.charCodeAt(i);
    if (c === 10) {
      lines.push({ text: code.slice(start, i), eol: "\n" });
      start = i + 1;
    } else if (c === 13) {
      if (i + 1 < code.length && code.charCodeAt(i + 1) === 10) {
        lines.push({ text: code.slice(start, i), eol: "\r\n" });
        i++;
        start = i + 1;
      } else {
        lines.push({ text: code.slice(start, i), eol: "\r" });
        start = i + 1;
      }
    }
  }
  lines.push({ text: code.slice(start), eol: "" });
  return lines;
}

/**
 * Tokenize Nushell source into Shiki-compatible themed token arrays, one per line.
 */
function nushellTokens(
  code,
  themes,
  cssVariablePrefix,
  maxLineLength,
  streamState,
  offsetBase = 0,
) {
  const lines = [];
  const max = maxLineLength ?? 0;
  let state = streamState !== void 0 ? streamState.state : INITIAL_LINE_STATE;
  let pos = 0;

  for (;;) {
    let end = pos;
    let nextPos = code.length;
    let foundBreak = false;
    while (end < code.length) {
      const c = code.charCodeAt(end);
      if (c === 10) {
        nextPos = end + 1;
        foundBreak = true;
        break;
      }
      if (c === 13) {
        nextPos = end + 1 < code.length && code.charCodeAt(end + 1) === 10 ? end + 2 : end + 1;
        foundBreak = true;
        break;
      }
      end++;
    }

    const lineText = code.slice(pos, end);
    const { records, outState } = tokenizeNushellLine(lineText, state);
    state = outState;

    let tokens;
    if (max > 0 && lineText.length >= max) {
      tokens = [rangeToToken(code, pos, end, T_NONE, themes, cssVariablePrefix, offsetBase)];
    } else {
      tokens = [];
      let start = 0;
      for (let r = 0; r < records.length; r += 2) {
        const recEnd = records[r];
        const hl = records[r + 1];
        if (recEnd > start) {
          tokens.push(
            rangeToToken(
              code,
              pos + start,
              pos + recEnd,
              hl,
              themes,
              cssVariablePrefix,
              offsetBase,
            ),
          );
          start = recEnd;
        }
      }
      if (start < lineText.length) {
        tokens.push(
          rangeToToken(code, pos + start, end, T_NONE, themes, cssVariablePrefix, offsetBase),
        );
      }
    }
    lines.push(tokens);

    if (!foundBreak) break;
    pos = nextPos;
  }

  if (streamState !== void 0) streamState.state = state;
  return lines;
}

function escapeHtmlText(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function buildHtmlOpener(themes, hl, cssVariablePrefix) {
  const single = themes[0].role === "single";
  const style = single
    ? (() => {
        const ts = themes[0].styles[hl];
        return {
          color: ts?.color ?? themes[0].fg ?? "inherit",
          ...(ts?.italic === true ? { "font-style": "italic" } : {}),
          ...((ts?.weight ?? 0) !== 0 ? { "font-weight": String(ts?.weight) } : {}),
        };
      })()
    : themeHtmlStyle(themes, hl, cssVariablePrefix);
  let css = "";
  for (const prop in style) css += `${css === "" ? "" : ";"}${prop}:${style[prop]}`;
  return `<span style="${escapeAttribute(css)}">`;
}

/** Render Nushell source to a UTF-8 `<pre class="highlights">` HTML buffer. */
function nushellHtml(code, themes, cssVariablePrefix, maxLineLength) {
  const { fg, bg, rootStyle } = themeMeta(themes, cssVariablePrefix);
  const max = maxLineLength ?? 0;
  const openers = [];
  const docLines = splitDocumentLines(code);
  let state = INITIAL_LINE_STATE;

  let html = `<pre class="highlights" style="${escapeAttribute(
    rootStyle ??
      (bg === void 0 ? "" : `background-color:${bg};`) + (fg === void 0 ? "" : `color:${fg}`),
  )}"><code>`;

  for (let li = 0; li < docLines.length; li++) {
    const { text, eol } = docLines[li];
    const { records, outState } = tokenizeNushellLine(text, state);
    state = outState;
    if (max > 0 && text.length >= max) {
      html += escapeHtmlText(text);
    } else {
      let start = 0;
      for (let r = 0; r < records.length; r += 2) {
        const recEnd = records[r];
        const hl = records[r + 1];
        if (recEnd <= start) continue;
        const value = escapeHtmlText(text.slice(start, recEnd));
        if (hl === T_NONE) html += value;
        else {
          let opener = openers[hl];
          if (opener === void 0) {
            opener = buildHtmlOpener(themes, hl, cssVariablePrefix);
            openers[hl] = opener;
          }
          html += opener + value + "</span>";
        }
        start = recEnd;
      }
      if (start < text.length) html += escapeHtmlText(text.slice(start));
    }
    html += eol;
  }

  return enc.encode(`${html}</code></pre>`);
}

function checkRenderRange(range) {
  if (range === void 0) return void 0;
  if (
    !Array.isArray(range) ||
    range.length !== 2 ||
    !Number.isInteger(range[0]) ||
    !Number.isInteger(range[1]) ||
    range[0] < 0 ||
    range[1] < range[0]
  ) {
    throw new TypeError("renderRange must be [startLine, endLine] with 0 <= startLine <= endLine");
  }
  return range;
}

function refPort(port, alive) {
  if (alive) port.ref?.();
  else port.unref?.();
}

/**
 * Drop-in incremental JS tokenizer matching `@pierre/highlights`'s `LiveTokenizer`
 * contract for editable previews (`HighlightsEditorTokenizer`) and streaming
 * markdown code blocks (`HighlightsStreamTokenizer`).
 */
class NushellLiveTokenizer {
  #lines = [];
  #themes;
  #cssVariablePrefix;
  #maxLineLength;
  #htmlOpeners = [];
  #onDeferTokenize;
  #revision = 0;
  #deferGeneration = 0;
  #channel;
  #postedSlices = 0;
  #paused = false;
  #updating = false;
  #disposed = false;
  #firstDirty = 0;

  constructor(options) {
    this.#themes = resolveOptionThemes(options);
    this.#cssVariablePrefix = options.cssVariablePrefix ?? "--hls-";
    this.#maxLineLength = options.tokenizeMaxLineLength ?? 0;
    this.#onDeferTokenize = options.onDeferTokenize;
    const renderRange = checkRenderRange(options.renderRange);
    this.#initDoc(options.code ?? "");
    this.#runSlice(renderRange);
  }

  #initDoc(code) {
    const parts = splitDocumentLines(code);
    this.#lines = parts.map(({ text, eol }) => ({
      text,
      eol,
      inState: null,
      outState: null,
      records: null,
      dirty: true,
    }));
    this.#firstDirty = 0;
  }

  #live() {
    if (this.#disposed) throw new Error("tokenizer is disposed");
  }

  #checkLine(line) {
    if (!Number.isInteger(line) || line < 0 || line >= this.#lines.length) {
      throw new RangeError(`line ${line} out of range`);
    }
  }

  #checkNotUpdating() {
    if (this.#updating) {
      throw new Error(
        "applyEdits and reset cannot be called from onDeferTokenize during an update; use pause, flush, or the reads instead",
      );
    }
  }

  get revision() {
    this.#live();
    return this.#revision;
  }

  get lineCount() {
    this.#live();
    return this.#lines.length;
  }

  get pendingTokenization() {
    this.#live();
    return this.#firstDirty < this.#lines.length;
  }

  flush(endLine) {
    this.#live();
    if (endLine !== void 0) checkRenderRange([0, endLine]);
    this.#paused = false;
    const generation = ++this.#deferGeneration;
    const end = Math.min(endLine ?? this.#lines.length, this.#lines.length);
    try {
      this.#workSlice(end, Infinity);
    } finally {
      if (
        generation === this.#deferGeneration &&
        !this.#disposed &&
        !this.#paused &&
        this.pendingTokenization
      ) {
        this.#scheduleSlice(generation);
      }
    }
  }

  pause() {
    this.#live();
    if (this.#paused) return;
    this.#paused = true;
    this.#deferGeneration += 1;
  }

  resume() {
    this.#live();
    if (!this.#paused) return;
    this.#paused = false;
    if (this.pendingTokenization) this.#scheduleSlice(this.#deferGeneration);
  }

  dispose() {
    if (this.#disposed) return;
    this.#deferGeneration += 1;
    this.#disposed = true;
    this.#lines = [];
    if (this.#channel !== void 0) {
      this.#channel.port1.close();
      this.#channel.port2.close();
      this.#channel = void 0;
    }
  }

  getLineLength(line) {
    this.#live();
    this.#checkLine(line);
    return this.#lines[line].text.length;
  }

  getLineText(line) {
    this.#live();
    this.#checkLine(line);
    return this.#lines[line].text;
  }

  getText() {
    this.#live();
    let text = "";
    for (let i = 0; i < this.#lines.length; i++) {
      text += this.#lines[i].text + this.#lines[i].eol;
    }
    return text;
  }

  getLineRecords(line) {
    this.#live();
    this.#checkLine(line);
    const recs = this.#lines[line].records ?? new Uint32Array(0);
    return {
      revision: this.#revision,
      format: "wide32",
      data: recs,
    };
  }

  getLineHtml(line) {
    this.#live();
    this.#checkLine(line);
    const entry = this.#lines[line];
    const text = entry.text;
    if (this.#maxLineLength > 0 && text.length >= this.#maxLineLength) {
      return escapeAttribute(text);
    }
    const records = entry.records;
    if (records === null || records.length === 0) return escapeAttribute(text);
    let start = 0;
    let html = "";
    for (let r = 0; r < records.length; r += 2) {
      const end = records[r];
      const token = records[r + 1];
      if (end <= start) continue;
      const value = escapeAttribute(text.slice(start, end));
      if (token === T_NONE) html += value;
      else {
        let opener = this.#htmlOpeners[token];
        if (opener === void 0) {
          opener = buildHtmlOpener(this.#themes, token, this.#cssVariablePrefix);
          this.#htmlOpeners[token] = opener;
        }
        html += opener + value + "</span>";
      }
      start = end;
    }
    return html + escapeAttribute(text.slice(start));
  }

  getLineTokens(line) {
    this.#live();
    this.#checkLine(line);
    const entry = this.#lines[line];
    const text = entry.text;
    const max = this.#maxLineLength;
    if (max > 0 && text.length >= max) {
      return {
        tokens: [rangeToToken(text, 0, text.length, T_NONE, this.#themes, this.#cssVariablePrefix)],
        bracketIgnoredRanges: [],
      };
    }
    const records = entry.records;
    const tokens = [];
    const bracketIgnoredRanges = [];
    if (records !== null) {
      let start = 0;
      for (let r = 0; r < records.length; r += 2) {
        const end = records[r];
        const hli = records[r + 1];
        if (end > start) {
          tokens.push(rangeToToken(text, start, end, hli, this.#themes, this.#cssVariablePrefix));
          if (standardTypes[hli] !== 0) {
            const last = bracketIgnoredRanges[bracketIgnoredRanges.length - 1];
            if (last !== void 0 && last[1] >= start) last[1] = end;
            else bracketIgnoredRanges.push([start, end]);
          }
          start = end;
        }
      }
    }
    if (tokens.length === 0 && text.length > 0) {
      tokens.push(
        rangeToToken(text, 0, text.length, T_NONE, this.#themes, this.#cssVariablePrefix),
      );
    }
    return { tokens, bracketIgnoredRanges };
  }

  applyEdits(edits, options) {
    this.#live();
    this.#checkNotUpdating();
    const renderRange = checkRenderRange(options?.renderRange);
    const batch = this.#validate(edits);
    const previousLineCount = this.#lines.length;
    if (batch.length === 0) {
      this.resume();
      return {
        revision: this.#revision,
        previousLineCount,
        lineCount: previousLineCount,
        lineChanges: [],
        lines: new Map(),
      };
    }
    this.#deferGeneration += 1;
    this.#paused = false;
    this.#updating = true;
    try {
      const rawChanges = this.#spliceEdits(batch);
      this.#revision += 1;
      if (renderRange === void 0) {
        // Complete synchronously and track any cascaded lines in `lineChanges`.
        const cascadedEnd = this.#tokenizeAllWithCascade();
        const lineChanges = this.#extendChanges(rawChanges, cascadedEnd);
        return {
          revision: this.#revision,
          previousLineCount,
          lineCount: this.#lines.length,
          lineChanges,
          lines: new Map(),
        };
      }
      const lines = this.#runSlice(renderRange);
      return {
        revision: this.#revision,
        previousLineCount,
        lineCount: this.#lines.length,
        lineChanges: rawChanges,
        lines,
      };
    } finally {
      this.#updating = false;
    }
  }

  reset(code, options) {
    this.#live();
    this.#checkNotUpdating();
    const renderRange = checkRenderRange(options?.renderRange);
    if (typeof code !== "string") throw new TypeError("code must be a string");
    this.#deferGeneration += 1;
    this.#paused = false;
    const previousLineCount = this.#lines.length;
    this.#initDoc(code);
    this.#revision += 1;
    this.#updating = true;
    let lines;
    try {
      lines = this.#runSlice(renderRange);
    } finally {
      this.#updating = false;
    }
    const lineCount = this.#lines.length;
    return {
      revision: this.#revision,
      previousLineCount,
      lineCount,
      lineChanges: [
        {
          oldStartLine: 0,
          oldEndLine: previousLineCount,
          newStartLine: 0,
          newEndLine: lineCount,
        },
      ],
      lines,
    };
  }

  #advanceFirstDirty() {
    while (this.#firstDirty < this.#lines.length && !this.#lines[this.#firstDirty].dirty) {
      this.#firstDirty++;
    }
  }

  #tokenizeOne(index) {
    const entry = this.#lines[index];
    const inState =
      index === 0 ? INITIAL_LINE_STATE : (this.#lines[index - 1].outState ?? INITIAL_LINE_STATE);
    const prevOutKey = entry.outState?.key;
    const { records, outState } = tokenizeNushellLine(entry.text, inState);
    entry.inState = inState;
    entry.outState = outState;
    entry.records = records;
    entry.dirty = false;
    if (index + 1 < this.#lines.length) {
      const next = this.#lines[index + 1];
      if (next.inState === null || next.inState.key !== outState.key) {
        next.dirty = true;
      }
    }
    return prevOutKey !== outState.key;
  }

  #tokenizeAllWithCascade() {
    let maxTouched = -1;
    while (this.#firstDirty < this.#lines.length) {
      const i = this.#firstDirty;
      if (!this.#lines[i].dirty) {
        this.#firstDirty++;
        continue;
      }
      this.#tokenizeOne(i);
      if (i + 1 > maxTouched) maxTouched = i + 1;
      this.#firstDirty++;
    }
    return maxTouched;
  }

  #extendChanges(changes, cascadedEnd) {
    if (changes.length === 0 || cascadedEnd < 0) return changes;
    const last = changes[changes.length - 1];
    if (cascadedEnd > last.newEndLine) {
      const delta = cascadedEnd - last.newEndLine;
      last.newEndLine = cascadedEnd;
      last.oldEndLine += delta;
    }
    return changes;
  }

  #materializeEditorTokens(entry) {
    const { styles, fg } = this.#themes[0];
    const text = entry.text;
    const max = this.#maxLineLength;
    if (max > 0 && text.length >= max) {
      return [[0, fg ?? "", text]];
    }
    const records = entry.records;
    const tokens = [];
    if (records !== null) {
      let start = 0;
      for (let r = 0; r < records.length; r += 2) {
        const end = records[r];
        const hli = records[r + 1];
        if (end > start) {
          tokens.push([start, styles[hli]?.color ?? fg ?? "", text.slice(start, end)]);
          start = end;
        }
      }
    }
    if (tokens.length === 0) {
      tokens.push([0, text.length > 0 ? (fg ?? "") : "", text]);
    }
    return tokens;
  }

  #runSlice(renderRange) {
    if (renderRange === void 0) {
      this.#tokenizeAllWithCascade();
      return new Map();
    }
    const generation = this.#deferGeneration;
    const end =
      renderRange[0] >= this.#lines.length ? 0 : Math.min(renderRange[1], this.#lines.length);
    try {
      return this.#workSlice(end, performance.now() + 2, renderRange);
    } finally {
      if (
        generation === this.#deferGeneration &&
        !this.#disposed &&
        !this.#paused &&
        this.pendingTokenization
      ) {
        this.#scheduleSlice(generation);
      }
    }
  }

  #scheduleSlice(generation) {
    if (typeof MessageChannel === "undefined") {
      setTimeout(() => this.#deferSlice(generation), 0);
      return;
    }
    if (this.#channel === void 0) {
      const created = new MessageChannel();
      created.port1.addEventListener("message", (event) => {
        const posted = event.data;
        this.#postedSlices -= 1;
        try {
          if (typeof posted === "number") this.#deferSlice(posted);
        } finally {
          if (this.#postedSlices === 0) refPort(created.port1, false);
        }
      });
      created.port1.start();
      this.#channel = created;
    }
    if (this.#postedSlices === 0) refPort(this.#channel.port1, true);
    this.#postedSlices += 1;
    this.#channel.port2.postMessage(generation);
  }

  #deferSlice(generation) {
    if (generation !== this.#deferGeneration || this.#disposed || this.#paused) return;
    try {
      this.#workSlice(this.#lines.length, performance.now() + 2);
    } finally {
      if (
        generation === this.#deferGeneration &&
        !this.#disposed &&
        !this.#paused &&
        this.pendingTokenization
      ) {
        this.#scheduleSlice(generation);
      }
    }
  }

  #workSlice(endLine, deadline, renderRange) {
    const generation = this.#deferGeneration;
    const lines = new Map();
    let deferred = new Map();

    while (
      generation === this.#deferGeneration &&
      !this.#disposed &&
      performance.now() < deadline
    ) {
      this.#advanceFirstDirty();
      const line = this.#firstDirty;
      if (line >= endLine || line >= this.#lines.length) break;

      this.#tokenizeOne(line);
      this.#firstDirty = line + 1;

      if (
        this.#onDeferTokenize === void 0 &&
        (renderRange === void 0 || line < renderRange[0] || line >= renderRange[1])
      ) {
        continue;
      }
      const tokens = this.#materializeEditorTokens(this.#lines[line]);
      if (renderRange !== void 0 && line >= renderRange[0] && line < renderRange[1]) {
        lines.set(line, tokens);
      } else {
        deferred.set(line, tokens);
      }
      if (renderRange === void 0 && deferred.size >= 16) {
        const ready = deferred;
        deferred = new Map();
        this.#onDeferTokenize?.(ready);
      }
    }
    this.#advanceFirstDirty();
    if (deferred.size > 0) this.#onDeferTokenize?.(deferred);
    return lines;
  }

  #validate(edits) {
    if (!Array.isArray(edits)) throw new TypeError("edits must be an array");
    const lineCount = this.#lines.length;
    const items = [];
    for (const edit of edits) {
      if (edit == null || typeof edit !== "object" || edit.range == null) {
        throw new TypeError("each edit needs a range and newText");
      }
      const { start, end } = edit.range;
      const newText = edit.newText;
      if (typeof newText !== "string") throw new TypeError("newText must be a string");
      for (const pos of [start, end]) {
        if (
          pos == null ||
          !Number.isInteger(pos.line) ||
          !Number.isInteger(pos.character) ||
          pos.line < 0 ||
          pos.character < 0
        ) {
          throw new TypeError("positions must be non-negative integers");
        }
        if (pos.line >= lineCount) throw new RangeError(`line ${pos.line} out of range`);
        if (pos.character > this.#lines[pos.line].text.length) {
          throw new RangeError(`character ${pos.character} past the end of line ${pos.line}`);
        }
      }
      if (start.line > end.line || (start.line === end.line && start.character > end.character)) {
        throw new RangeError("range start is after its end");
      }
      items.push({
        sl: start.line,
        sc: start.character,
        el: end.line,
        ec: end.character,
        newText,
      });
    }
    items.sort((a, b) => {
      if (a.sl !== b.sl) return a.sl - b.sl;
      if (a.sc !== b.sc) return a.sc - b.sc;
      if (a.el !== b.el) return a.el - b.el;
      return a.ec - b.ec;
    });
    for (let i = 1; i < items.length; i++) {
      const prev = items[i - 1];
      const cur = items[i];
      if (prev.el > cur.sl || (prev.el === cur.sl && prev.ec > cur.sc)) {
        throw new RangeError("edit ranges overlap");
      }
      if (
        prev.sl === cur.sl &&
        prev.sc === cur.sc &&
        prev.el === cur.el &&
        prev.ec === cur.ec &&
        prev.sl === prev.el &&
        prev.sc === prev.ec
      ) {
        throw new RangeError("edit ranges overlap");
      }
    }

    const merged = [];
    for (const e of items) {
      if (this.#isNoopEdit(e)) continue;
      const prev = merged[merged.length - 1];
      if (prev !== void 0 && prev.el === e.sl) {
        prev.newText += this.#lines[e.sl].text.slice(prev.ec, e.sc) + e.newText;
        prev.el = e.el;
        prev.ec = e.ec;
      } else {
        merged.push(e);
      }
    }
    return merged;
  }

  #isNoopEdit(e) {
    let rangeLen = e.ec - e.sc;
    for (let line = e.sl; line < e.el; line++) {
      rangeLen += this.#lines[line].text.length + this.#lines[line].eol.length;
      if (rangeLen > e.newText.length) return false;
    }
    if (rangeLen !== e.newText.length) return false;
    if (rangeLen === 0) return true;
    let offset = 0;
    for (let line = e.sl; line <= e.el; line++) {
      const entry = this.#lines[line];
      const text = entry.text.slice(
        line === e.sl ? e.sc : 0,
        line === e.el ? e.ec : entry.text.length,
      );
      if (!e.newText.startsWith(text, offset)) return false;
      offset += text.length;
      if (line < e.el) {
        if (!e.newText.startsWith(entry.eol, offset)) return false;
        offset += entry.eol.length;
      }
    }
    return true;
  }

  #spliceEdits(batch) {
    const changes = [];
    let lineDelta = 0;
    for (const e of batch) {
      const sl = e.sl + lineDelta;
      const el = e.el + lineDelta;
      const oldCount = el - sl + 1;
      const prefix = this.#lines[sl].text.slice(0, e.sc);
      const suffix = this.#lines[el].text.slice(e.ec);
      const trailingEol = this.#lines[el].eol;
      const replaced = splitDocumentLines(prefix + e.newText + suffix);
      replaced[replaced.length - 1].eol = trailingEol;

      const preserved = this.#lines[sl];
      const inserted = replaced.map(({ text, eol }, idx) => ({
        text,
        eol,
        inState: idx === 0 ? preserved.inState : null,
        outState: idx === replaced.length - 1 ? this.#lines[el].outState : null,
        records: idx === 0 ? preserved.records : null,
        dirty: true,
      }));

      this.#lines.splice(sl, oldCount, ...inserted);
      if (sl < this.#firstDirty) this.#firstDirty = sl;

      const newEndLine = sl + inserted.length;
      changes.push({
        oldStartLine: e.sl,
        oldEndLine: e.el + 1,
        newStartLine: sl,
        newEndLine,
      });
      lineDelta += inserted.length - oldCount;
    }
    return changes;
  }
}

export {
  NushellLiveTokenizer,
  createNushellState,
  isNushell,
  nushellHtml,
  nushellTokens,
  tokenizeNushellLine,
};
