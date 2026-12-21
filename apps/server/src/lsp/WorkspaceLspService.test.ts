import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { encodeLspMessage, LspMessageFramer } from "./LspProtocol.ts";
import * as WorkspaceLspService from "./WorkspaceLspService.ts";

// Minimal fake stdio LSP server run as a Node subprocess for protocol + lifecycle verification.
const FAKE_LSP_SERVER_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const startLogPath = process.argv[2];
const externalFilePath = process.argv[3];
const secretFilePath = process.argv[4];
if (startLogPath) {
  fs.appendFileSync(startLogPath, "start\\n");
}

const docs = new Map();
let buf = Buffer.alloc(0);

function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  const header = Buffer.from("Content-Length: " + body.byteLength + "\\r\\n\\r\\n", "utf8");
  process.stdout.write(Buffer.concat([header, body]));
}

function handle(msg) {
  if (msg.method === "initialize") {
    // Also exercise server-to-client request handling during startup.
    send({ jsonrpc: "2.0", id: "srv-1", method: "workspace/configuration", params: { items: [{}] } });
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        capabilities: {
          hoverProvider: true,
          definitionProvider: true,
          typeDefinitionProvider: true,
          implementationProvider: true,
          referencesProvider: true,
          documentSymbolProvider: true,
          workspaceSymbolProvider: true,
        },
      },
    });
    return;
  }
  if (msg.method === "textDocument/didOpen") {
    const td = msg.params.textDocument;
    docs.set(td.uri, { version: td.version, text: td.text });
    return;
  }
  if (msg.method === "textDocument/didChange") {
    const td = msg.params.textDocument;
    const text = msg.params.contentChanges[0].text;
    docs.set(td.uri, { version: td.version, text });
    return;
  }
  if (msg.method === "textDocument/hover") {
    const uri = msg.params.textDocument.uri;
    const doc = docs.get(uri);
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        contents: {
          kind: "markdown",
          value: "v" + (doc ? doc.version : 0) + ":" + (doc ? doc.text.split("\\n")[0] : ""),
        },
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } },
      },
    });
    return;
  }
  if (msg.method === "textDocument/definition") {
    const uri = msg.params.textDocument.uri;
    const locations = [
      {
        targetUri: uri,
        targetRange: { start: { line: 1, character: 0 }, end: { line: 1, character: 10 } },
        targetSelectionRange: { start: { line: 1, character: 2 }, end: { line: 1, character: 8 } },
      },
    ];
    if (externalFilePath) {
      locations.push({
        targetUri: pathToFileURL(externalFilePath).href,
        targetRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
        targetSelectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
      });
    }
    if (secretFilePath) {
      locations.push({
        targetUri: pathToFileURL(secretFilePath).href,
        targetRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
        targetSelectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
      });
    }
    send({ jsonrpc: "2.0", id: msg.id, result: locations });
    return;
  }
  if (msg.method === "textDocument/documentSymbol") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: [
        {
          name: "Greeter",
          kind: 5,
          range: { start: { line: 0, character: 0 }, end: { line: 4, character: 1 } },
          selectionRange: { start: { line: 0, character: 6 }, end: { line: 0, character: 13 } },
          children: [
            {
              name: "hello",
              detail: "(): string",
              kind: 6,
              range: { start: { line: 1, character: 2 }, end: { line: 2, character: 3 } },
              selectionRange: { start: { line: 1, character: 2 }, end: { line: 1, character: 7 } },
            },
          ],
        },
      ],
    });
    return;
  }
  if (msg.method === "workspace/symbol") {
    const firstUri = [...docs.keys()][0];
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: firstUri
        ? [
            {
              name: "Greeter",
              containerName: "mod",
              kind: 5,
              location: {
                uri: firstUri,
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 7 } },
              },
            },
          ]
        : [],
    });
    return;
  }
  if (msg.method === "shutdown") {
    send({ jsonrpc: "2.0", id: msg.id, result: null });
    return;
  }
  if (msg.method === "exit") {
    process.exit(0);
  }
}

process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const sep = buf.indexOf("\\r\\n\\r\\n");
    if (sep < 0) break;
    const header = buf.subarray(0, sep).toString("utf8");
    const match = /content-length:\\s*(\\d+)/i.exec(header);
    if (!match) {
      buf = buf.subarray(sep + 4);
      continue;
    }
    const len = Number.parseInt(match[1], 10);
    if (buf.byteLength < sep + 4 + len) break;
    const body = buf.subarray(sep + 4, sep + 4 + len).toString("utf8");
    buf = buf.subarray(sep + 4 + len);
    handle(JSON.parse(body));
  }
});
`;

it("LspMessageFramer handles multi-byte UTF-8 frames split across chunks", () => {
  const first = encodeLspMessage({ jsonrpc: "2.0", id: 1, result: "你好世界🚀" });
  const second = encodeLspMessage({ jsonrpc: "2.0", id: 2, result: { ok: true } });
  const combined = new Uint8Array(first.byteLength + second.byteLength);
  combined.set(first, 0);
  combined.set(second, first.byteLength);

  const framer = new LspMessageFramer();
  const decoded: Array<unknown> = [];
  for (let i = 0; i < combined.byteLength; i += 7) {
    decoded.push(...framer.push(combined.subarray(i, Math.min(i + 7, combined.byteLength))));
  }
  expect(decoded).toEqual([
    { jsonrpc: "2.0", id: 1, result: "你好世界🚀" },
    { jsonrpc: "2.0", id: 2, result: { ok: true } },
  ]);
});

it.live(
  "WorkspaceLspService coalesces startup, syncs disk snapshots, filters internal paths, and shuts down cleanly",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-lsp-test-" });
        const workspaceDir = path.join(tmpRoot, "workspace");
        const stateDir = path.join(tmpRoot, "state");
        const secretsDir = path.join(stateDir, "secrets");
        const externalDir = path.join(tmpRoot, "external");

        yield* fs.makeDirectory(workspaceDir, { recursive: true });
        yield* fs.makeDirectory(secretsDir, { recursive: true });
        yield* fs.makeDirectory(externalDir, { recursive: true });

        const scriptPath = path.join(tmpRoot, "fake-lsp.cjs");
        const startLogPath = path.join(tmpRoot, "starts.log");
        const externalFile = path.join(externalDir, "lib.d.ts");
        const sourceFile = path.join(workspaceDir, "index.ts");

        yield* fs.writeFileString(scriptPath, FAKE_LSP_SERVER_SCRIPT);
        yield* fs.writeFileString(externalFile, "export declare const externalType: string;\n");
        yield* fs.writeFileString(
          sourceFile,
          "export class Greeter {\n  hello() { return 'hi'; }\n}\n",
        );

        const realWorkspace = yield* fs.realPath(workspaceDir);
        const configLayer = ServerConfig.layerTest(stateDir, { prefix: "t3-lsp-cfg-" });
        const config = yield* ServerConfig.ServerConfig.pipe(Effect.provide(configLayer));
        yield* fs.makeDirectory(config.secretsDir, { recursive: true });
        const secretFile = path.join(config.secretsDir, "token.txt");
        yield* fs.writeFileString(secretFile, "super-secret-token\n");

        const layer = WorkspaceLspService.layer.pipe(
          Layer.provide(WorkspacePaths.layer),
          Layer.provide(
            Layer.succeed(KnownWorkspaces.KnownWorkspaces, {
              contains: (candidate) =>
                Effect.succeed(KnownWorkspaces.isWithinRoot(path, candidate, realWorkspace)),
              assertContains: (cwd) =>
                KnownWorkspaces.isWithinRoot(path, path.resolve(cwd), realWorkspace)
                  ? Effect.void
                  : Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd })),
            }),
          ),
          Layer.provide(
            ServerSettings.layerTest({
              lspEnabled: true,
              lspServers: {
                typescript: {
                  enabled: true,
                  command: process.execPath,
                  args: [scriptPath, startLogPath, externalFile, secretFile],
                },
              },
            }),
          ),
          Layer.provide(Layer.succeed(ServerConfig.ServerConfig, config)),
          Layer.provide(NodeServices.layer),
        );

        yield* Effect.gen(function* () {
          const lsp = yield* WorkspaceLspService.WorkspaceLspService;

          // Unknown workspace is rejected before spawning anything.
          const unknownExit = yield* Effect.exit(
            lsp.status({ cwd: externalDir, relativePath: "lib.d.ts" }),
          );
          expect(unknownExit._tag).toBe("Failure");

          // Idle status reports available without starting the process.
          const initialStatus = yield* lsp.status({ cwd: realWorkspace, relativePath: "index.ts" });
          expect(initialStatus.state).toBe("idle");
          expect(initialStatus.serverId).toBe("typescript");
          expect(yield* fs.exists(startLogPath)).toBe(false);

          // Concurrent requests coalesce into a single process spawn.
          const [hover1, symbols] = yield* Effect.all(
            [
              lsp.hover({
                cwd: realWorkspace,
                relativePath: "index.ts",
                position: { line: 0, character: 13 },
              }),
              lsp.documentSymbols({
                cwd: realWorkspace,
                relativePath: "index.ts",
              }),
            ],
            { concurrency: "unbounded" },
          );
          expect(hover1.markdown).toBe("v1:export class Greeter {");
          expect(symbols.symbols.map((s) => `${s.depth}:${s.name}:${s.kind}`)).toEqual([
            "0:Greeter:class",
            "1:hello:method",
          ]);
          const starts = (yield* fs.readFileString(startLogPath)).trim().split("\n");
          expect(starts).toHaveLength(1);

          // Navigate returns internal workspace file as relative, external file as isExternal=true,
          // and strips server secret paths completely.
          const nav = yield* lsp.navigate({
            cwd: realWorkspace,
            relativePath: "index.ts",
            position: { line: 1, character: 2 },
            kind: "definition",
          });
          expect(nav.locations).toHaveLength(2);
          expect(nav.locations[0]?.path).toBe("index.ts");
          expect(nav.locations[0]?.isExternal).toBe(false);
          expect(nav.locations[0]?.previewLine).toBe("hello() { return 'hi'; }");
          expect(nav.locations[1]?.isExternal).toBe(true);
          expect(nav.locations[1]?.previewLine).toBe("export declare const externalType: string;");

          // Updating the file on disk increments the snapshot version via didChange.
          yield* fs.writeFileString(
            sourceFile,
            "export class UpdatedGreeter {\n  hello() { return 'hi'; }\n}\n",
          );
          const hover2 = yield* lsp.hover({
            cwd: realWorkspace,
            relativePath: "index.ts",
            position: { line: 0, character: 13 },
          });
          expect(hover2.markdown).toBe("v2:export class UpdatedGreeter {");

          // Workspace symbols work on active server.
          const wsSymbols = yield* lsp.workspaceSymbols({
            cwd: realWorkspace,
            query: "Greet",
          });
          expect(wsSymbols.symbols[0]?.name).toBe("Greeter");
          expect(wsSymbols.symbols[0]?.path).toBe("index.ts");

          // Restart stops active instances.
          const activeBefore = yield* lsp.listActive();
          expect(activeBefore.servers).toHaveLength(1);
          const restarted = yield* lsp.restart({ cwd: realWorkspace });
          expect(restarted.stoppedCount).toBe(1);
          const activeAfter = yield* lsp.listActive();
          expect(activeAfter.servers).toHaveLength(0);
        }).pipe(Effect.provide(layer));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);
