import {
  DEFAULT_SERVER_SETTINGS,
  EMPTY_LSP_CAPABILITIES,
  LSP_DEFINITION_MAX_LOCATIONS,
  LSP_MAX_FILE_BYTES,
  LSP_REFERENCES_MAX_LOCATIONS,
  LSP_WORKSPACE_SYMBOLS_MAX,
  LspRequestError,
  type LspActiveServerInfo,
  type LspCapabilities,
  type LspDocumentSymbolsInput,
  type LspDocumentSymbolsResult,
  type LspHoverInput,
  type LspHoverResult,
  type LspListActiveResult,
  type LspLocation,
  type LspNavigateInput,
  type LspNavigateKind,
  type LspNavigateResult,
  type LspPresetStatus,
  type LspRestartInput,
  type LspRestartResult,
  type LspServerId,
  type LspServerState,
  type LspStatusInput,
  type LspStatusResult,
  type LspWorkspaceSymbol,
  type LspWorkspaceSymbolsInput,
  type LspWorkspaceSymbolsResult,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import {
  LspClientRequestError,
  LspClientStartError,
  spawnLspClient,
  type LspClientHandle,
} from "./LspClient.ts";
import {
  extractPreviewLine,
  filePathToUri,
  languageIdForPath,
  normalizeDocumentSymbols,
  normalizeHoverResult,
  normalizeRawLocations,
  normalizeRawWorkspaceSymbols,
  uriToFilePath,
} from "./LspProtocol.ts";
import {
  collectConfiguredPresets,
  matchPresetForPath,
  resolveExecutableOnPath,
  resolvePresetCommand,
  type PresetEntry,
} from "./LspRegistry.ts";

const MAX_ACTIVE_SERVERS = 4;
const IDLE_TTL_MS = 10 * 60 * 1000;
const IDLE_SWEEP_INTERVAL = Duration.seconds(60);
const EXECUTABLE_CACHE_TTL_MS = 60 * 1000;
const CRASH_WINDOW_MS = 5 * 60 * 1000;
const MAX_CRASHES_IN_WINDOW = 3;
const MAX_OPEN_DOCUMENTS = 64;

const HOVER_TIMEOUT = Duration.seconds(2);
const NAVIGATE_DEFINITION_TIMEOUT = Duration.seconds(3);
const NAVIGATE_REFERENCES_TIMEOUT = Duration.seconds(5);
const DOCUMENT_SYMBOLS_TIMEOUT = Duration.seconds(3);
const WORKSPACE_SYMBOLS_TIMEOUT = Duration.seconds(5);

const WORKSPACE_ROOT_MARKERS: ReadonlyArray<{
  readonly serverId: LspServerId;
  readonly files: ReadonlyArray<string>;
}> = [
  { serverId: "typescript", files: ["tsconfig.json", "jsconfig.json", "package.json"] },
  { serverId: "rust", files: ["Cargo.toml"] },
  { serverId: "go", files: ["go.mod", "go.work"] },
  { serverId: "python", files: ["pyproject.toml", "pyrightconfig.json", "setup.py"] },
  { serverId: "cpp", files: ["compile_commands.json", "CMakeLists.txt"] },
];

interface OpenDocumentRecord {
  readonly uri: string;
  readonly version: number;
  readonly mtimeMs: number;
  readonly size: number;
  lastAccessedAt: number;
}

interface ActiveServerSlot {
  readonly key: string;
  readonly cwd: string;
  readonly serverId: LspServerId;
  readonly command: string;
  readonly client: LspClientHandle;
  readonly openDocuments: Map<string, OpenDocumentRecord>;
  readonly syncLock: Semaphore.Semaphore;
  lastActiveAt: number;
  inFlight: number;
}

interface StartingServerSlot {
  readonly key: string;
  readonly cwd: string;
  readonly serverId: LspServerId;
  readonly deferred: Deferred.Deferred<ActiveServerSlot, LspRequestError>;
  readonly startedAt: number;
}

interface ExecutableCacheEntry {
  readonly resolved: string | null;
  readonly checkedAt: number;
}

function poolKey(canonicalCwd: string, serverId: LspServerId): string {
  return `${canonicalCwd}\0${serverId}`;
}

function navigateMethod(kind: LspNavigateKind): string {
  switch (kind) {
    case "definition":
      return "textDocument/definition";
    case "typeDefinition":
      return "textDocument/typeDefinition";
    case "implementation":
      return "textDocument/implementation";
    case "references":
      return "textDocument/references";
  }
}

function isCapabilitySupported(capabilities: LspCapabilities, kind: LspNavigateKind): boolean {
  switch (kind) {
    case "definition":
      return capabilities.definition;
    case "typeDefinition":
      return capabilities.typeDefinition;
    case "implementation":
      return capabilities.implementation;
    case "references":
      return capabilities.references;
  }
}

function isLikelyBinary(bytes: Uint8Array): boolean {
  const sampleLength = Math.min(bytes.byteLength, 8192);
  for (let i = 0; i < sampleLength; i += 1) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

function normalizeRelativeSlashes(relativePath: string): string {
  return relativePath.replace(/\\/g, "/");
}

export class WorkspaceLspService extends Context.Service<
  WorkspaceLspService,
  {
    readonly status: (input: LspStatusInput) => Effect.Effect<LspStatusResult, LspRequestError>;
    readonly hover: (input: LspHoverInput) => Effect.Effect<LspHoverResult, LspRequestError>;
    readonly navigate: (
      input: LspNavigateInput,
    ) => Effect.Effect<LspNavigateResult, LspRequestError>;
    readonly documentSymbols: (
      input: LspDocumentSymbolsInput,
    ) => Effect.Effect<LspDocumentSymbolsResult, LspRequestError>;
    readonly workspaceSymbols: (
      input: LspWorkspaceSymbolsInput,
    ) => Effect.Effect<LspWorkspaceSymbolsResult, LspRequestError>;
    readonly listActive: () => Effect.Effect<LspListActiveResult>;
    readonly restart: (input: LspRestartInput) => Effect.Effect<LspRestartResult>;
    readonly evictWorkspace: (cwd: string) => Effect.Effect<void>;
  }
>()("t3/lsp/WorkspaceLspService") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const isServerInternalPath = yield* makeIsServerInternalPath;

  const activeSlots = new Map<string, ActiveServerSlot>();
  const startingSlots = new Map<string, StartingServerSlot>();
  const crashHistory = new Map<string, Array<number>>();
  const executableCache = new Map<string, ExecutableCacheEntry>();

  const clock = yield* Clock.Clock;
  const nowMs = Clock.currentTimeMillis;

  const readSettings = settingsService.getSettings.pipe(
    Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
  );

  const lookupExecutable = Effect.fnUntraced(function* (command: string) {
    const now = yield* nowMs;
    const cached = executableCache.get(command);
    if (cached && now - cached.checkedAt < EXECUTABLE_CACHE_TTL_MS) {
      return cached.resolved;
    }
    const resolved = yield* resolveExecutableOnPath(command).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    executableCache.set(command, { resolved, checkedAt: now });
    return resolved;
  });

  const isCircuitOpen = Effect.fnUntraced(function* (key: string) {
    const now = yield* nowMs;
    const timestamps = crashHistory.get(key);
    if (!timestamps) return false;
    const recent = timestamps.filter((ts) => now - ts < CRASH_WINDOW_MS);
    if (recent.length === 0) {
      crashHistory.delete(key);
      return false;
    }
    crashHistory.set(key, recent);
    return recent.length >= MAX_CRASHES_IN_WINDOW;
  });

  const recordCrash = (key: string, atMs: number) => {
    const existing = crashHistory.get(key) ?? [];
    const recent = existing.filter((ts) => atMs - ts < CRASH_WINDOW_MS);
    recent.push(atMs);
    crashHistory.set(key, recent);
  };

  const closeSlot = Effect.fn("WorkspaceLspService.closeSlot")(function* (slot: ActiveServerSlot) {
    if (activeSlots.get(slot.key) === slot) {
      activeSlots.delete(slot.key);
    }
    yield* slot.client.close;
  });

  const evictLruIfNeeded = Effect.fn("WorkspaceLspService.evictLruIfNeeded")(function* () {
    while (activeSlots.size >= MAX_ACTIVE_SERVERS) {
      let victim: ActiveServerSlot | null = null;
      for (const slot of activeSlots.values()) {
        if (slot.inFlight > 0) continue;
        if (!victim || slot.lastActiveAt < victim.lastActiveAt) {
          victim = slot;
        }
      }
      if (!victim) break;
      yield* closeSlot(victim);
    }
  });

  const sweepIdleServers = Effect.fn("WorkspaceLspService.sweepIdleServers")(function* () {
    const now = yield* nowMs;
    const expired: Array<ActiveServerSlot> = [];
    for (const slot of activeSlots.values()) {
      if (
        slot.inFlight === 0 &&
        (slot.client.isClosed() || now - slot.lastActiveAt >= IDLE_TTL_MS)
      ) {
        expired.push(slot);
      }
    }
    for (const slot of expired) {
      yield* closeSlot(slot);
    }
  });

  yield* Effect.repeat(
    sweepIdleServers().pipe(Effect.ignore),
    Schedule.spaced(IDLE_SWEEP_INTERVAL),
  ).pipe(Effect.forkScoped);

  yield* Effect.addFinalizer(() =>
    Effect.forEach([...activeSlots.values()], (slot) => closeSlot(slot), {
      concurrency: "unbounded",
      discard: true,
    }),
  );

  const canonicalizeKnownWorkspace = Effect.fn("WorkspaceLspService.canonicalizeKnownWorkspace")(
    function* (cwd: string) {
      yield* knownWorkspaces.assertContains(cwd).pipe(
        Effect.mapError(
          (cause) =>
            new LspRequestError({
              code: "unknown_workspace",
              message: cause.message,
              cause,
            }),
        ),
      );
      const resolved = path.resolve(cwd);
      return yield* fileSystem.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved));
    },
  );

  const resolveTargetFile = Effect.fn("WorkspaceLspService.resolveTargetFile")(function* (
    canonicalCwd: string,
    requestedPath: string,
  ) {
    let absolutePath: string;
    if (path.isAbsolute(requestedPath)) {
      absolutePath = path.resolve(requestedPath);
    } else {
      const resolved = yield* workspacePaths
        .resolveRelativePathWithinRoot({
          workspaceRoot: canonicalCwd,
          relativePath: requestedPath,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new LspRequestError({
                code: "invalid_request",
                message: cause.message,
                cause,
              }),
          ),
        );
      absolutePath = resolved.absolutePath;
    }

    const canonicalFile = yield* fileSystem
      .realPath(absolutePath)
      .pipe(Effect.orElseSucceed(() => absolutePath));

    if (yield* isServerInternalPath(canonicalFile)) {
      return yield* new LspRequestError({
        code: "invalid_request",
        message: "Requested file is not accessible to language servers.",
      });
    }

    return canonicalFile;
  });

  const getOrStartSlot = Effect.fn("WorkspaceLspService.getOrStartSlot")(function* (
    canonicalCwd: string,
    preset: PresetEntry,
  ): Effect.fn.Return<ActiveServerSlot, LspRequestError> {
    const key = poolKey(canonicalCwd, preset.serverId);

    const existing = activeSlots.get(key);
    if (existing && !existing.client.isClosed()) {
      existing.lastActiveAt = yield* nowMs;
      return existing;
    }
    if (existing) {
      activeSlots.delete(key);
    }

    const pendingStart = startingSlots.get(key);
    if (pendingStart) {
      return yield* Deferred.await(pendingStart.deferred);
    }

    if (yield* isCircuitOpen(key)) {
      return yield* new LspRequestError({
        code: "crashed",
        serverId: preset.serverId,
        message: `Language server '${preset.label}' crashed repeatedly. Restart it to try again.`,
      });
    }

    const resolvedCommand = yield* resolvePresetCommand(preset, lookupExecutable);
    if (!resolvedCommand) {
      return yield* new LspRequestError({
        code: "unavailable",
        serverId: preset.serverId,
        message: `Language server '${preset.label}' was not found on PATH.`,
      });
    }

    const deferred = yield* Deferred.make<ActiveServerSlot, LspRequestError>();
    const startedAt = yield* nowMs;
    startingSlots.set(key, {
      key,
      cwd: canonicalCwd,
      serverId: preset.serverId,
      deferred,
      startedAt,
    });

    const startEffect = Effect.gen(function* () {
      yield* evictLruIfNeeded();
      let intentionalClose = false;
      const client = yield* spawnLspClient({
        serverId: resolvedCommand.serverId,
        command: resolvedCommand.command,
        args: resolvedCommand.args,
        cwd: canonicalCwd,
        onExit: () => {
          const current = activeSlots.get(key);
          if (current && current.client === client) {
            activeSlots.delete(key);
          }
          if (!intentionalClose) {
            recordCrash(key, clock.currentTimeMillisUnsafe());
          }
        },
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(Path.Path, path),
        Effect.mapError((error: LspClientStartError) => {
          recordCrash(key, clock.currentTimeMillisUnsafe());
          return new LspRequestError({
            code: "crashed",
            serverId: preset.serverId,
            message: error.message,
            cause: error,
          });
        }),
      );

      const wrappedClient: LspClientHandle = {
        ...client,
        close: Effect.suspend(() => {
          intentionalClose = true;
          return client.close;
        }),
      };

      const slot: ActiveServerSlot = {
        key,
        cwd: canonicalCwd,
        serverId: resolvedCommand.serverId,
        command: resolvedCommand.command,
        client: wrappedClient,
        openDocuments: new Map(),
        syncLock: Semaphore.makeUnsafe(1),
        lastActiveAt: yield* nowMs,
        inFlight: 0,
      };
      activeSlots.set(key, slot);
      return slot;
    });

    const exit = yield* Effect.exit(startEffect);
    startingSlots.delete(key);
    yield* Deferred.done(deferred, exit);
    return yield* exit;
  });

  const syncDocumentSnapshot = Effect.fn("WorkspaceLspService.syncDocumentSnapshot")(function* (
    slot: ActiveServerSlot,
    filePath: string,
  ): Effect.fn.Return<string, LspRequestError> {
    return yield* slot.syncLock.withPermits(1)(
      Effect.gen(function* () {
        const stat = yield* fileSystem.stat(filePath).pipe(
          Effect.mapError(
            (cause) =>
              new LspRequestError({
                code: "invalid_request",
                serverId: slot.serverId,
                message: "Target file could not be read.",
                cause,
              }),
          ),
        );
        if (stat.type !== "File") {
          return yield* new LspRequestError({
            code: "invalid_request",
            serverId: slot.serverId,
            message: "Target path is not a regular file.",
          });
        }
        const byteSize = Number(stat.size);
        if (byteSize > LSP_MAX_FILE_BYTES) {
          return yield* new LspRequestError({
            code: "document_too_large",
            serverId: slot.serverId,
            message: "File exceeds the read-only LSP size limit.",
          });
        }

        const uri = filePathToUri(filePath);
        const mtimeMs = Option.match(stat.mtime, {
          onNone: () => 0,
          onSome: (date) => date.getTime(),
        });
        const now = yield* nowMs;
        const existing = slot.openDocuments.get(uri);

        if (existing && existing.mtimeMs === mtimeMs && existing.size === byteSize) {
          existing.lastAccessedAt = now;
          return uri;
        }

        const bytes = yield* fileSystem.readFile(filePath).pipe(
          Effect.mapError(
            (cause) =>
              new LspRequestError({
                code: "invalid_request",
                serverId: slot.serverId,
                message: "Target file could not be read.",
                cause,
              }),
          ),
        );
        if (bytes.byteLength > LSP_MAX_FILE_BYTES) {
          return yield* new LspRequestError({
            code: "document_too_large",
            serverId: slot.serverId,
            message: "File exceeds the read-only LSP size limit.",
          });
        }
        if (isLikelyBinary(bytes)) {
          return yield* new LspRequestError({
            code: "invalid_request",
            serverId: slot.serverId,
            message: "Binary files are not supported by language servers.",
          });
        }
        const text = new TextDecoder().decode(bytes);

        if (!existing) {
          // Evict oldest open document when over the per-server cap.
          while (slot.openDocuments.size >= MAX_OPEN_DOCUMENTS) {
            let oldest: OpenDocumentRecord | null = null;
            for (const doc of slot.openDocuments.values()) {
              if (!oldest || doc.lastAccessedAt < oldest.lastAccessedAt) {
                oldest = doc;
              }
            }
            if (!oldest) break;
            slot.openDocuments.delete(oldest.uri);
            yield* slot.client
              .notify("textDocument/didClose", { textDocument: { uri: oldest.uri } })
              .pipe(Effect.ignore);
          }

          yield* slot.client
            .notify("textDocument/didOpen", {
              textDocument: {
                uri,
                languageId: languageIdForPath(filePath),
                version: 1,
                text,
              },
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new LspRequestError({
                    code: "protocol_error",
                    serverId: slot.serverId,
                    message: cause.message,
                    cause,
                  }),
              ),
            );
          slot.openDocuments.set(uri, {
            uri,
            version: 1,
            mtimeMs,
            size: byteSize,
            lastAccessedAt: now,
          });
        } else {
          const nextVersion = existing.version + 1;
          yield* slot.client
            .notify("textDocument/didChange", {
              textDocument: { uri, version: nextVersion },
              contentChanges: [{ text }],
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new LspRequestError({
                    code: "protocol_error",
                    serverId: slot.serverId,
                    message: cause.message,
                    cause,
                  }),
              ),
            );
          slot.openDocuments.set(uri, {
            uri,
            version: nextVersion,
            mtimeMs,
            size: byteSize,
            lastAccessedAt: now,
          });
        }

        return uri;
      }),
    );
  });

  const withActiveSlot = <A>(
    slot: ActiveServerSlot,
    run: (client: LspClientHandle) => Effect.Effect<A, LspClientRequestError>,
  ): Effect.Effect<A, LspRequestError> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        slot.inFlight += 1;
      }),
      () =>
        run(slot.client).pipe(
          Effect.mapError((error) => {
            if (error.reason === "timeout") {
              return new LspRequestError({
                code: slot.client.isIndexing() ? "indexing" : "timeout",
                serverId: slot.serverId,
                message: slot.client.isIndexing()
                  ? "Language server is still indexing the workspace."
                  : error.message,
                cause: error,
              });
            }
            if (error.reason === "closed") {
              return new LspRequestError({
                code: "crashed",
                serverId: slot.serverId,
                message: "Language server exited unexpectedly.",
                cause: error,
              });
            }
            return new LspRequestError({
              code: "protocol_error",
              serverId: slot.serverId,
              message: error.message,
              cause: error,
            });
          }),
        ),
      () =>
        Effect.gen(function* () {
          slot.inFlight = Math.max(0, slot.inFlight - 1);
          slot.lastActiveAt = yield* nowMs;
        }),
    );

  const resolveEnabledPresetForPath = Effect.fnUntraced(function* (filePath: string) {
    const settings = yield* readSettings;
    if (!settings.lspEnabled) {
      return { enabled: false as const, preset: null };
    }
    const preset = matchPresetForPath(filePath, settings);
    return { enabled: true as const, preset };
  });

  const toClientLocationPath = Effect.fnUntraced(function* (
    canonicalCwd: string,
    uri: string,
  ): Effect.fn.Return<{
    readonly path: string;
    readonly isExternal: boolean;
    readonly absolutePath: string;
  } | null> {
    const rawPath = uriToFilePath(uri);
    if (!rawPath) return null;
    const resolved = yield* fileSystem
      .realPath(rawPath)
      .pipe(Effect.orElseSucceed(() => path.resolve(rawPath)));
    if (yield* isServerInternalPath(resolved)) return null;
    if (KnownWorkspaces.isWithinRoot(path, resolved, canonicalCwd)) {
      const relative = normalizeRelativeSlashes(path.relative(canonicalCwd, resolved));
      if (relative.length === 0) return null;
      return { path: relative, isExternal: false, absolutePath: resolved };
    }
    return { path: resolved, isExternal: true, absolutePath: resolved };
  });

  const status: WorkspaceLspService["Service"]["status"] = Effect.fn("WorkspaceLspService.status")(
    function* (input) {
      const canonicalCwd = yield* canonicalizeKnownWorkspace(input.cwd);
      const { enabled, preset } = yield* resolveEnabledPresetForPath(input.relativePath);
      if (!enabled) {
        return {
          serverId: null,
          state: "disabled" as LspServerState,
          capabilities: EMPTY_LSP_CAPABILITIES,
        };
      }
      if (!preset) {
        return {
          serverId: null,
          state: "unavailable" as LspServerState,
          capabilities: EMPTY_LSP_CAPABILITIES,
        };
      }
      if (!preset.enabled) {
        return {
          serverId: preset.serverId,
          state: "disabled" as LspServerState,
          capabilities: EMPTY_LSP_CAPABILITIES,
        };
      }

      const key = poolKey(canonicalCwd, preset.serverId);
      const active = activeSlots.get(key);
      if (active && !active.client.isClosed()) {
        return {
          serverId: preset.serverId,
          state: active.client.isIndexing() ? ("starting" as const) : ("ready" as const),
          capabilities: active.client.capabilities,
        };
      }
      if (startingSlots.has(key)) {
        return {
          serverId: preset.serverId,
          state: "starting" as const,
          capabilities: EMPTY_LSP_CAPABILITIES,
        };
      }
      if (yield* isCircuitOpen(key)) {
        return {
          serverId: preset.serverId,
          state: "error" as const,
          capabilities: EMPTY_LSP_CAPABILITIES,
          statusMessage: `Language server '${preset.label}' crashed repeatedly.`,
        };
      }

      const resolved = yield* resolvePresetCommand(preset, lookupExecutable);
      if (!resolved) {
        return {
          serverId: preset.serverId,
          state: "unavailable" as const,
          capabilities: EMPTY_LSP_CAPABILITIES,
        };
      }

      return {
        serverId: preset.serverId,
        state: "idle" as const,
        capabilities: {
          hover: true,
          definition: true,
          typeDefinition: true,
          implementation: true,
          references: true,
          documentSymbol: true,
          workspaceSymbol: true,
        },
      };
    },
  );

  const requirePreset = Effect.fnUntraced(function* (relativePath: string) {
    const { enabled, preset } = yield* resolveEnabledPresetForPath(relativePath);
    if (!enabled) {
      return yield* new LspRequestError({
        code: "disabled",
        message: "Language server support is disabled in environment settings.",
      });
    }
    if (!preset) {
      return yield* new LspRequestError({
        code: "unavailable",
        message: "No language server is configured for this file type.",
      });
    }
    if (!preset.enabled) {
      return yield* new LspRequestError({
        code: "disabled",
        serverId: preset.serverId,
        message: `Language server '${preset.label}' is disabled.`,
      });
    }
    return preset;
  });

  const hover: WorkspaceLspService["Service"]["hover"] = Effect.fn("WorkspaceLspService.hover")(
    function* (input) {
      const canonicalCwd = yield* canonicalizeKnownWorkspace(input.cwd);
      const preset = yield* requirePreset(input.relativePath);
      const filePath = yield* resolveTargetFile(canonicalCwd, input.relativePath);
      const slot = yield* getOrStartSlot(canonicalCwd, preset);
      if (!slot.client.capabilities.hover) {
        return { markdown: null };
      }
      const uri = yield* syncDocumentSnapshot(slot, filePath);
      const raw = yield* withActiveSlot(slot, (client) =>
        client.request(
          "textDocument/hover",
          {
            textDocument: { uri },
            position: input.position,
          },
          HOVER_TIMEOUT,
        ),
      );
      return normalizeHoverResult(raw);
    },
  );

  const navigate: WorkspaceLspService["Service"]["navigate"] = Effect.fn(
    "WorkspaceLspService.navigate",
  )(function* (input) {
    const canonicalCwd = yield* canonicalizeKnownWorkspace(input.cwd);
    const preset = yield* requirePreset(input.relativePath);
    const filePath = yield* resolveTargetFile(canonicalCwd, input.relativePath);
    const slot = yield* getOrStartSlot(canonicalCwd, preset);
    if (!isCapabilitySupported(slot.client.capabilities, input.kind)) {
      return { locations: [], truncated: false };
    }
    const uri = yield* syncDocumentSnapshot(slot, filePath);
    const method = navigateMethod(input.kind);
    const params =
      input.kind === "references"
        ? {
            textDocument: { uri },
            position: input.position,
            context: { includeDeclaration: true },
          }
        : {
            textDocument: { uri },
            position: input.position,
          };
    const timeout =
      input.kind === "references" ? NAVIGATE_REFERENCES_TIMEOUT : NAVIGATE_DEFINITION_TIMEOUT;
    const raw = yield* withActiveSlot(slot, (client) => client.request(method, params, timeout));
    const rawLocations = normalizeRawLocations(raw);

    const maxCap =
      input.kind === "references" ? LSP_REFERENCES_MAX_LOCATIONS : LSP_DEFINITION_MAX_LOCATIONS;
    const limit = input.limit ? Math.min(input.limit, maxCap) : maxCap;

    const locations: Array<LspLocation> = [];
    const seen = new Set<string>();
    const fileTextCache = new Map<string, string | null>();
    let truncated = false;

    const readCachedText = Effect.fnUntraced(function* (absolutePath: string) {
      if (fileTextCache.has(absolutePath)) {
        return fileTextCache.get(absolutePath) ?? null;
      }
      const stat = yield* fileSystem.stat(absolutePath).pipe(Effect.orElseSucceed(() => null));
      if (!stat || stat.type !== "File" || Number(stat.size) > LSP_MAX_FILE_BYTES) {
        fileTextCache.set(absolutePath, null);
        return null;
      }
      const text = yield* fileSystem
        .readFileString(absolutePath)
        .pipe(Effect.orElseSucceed(() => null));
      fileTextCache.set(absolutePath, text);
      return text;
    });

    for (const loc of rawLocations) {
      if (locations.length >= limit) {
        truncated = true;
        break;
      }
      const resolved = yield* toClientLocationPath(canonicalCwd, loc.uri);
      if (!resolved) continue;
      const dedupeKey = `${resolved.path}:${loc.range.start.line}:${loc.range.start.character}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const text = yield* readCachedText(resolved.absolutePath);
      const previewLine = text ? extractPreviewLine(text, loc.range.start.line) : undefined;
      locations.push({
        path: resolved.path,
        isExternal: resolved.isExternal,
        range: loc.range,
        ...(previewLine !== undefined ? { previewLine } : {}),
      });
    }

    return { locations, truncated };
  });

  const documentSymbols: WorkspaceLspService["Service"]["documentSymbols"] = Effect.fn(
    "WorkspaceLspService.documentSymbols",
  )(function* (input) {
    const canonicalCwd = yield* canonicalizeKnownWorkspace(input.cwd);
    const preset = yield* requirePreset(input.relativePath);
    const filePath = yield* resolveTargetFile(canonicalCwd, input.relativePath);
    const slot = yield* getOrStartSlot(canonicalCwd, preset);
    if (!slot.client.capabilities.documentSymbol) {
      return { symbols: [], truncated: false };
    }
    const uri = yield* syncDocumentSnapshot(slot, filePath);
    const raw = yield* withActiveSlot(slot, (client) =>
      client.request(
        "textDocument/documentSymbol",
        { textDocument: { uri } },
        DOCUMENT_SYMBOLS_TIMEOUT,
      ),
    );
    return normalizeDocumentSymbols(raw);
  });

  const detectWorkspacePreset = Effect.fnUntraced(function* (
    canonicalCwd: string,
    presets: ReadonlyArray<PresetEntry>,
  ) {
    for (const marker of WORKSPACE_ROOT_MARKERS) {
      const preset = presets.find((entry) => entry.serverId === marker.serverId && entry.enabled);
      if (!preset) continue;
      for (const file of marker.files) {
        const exists = yield* fileSystem
          .exists(path.join(canonicalCwd, file))
          .pipe(Effect.orElseSucceed(() => false));
        if (exists) {
          const resolved = yield* resolvePresetCommand(preset, lookupExecutable);
          if (resolved) return preset;
        }
      }
    }
    return null;
  });

  const workspaceSymbols: WorkspaceLspService["Service"]["workspaceSymbols"] = Effect.fn(
    "WorkspaceLspService.workspaceSymbols",
  )(function* (input) {
    const canonicalCwd = yield* canonicalizeKnownWorkspace(input.cwd);
    const settings = yield* readSettings;
    if (!settings.lspEnabled) {
      return { symbols: [], truncated: false };
    }

    const matchingSlots: Array<ActiveServerSlot> = [];
    for (const slot of activeSlots.values()) {
      if (slot.cwd === canonicalCwd && !slot.client.isClosed()) {
        matchingSlots.push(slot);
      }
    }

    if (matchingSlots.length === 0) {
      const presets = collectConfiguredPresets(settings);
      const detected = yield* detectWorkspacePreset(canonicalCwd, presets);
      if (!detected) {
        return { symbols: [], truncated: false };
      }
      const started = yield* getOrStartSlot(canonicalCwd, detected);
      matchingSlots.push(started);
    }

    const cap = input.limit
      ? Math.min(input.limit, LSP_WORKSPACE_SYMBOLS_MAX)
      : LSP_WORKSPACE_SYMBOLS_MAX;
    const combined: Array<LspWorkspaceSymbol> = [];
    let truncated = false;

    for (const slot of matchingSlots) {
      if (!slot.client.capabilities.workspaceSymbol) continue;
      const raw = yield* withActiveSlot(slot, (client) =>
        client.request("workspace/symbol", { query: input.query }, WORKSPACE_SYMBOLS_TIMEOUT),
      ).pipe(Effect.orElseSucceed(() => null));
      const normalized = normalizeRawWorkspaceSymbols(raw, cap - combined.length);
      if (normalized.truncated) truncated = true;
      for (const sym of normalized.symbols) {
        if (combined.length >= cap) {
          truncated = true;
          break;
        }
        const resolved = yield* toClientLocationPath(canonicalCwd, sym.uri);
        if (!resolved) continue;
        combined.push({
          name: sym.name,
          ...(sym.containerName !== undefined ? { containerName: sym.containerName } : {}),
          kind: sym.kind,
          path: resolved.path,
          isExternal: resolved.isExternal,
          range: sym.range,
        });
      }
      if (combined.length >= cap) break;
    }

    return { symbols: combined, truncated };
  });

  const listActive: WorkspaceLspService["Service"]["listActive"] = Effect.fn(
    "WorkspaceLspService.listActive",
  )(function* () {
    const settings = yield* readSettings;
    const configuredPresets = collectConfiguredPresets(settings);

    const presets: Array<LspPresetStatus> = [];
    for (const entry of configuredPresets) {
      const resolved = yield* resolvePresetCommand(entry, lookupExecutable);
      presets.push({
        serverId: entry.serverId,
        label: entry.label,
        extensions: [...entry.extensions],
        enabled: entry.enabled,
        detectedCommand: resolved ? resolved.command : null,
        configuredCommand: entry.override?.command ?? null,
      });
    }

    const servers: Array<LspActiveServerInfo> = [];
    for (const slot of activeSlots.values()) {
      servers.push({
        cwd: slot.cwd,
        serverId: slot.serverId,
        state: slot.client.isClosed() ? "error" : slot.client.isIndexing() ? "starting" : "ready",
        command: slot.command,
        openDocuments: slot.openDocuments.size,
        lastActiveAt: slot.lastActiveAt,
      });
    }
    for (const starting of startingSlots.values()) {
      servers.push({
        cwd: starting.cwd,
        serverId: starting.serverId,
        state: "starting",
        openDocuments: 0,
        lastActiveAt: starting.startedAt,
      });
    }

    return {
      enabled: settings.lspEnabled,
      servers,
      presets,
    };
  });

  const restart: WorkspaceLspService["Service"]["restart"] = Effect.fn(
    "WorkspaceLspService.restart",
  )(function* (input) {
    executableCache.clear();
    const targetCwd = input.cwd
      ? yield* fileSystem
          .realPath(path.resolve(input.cwd))
          .pipe(Effect.orElseSucceed(() => path.resolve(input.cwd!)))
      : undefined;

    const toStop: Array<ActiveServerSlot> = [];
    for (const slot of activeSlots.values()) {
      const matchesCwd = targetCwd === undefined || slot.cwd === targetCwd;
      const matchesServer = input.serverId === undefined || slot.serverId === input.serverId;
      if (matchesCwd && matchesServer) {
        toStop.push(slot);
      }
    }

    for (const [key] of crashHistory) {
      const [slotCwd, slotServerId] = key.split("\0");
      const matchesCwd = targetCwd === undefined || slotCwd === targetCwd;
      const matchesServer = input.serverId === undefined || slotServerId === input.serverId;
      if (matchesCwd && matchesServer) {
        crashHistory.delete(key);
      }
    }

    for (const slot of toStop) {
      yield* closeSlot(slot);
    }

    return { stoppedCount: toStop.length };
  });

  const evictWorkspace: WorkspaceLspService["Service"]["evictWorkspace"] = Effect.fn(
    "WorkspaceLspService.evictWorkspace",
  )(function* (cwd) {
    const resolved = path.resolve(cwd);
    const canonical = yield* fileSystem
      .realPath(resolved)
      .pipe(Effect.orElseSucceed(() => resolved));
    const toStop: Array<ActiveServerSlot> = [];
    for (const slot of activeSlots.values()) {
      if (
        KnownWorkspaces.isWithinRoot(path, slot.cwd, canonical) ||
        KnownWorkspaces.isWithinRoot(path, slot.cwd, resolved)
      ) {
        toStop.push(slot);
      }
    }
    for (const slot of toStop) {
      yield* closeSlot(slot);
    }
  });

  return WorkspaceLspService.of({
    status,
    hover,
    navigate,
    documentSymbols,
    workspaceSymbols,
    listActive,
    restart,
    evictWorkspace,
  });
});

export const layer = Layer.effect(WorkspaceLspService, make);
