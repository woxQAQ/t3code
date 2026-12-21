import { EMPTY_LSP_CAPABILITIES, type LspCapabilities, type LspServerId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  encodeLspMessage,
  filePathToUri,
  LspMessageFramer,
  parseServerCapabilities,
} from "./LspProtocol.ts";

const INITIALIZE_TIMEOUT = Duration.seconds(15);
const SHUTDOWN_TIMEOUT = Duration.seconds(2);

export class LspClientRequestError extends Schema.TaggedError<LspClientRequestError>()(
  "LspClientRequestError",
  {
    serverId: Schema.String,
    method: Schema.String,
    reason: Schema.Literals(["timeout", "closed", "rpc_error", "protocol_error"]),
    rpcCode: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `LSP request '${this.method}' for '${this.serverId}' failed (${this.reason}).`;
  }
}

export class LspClientStartError extends Schema.TaggedError<LspClientStartError>()(
  "LspClientStartError",
  {
    serverId: Schema.String,
    command: Schema.String,
    phase: Schema.Literals(["spawn", "initialize"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to start language server '${this.serverId}' during ${this.phase}.`;
  }
}

export interface LspClientHandle {
  readonly serverId: LspServerId;
  readonly command: string;
  readonly capabilities: LspCapabilities;
  readonly isClosed: () => boolean;
  readonly isIndexing: () => boolean;
  readonly request: (
    method: string,
    params: unknown,
    timeout: Duration.Input,
  ) => Effect.Effect<unknown, LspClientRequestError>;
  readonly notify: (method: string, params: unknown) => Effect.Effect<void, LspClientRequestError>;
  readonly close: Effect.Effect<void>;
}

interface PendingRequest {
  readonly method: string;
  readonly deferred: Deferred.Deferred<unknown, LspClientRequestError>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const spawnLspClient = Effect.fn("LspClient.spawn")(function* (input: {
  readonly serverId: LspServerId;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly onExit?: () => void;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const scope = yield* Scope.make();

  const handle = yield* spawner
    .spawn(
      ChildProcess.make(input.command, [...input.args], {
        cwd: input.cwd,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      }),
    )
    .pipe(
      Scope.provide(scope),
      Effect.mapError(
        (cause) =>
          new LspClientStartError({
            serverId: input.serverId,
            command: input.command,
            phase: "spawn",
            cause,
          }),
      ),
    );

  const outbound = yield* Queue.unbounded<Uint8Array>();
  const pending = new Map<number, PendingRequest>();
  const activeProgressTokens = new Set<string>();
  let nextId = 1;
  let closed = false;
  let capabilities: LspCapabilities = EMPTY_LSP_CAPABILITIES;

  const rootUri = filePathToUri(input.cwd);
  const rootName = path.basename(input.cwd) || input.cwd;

  const failAllPending = (reason: "closed" | "protocol_error", cause?: unknown) =>
    Effect.sync(() => {
      if (closed) return;
      closed = true;
      for (const [, entry] of pending) {
        Deferred.doneUnsafe(
          entry.deferred,
          Exit.fail(
            new LspClientRequestError({
              serverId: input.serverId,
              method: entry.method,
              reason,
              ...(cause === undefined ? {} : { cause }),
            }),
          ),
        );
      }
      pending.clear();
      activeProgressTokens.clear();
    });

  const enqueueMessage = (payload: unknown): Effect.Effect<void, LspClientRequestError> =>
    Effect.suspend(() => {
      if (closed) {
        return Effect.fail(
          new LspClientRequestError({
            serverId: input.serverId,
            method: "write",
            reason: "closed",
          }),
        );
      }
      return Queue.offer(outbound, encodeLspMessage(payload)).pipe(Effect.asVoid);
    });

  const replyServerRequest = (id: unknown, method: string, params: unknown) => {
    if (method === "workspace/configuration") {
      const items = isRecord(params) && Array.isArray(params["items"]) ? params["items"] : [];
      return enqueueMessage({
        jsonrpc: "2.0",
        id,
        result: items.map(() => ({})),
      });
    }
    if (method === "workspace/workspaceFolders") {
      return enqueueMessage({
        jsonrpc: "2.0",
        id,
        result: [{ uri: rootUri, name: rootName }],
      });
    }
    if (
      method === "window/workDoneProgress/create" ||
      method === "client/registerCapability" ||
      method === "client/unregisterCapability"
    ) {
      return enqueueMessage({
        jsonrpc: "2.0",
        id,
        result: null,
      });
    }
    return enqueueMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "Method not supported in read-only client" },
    });
  };

  const handleIncomingMessage = (message: unknown): Effect.Effect<void> => {
    if (!isRecord(message)) return Effect.void;

    const method = message["method"];
    const hasId = Object.hasOwn(message, "id");

    // Server-to-client request
    if (typeof method === "string" && hasId) {
      return replyServerRequest(message["id"], method, message["params"]).pipe(Effect.ignore);
    }

    // Server-to-client notification
    if (typeof method === "string" && !hasId) {
      if (method === "$/progress" && isRecord(message["params"])) {
        const token = String(message["params"]["token"] ?? "");
        const value = message["params"]["value"];
        if (token.length > 0 && isRecord(value)) {
          if (value["kind"] === "begin") activeProgressTokens.add(token);
          else if (value["kind"] === "end") activeProgressTokens.delete(token);
        }
      }
      return Effect.void;
    }

    // Response to client request
    if (hasId && typeof message["id"] === "number") {
      const entry = pending.get(message["id"]);
      if (!entry) return Effect.void;
      pending.delete(message["id"]);
      const error = message["error"];
      if (isRecord(error)) {
        const rpcCode = typeof error["code"] === "number" ? error["code"] : undefined;
        Deferred.doneUnsafe(
          entry.deferred,
          Exit.fail(
            new LspClientRequestError({
              serverId: input.serverId,
              method: entry.method,
              reason: "rpc_error",
              ...(rpcCode === undefined ? {} : { rpcCode }),
            }),
          ),
        );
      } else {
        Deferred.doneUnsafe(entry.deferred, Exit.succeed(message["result"]));
      }
    }

    return Effect.void;
  };

  const writerFiber = yield* Stream.fromQueue(outbound).pipe(
    Stream.run(handle.stdin),
    Effect.catch(() => failAllPending("closed")),
    Effect.forkScoped,
    Scope.provide(scope),
  );

  const framer = new LspMessageFramer();
  const readerFiber = yield* handle.stdout.pipe(
    Stream.runForEach((chunk) =>
      Effect.forEach(framer.push(chunk), handleIncomingMessage, { discard: true }),
    ),
    Effect.ensuring(
      failAllPending("closed").pipe(Effect.andThen(Effect.sync(() => input.onExit?.()))),
    ),
    Effect.ignore,
    Effect.forkScoped,
    Scope.provide(scope),
  );

  const stderrFiber = yield* handle.stderr.pipe(
    Stream.runDrain,
    Effect.ignore,
    Effect.forkScoped,
    Scope.provide(scope),
  );

  const sendRequest = Effect.fn("LspClient.request")(function* (
    method: string,
    params: unknown,
    timeout: Duration.Input,
  ): Effect.fn.Return<unknown, LspClientRequestError> {
    if (closed) {
      return yield* new LspClientRequestError({
        serverId: input.serverId,
        method,
        reason: "closed",
      });
    }
    const id = nextId++;
    const deferred = yield* Deferred.make<unknown, LspClientRequestError>();
    pending.set(id, { method, deferred });

    yield* enqueueMessage({
      jsonrpc: "2.0",
      id,
      method,
      params,
    }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          pending.delete(id);
        }),
      ),
    );

    const cancelOnInterrupt = Effect.suspend(() => {
      if (!pending.delete(id)) return Effect.void;
      return enqueueMessage({
        jsonrpc: "2.0",
        method: "$/cancelRequest",
        params: { id },
      }).pipe(Effect.ignore);
    });

    return yield* Deferred.await(deferred).pipe(
      Effect.timeoutOption(timeout),
      Effect.flatMap((maybeResult) => {
        if (maybeResult._tag === "Some") {
          return Effect.succeed(maybeResult.value);
        }
        return cancelOnInterrupt.pipe(
          Effect.andThen(
            Effect.fail(
              new LspClientRequestError({
                serverId: input.serverId,
                method,
                reason: "timeout",
              }),
            ),
          ),
        );
      }),
      Effect.onInterrupt(() => cancelOnInterrupt),
    );
  });

  const sendNotify = Effect.fn("LspClient.notify")(function* (
    method: string,
    params: unknown,
  ): Effect.fn.Return<void, LspClientRequestError> {
    yield* enqueueMessage({
      jsonrpc: "2.0",
      method,
      params,
    });
  });

  const close: Effect.Effect<void> = Effect.uninterruptible(
    Effect.gen(function* () {
      if (!closed) {
        yield* sendRequest("shutdown", null, SHUTDOWN_TIMEOUT).pipe(Effect.ignore);
        yield* sendNotify("exit", null).pipe(Effect.ignore);
      }
      yield* failAllPending("closed");
      yield* Queue.shutdown(outbound).pipe(Effect.ignore);
      yield* Fiber.interrupt(writerFiber).pipe(Effect.ignore);
      yield* Fiber.interrupt(readerFiber).pipe(Effect.ignore);
      yield* Fiber.interrupt(stderrFiber).pipe(Effect.ignore);
      yield* Scope.close(scope, Exit.void).pipe(Effect.ignore);
    }),
  );

  // Handshake: strictly read-only capabilities and UTF-16 position encoding.
  const initResult = yield* sendRequest(
    "initialize",
    {
      processId: process.pid,
      clientInfo: { name: "T3 Code", version: "1.0.0" },
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: rootName }],
      capabilities: {
        general: {
          positionEncodings: ["utf-16"],
        },
        window: {
          workDoneProgress: true,
        },
        workspace: {
          workspaceFolders: true,
          configuration: true,
          symbol: { dynamicRegistration: false },
        },
        textDocument: {
          synchronization: {
            dynamicRegistration: false,
            willSave: false,
            willSaveWaitUntil: false,
            didSave: false,
          },
          hover: {
            dynamicRegistration: false,
            contentFormat: ["markdown", "plaintext"],
          },
          definition: {
            dynamicRegistration: false,
            linkSupport: true,
          },
          typeDefinition: {
            dynamicRegistration: false,
            linkSupport: true,
          },
          implementation: {
            dynamicRegistration: false,
            linkSupport: true,
          },
          references: {
            dynamicRegistration: false,
          },
          documentSymbol: {
            dynamicRegistration: false,
            hierarchicalDocumentSymbolSupport: true,
          },
        },
      },
    },
    INITIALIZE_TIMEOUT,
  ).pipe(
    Effect.tapError(() => close),
    Effect.mapError(
      (cause) =>
        new LspClientStartError({
          serverId: input.serverId,
          command: input.command,
          phase: "initialize",
          cause: Cause.fail(cause),
        }),
    ),
  );

  capabilities = parseServerCapabilities(
    isRecord(initResult) ? initResult["capabilities"] : undefined,
  );

  yield* sendNotify("initialized", {}).pipe(
    Effect.tapError(() => close),
    Effect.mapError(
      (cause) =>
        new LspClientStartError({
          serverId: input.serverId,
          command: input.command,
          phase: "initialize",
          cause: Cause.fail(cause),
        }),
    ),
  );

  const client: LspClientHandle = {
    serverId: input.serverId,
    command: input.command,
    capabilities,
    isClosed: () => closed,
    isIndexing: () => activeProgressTokens.size > 0,
    request: sendRequest,
    notify: sendNotify,
    close,
  };

  return client;
});
