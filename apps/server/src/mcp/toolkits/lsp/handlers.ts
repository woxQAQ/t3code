import { OrchestratorMcpFailure, type LspRequestError, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as WorkspaceLspService from "../../../lsp/WorkspaceLspService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readThread, unavailable } from "../../threadAccess.ts";
import { LspToolkit } from "./tools.ts";

function mapLspFailure(error: LspRequestError): OrchestratorMcpFailure {
  const code =
    error.code === "unknown_workspace" ||
    error.code === "invalid_request" ||
    error.code === "document_too_large"
      ? "invalid_request"
      : "orchestration_error";
  return new OrchestratorMcpFailure({ code, message: error.message });
}

const resolveWorkspaceCwd = Effect.fn("McpLsp.resolveWorkspaceCwd")(function* (input: {
  readonly cwd?: string | undefined;
  readonly threadId?: ThreadId | undefined;
}) {
  if (input.cwd !== undefined) return input.cwd;
  const {
    projection: { thread },
  } = yield* readThread(input.threadId);
  if (thread.worktreePath) return thread.worktreePath;
  const projects = yield* ProjectService.ProjectService;
  const project = yield* projects.getById(thread.projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The thread's project was not found.",
    });
  }
  return project.value.workspaceRoot;
});

const handlers = {
  t3_lsp_hover: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const cwd = yield* resolveWorkspaceCwd(input);
      const lsp = yield* WorkspaceLspService.WorkspaceLspService;
      return yield* lsp
        .hover({
          cwd,
          relativePath: input.relativePath,
          position: input.position,
        })
        .pipe(Effect.mapError(mapLspFailure));
    }),
  ),
  t3_lsp_navigate: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const cwd = yield* resolveWorkspaceCwd(input);
      const lsp = yield* WorkspaceLspService.WorkspaceLspService;
      return yield* lsp
        .navigate({
          cwd,
          relativePath: input.relativePath,
          position: input.position,
          kind: input.kind,
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        })
        .pipe(Effect.mapError(mapLspFailure));
    }),
  ),
  t3_lsp_symbols: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const cwd = yield* resolveWorkspaceCwd(input);
      const lsp = yield* WorkspaceLspService.WorkspaceLspService;
      if (input.relativePath !== undefined) {
        return yield* lsp
          .documentSymbols({
            cwd,
            relativePath: input.relativePath,
          })
          .pipe(Effect.mapError(mapLspFailure));
      }
      if (input.query !== undefined) {
        return yield* lsp
          .workspaceSymbols({
            cwd,
            query: input.query,
            ...(input.limit === undefined ? {} : { limit: input.limit }),
          })
          .pipe(Effect.mapError(mapLspFailure));
      }
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message:
          "Pass either `relativePath` for document symbols or `query` for workspace symbols.",
      });
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LspToolkit.tools>;

export const layer = McpToolAccess.toLayer(LspToolkit, handlers);
