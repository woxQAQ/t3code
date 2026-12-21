import {
  LspDocumentSymbolsResult,
  LspHoverResult,
  LspNavigateKind,
  LspNavigateResult,
  LspPosition,
  LspWorkspaceSymbolsResult,
  NonBlankString,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  PositiveInt,
  ThreadId,
} from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as WorkspaceLspService from "../../../lsp/WorkspaceLspService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ProjectService.ProjectService,
  WorkspaceLspService.WorkspaceLspService,
];

const LspHoverTool = Tool.make("t3_lsp_hover", {
  description:
    "Read-only LSP hover (type signature and docs) at a 0-based position. Omit `cwd` to use this thread's workspace.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    cwd: Schema.optional(NonBlankString),
    relativePath: NonBlankString,
    position: LspPosition,
  }),
  success: LspHoverResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "LSP hover")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const LspNavigateTool = Tool.make("t3_lsp_navigate", {
  description:
    "Read-only LSP code navigation (`definition`, `typeDefinition`, `implementation`, `references`) at a 0-based position.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    cwd: Schema.optional(NonBlankString),
    relativePath: NonBlankString,
    position: LspPosition,
    kind: LspNavigateKind,
    limit: Schema.optional(PositiveInt),
  }),
  success: LspNavigateResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "LSP navigate")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const LspSymbolsTool = Tool.make("t3_lsp_symbols", {
  description:
    "Read-only LSP symbols: pass `relativePath` for file outline symbols, or `query` for workspace symbol search.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    cwd: Schema.optional(NonBlankString),
    relativePath: Schema.optional(NonBlankString),
    query: Schema.optional(Schema.String),
    limit: Schema.optional(PositiveInt),
  }),
  success: Schema.Union([LspDocumentSymbolsResult, LspWorkspaceSymbolsResult]),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "LSP symbols")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const LspToolkit = Toolkit.make(LspHoverTool, LspNavigateTool, LspSymbolsTool);
