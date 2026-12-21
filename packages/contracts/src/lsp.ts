import * as Schema from "effect/Schema";
import {
  NonBlankString,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

const LSP_PATH_MAX_LENGTH = 4096;
export const LSP_HOVER_MAX_BYTES = 16 * 1024;
export const LSP_DEFINITION_MAX_LOCATIONS = 32;
export const LSP_REFERENCES_MAX_LOCATIONS = 200;
export const LSP_PREVIEW_LINE_MAX_LENGTH = 256;
export const LSP_DOCUMENT_SYMBOLS_MAX = 1000;
export const LSP_WORKSPACE_SYMBOLS_MAX = 100;
const LSP_QUERY_MAX_LENGTH = 256;
export const LSP_MAX_FILE_BYTES = 512 * 1024;

export const LspServerId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export type LspServerId = typeof LspServerId.Type;

/** 0-based line and UTF-16 code-unit character offset, matching LSP's Position. */
export const LspPosition = Schema.Struct({
  line: NonNegativeInt,
  character: NonNegativeInt,
});
export type LspPosition = typeof LspPosition.Type;

export const LspRange = Schema.Struct({
  start: LspPosition,
  end: LspPosition,
});
export type LspRange = typeof LspRange.Type;

export const LspServerState = Schema.Literals([
  "unavailable",
  "disabled",
  "idle",
  "starting",
  "ready",
  "error",
]);
export type LspServerState = typeof LspServerState.Type;

export const LspCapabilities = Schema.Struct({
  hover: Schema.Boolean,
  definition: Schema.Boolean,
  typeDefinition: Schema.Boolean,
  implementation: Schema.Boolean,
  references: Schema.Boolean,
  documentSymbol: Schema.Boolean,
  workspaceSymbol: Schema.Boolean,
});
export type LspCapabilities = typeof LspCapabilities.Type;

export const EMPTY_LSP_CAPABILITIES: LspCapabilities = {
  hover: false,
  definition: false,
  typeDefinition: false,
  implementation: false,
  references: false,
  documentSymbol: false,
  workspaceSymbol: false,
};

export const LspNavigateKind = Schema.Literals([
  "definition",
  "typeDefinition",
  "implementation",
  "references",
]);
export type LspNavigateKind = typeof LspNavigateKind.Type;

export const LspSymbolKind = Schema.Literals([
  "file",
  "module",
  "namespace",
  "package",
  "class",
  "method",
  "property",
  "field",
  "constructor",
  "enum",
  "interface",
  "function",
  "variable",
  "constant",
  "string",
  "number",
  "boolean",
  "array",
  "object",
  "key",
  "null",
  "enumMember",
  "struct",
  "event",
  "operator",
  "typeParameter",
  "unknown",
]);
export type LspSymbolKind = typeof LspSymbolKind.Type;

export const LspLocation = Schema.Struct({
  /** Workspace-relative path when `isExternal` is false; absolute host path when true. */
  path: NonBlankString.check(Schema.isMaxLength(LSP_PATH_MAX_LENGTH)),
  isExternal: Schema.Boolean,
  range: LspRange,
  previewLine: Schema.optional(
    Schema.String.check(Schema.isMaxLength(LSP_PREVIEW_LINE_MAX_LENGTH)),
  ),
});
export type LspLocation = typeof LspLocation.Type;

/** Flattened pre-order document symbol entry so wire payloads stay bounded and non-recursive. */
export const LspDocumentSymbol = Schema.Struct({
  name: TrimmedNonEmptyString,
  detail: Schema.optional(Schema.String),
  kind: LspSymbolKind,
  range: LspRange,
  selectionRange: LspRange,
  depth: NonNegativeInt,
});
export type LspDocumentSymbol = typeof LspDocumentSymbol.Type;

export const LspWorkspaceSymbol = Schema.Struct({
  name: TrimmedNonEmptyString,
  containerName: Schema.optional(Schema.String),
  kind: LspSymbolKind,
  path: NonBlankString.check(Schema.isMaxLength(LSP_PATH_MAX_LENGTH)),
  isExternal: Schema.Boolean,
  range: LspRange,
});
export type LspWorkspaceSymbol = typeof LspWorkspaceSymbol.Type;

export const LspServerOverride = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  command: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  args: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(512))).check(Schema.isMaxLength(32)),
  ),
  extensions: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(32))).check(Schema.isMaxLength(32)),
  ),
});
export type LspServerOverride = typeof LspServerOverride.Type;

const LspWorkspacePath = NonBlankString.check(Schema.isMaxLength(LSP_PATH_MAX_LENGTH));

export const LspStatusInput = Schema.Struct({
  cwd: LspWorkspacePath,
  relativePath: LspWorkspacePath,
});
export type LspStatusInput = typeof LspStatusInput.Type;

export const LspStatusResult = Schema.Struct({
  serverId: Schema.NullOr(LspServerId),
  state: LspServerState,
  capabilities: LspCapabilities,
  statusMessage: Schema.optional(Schema.String),
});
export type LspStatusResult = typeof LspStatusResult.Type;

export const LspHoverInput = Schema.Struct({
  cwd: LspWorkspacePath,
  relativePath: LspWorkspacePath,
  position: LspPosition,
});
export type LspHoverInput = typeof LspHoverInput.Type;

export const LspHoverResult = Schema.Struct({
  markdown: Schema.NullOr(Schema.String),
  range: Schema.optional(LspRange),
  truncated: Schema.optional(Schema.Boolean),
});
export type LspHoverResult = typeof LspHoverResult.Type;

export const LspNavigateInput = Schema.Struct({
  cwd: LspWorkspacePath,
  relativePath: LspWorkspacePath,
  position: LspPosition,
  kind: LspNavigateKind,
  limit: Schema.optional(PositiveInt),
});
export type LspNavigateInput = typeof LspNavigateInput.Type;

export const LspNavigateResult = Schema.Struct({
  locations: Schema.Array(LspLocation),
  truncated: Schema.Boolean,
});
export type LspNavigateResult = typeof LspNavigateResult.Type;

export const LspDocumentSymbolsInput = Schema.Struct({
  cwd: LspWorkspacePath,
  relativePath: LspWorkspacePath,
});
export type LspDocumentSymbolsInput = typeof LspDocumentSymbolsInput.Type;

export const LspDocumentSymbolsResult = Schema.Struct({
  symbols: Schema.Array(LspDocumentSymbol),
  truncated: Schema.Boolean,
});
export type LspDocumentSymbolsResult = typeof LspDocumentSymbolsResult.Type;

export const LspWorkspaceSymbolsInput = Schema.Struct({
  cwd: LspWorkspacePath,
  query: Schema.String.check(Schema.isMaxLength(LSP_QUERY_MAX_LENGTH)),
  limit: Schema.optional(PositiveInt),
});
export type LspWorkspaceSymbolsInput = typeof LspWorkspaceSymbolsInput.Type;

export const LspWorkspaceSymbolsResult = Schema.Struct({
  symbols: Schema.Array(LspWorkspaceSymbol),
  truncated: Schema.Boolean,
});
export type LspWorkspaceSymbolsResult = typeof LspWorkspaceSymbolsResult.Type;

export const LspActiveServerInfo = Schema.Struct({
  cwd: LspWorkspacePath,
  serverId: LspServerId,
  state: LspServerState,
  command: Schema.optional(Schema.String),
  openDocuments: NonNegativeInt,
  lastActiveAt: NonNegativeInt,
});
export type LspActiveServerInfo = typeof LspActiveServerInfo.Type;

export const LspPresetStatus = Schema.Struct({
  serverId: LspServerId,
  label: TrimmedNonEmptyString,
  extensions: Schema.Array(TrimmedNonEmptyString),
  enabled: Schema.Boolean,
  detectedCommand: Schema.NullOr(Schema.String),
  configuredCommand: Schema.NullOr(Schema.String),
});
export type LspPresetStatus = typeof LspPresetStatus.Type;

export const LspListActiveInput = Schema.Struct({});
export type LspListActiveInput = typeof LspListActiveInput.Type;

export const LspListActiveResult = Schema.Struct({
  enabled: Schema.Boolean,
  servers: Schema.Array(LspActiveServerInfo),
  presets: Schema.Array(LspPresetStatus),
});
export type LspListActiveResult = typeof LspListActiveResult.Type;

export const LspRestartInput = Schema.Struct({
  cwd: Schema.optional(LspWorkspacePath),
  serverId: Schema.optional(LspServerId),
});
export type LspRestartInput = typeof LspRestartInput.Type;

export const LspRestartResult = Schema.Struct({
  stoppedCount: NonNegativeInt,
});
export type LspRestartResult = typeof LspRestartResult.Type;

export const LspRequestErrorCode = Schema.Literals([
  "unavailable",
  "disabled",
  "unknown_workspace",
  "document_too_large",
  "timeout",
  "indexing",
  "crashed",
  "protocol_error",
  "invalid_request",
]);
export type LspRequestErrorCode = typeof LspRequestErrorCode.Type;

export class LspRequestError extends Schema.TaggedError<LspRequestError>()("LspRequestError", {
  code: LspRequestErrorCode,
  message: TrimmedNonEmptyString,
  serverId: Schema.optional(LspServerId),
  cause: Schema.optional(Schema.Defect()),
}) {}
