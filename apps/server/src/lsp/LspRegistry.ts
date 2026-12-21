import type { LspServerId, LspServerOverride, ServerSettings } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { extensionOfPath } from "./LspProtocol.ts";

export interface LspCommandCandidate {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

export interface LspServerPreset {
  readonly serverId: LspServerId;
  readonly label: string;
  readonly extensions: ReadonlyArray<string>;
  readonly candidates: ReadonlyArray<LspCommandCandidate>;
}

export interface ResolvedLspServer {
  readonly serverId: LspServerId;
  readonly label: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly extensions: ReadonlyArray<string>;
}

const BUILTIN_LSP_PRESETS: ReadonlyArray<LspServerPreset> = [
  {
    serverId: "typescript",
    label: "TypeScript / JavaScript",
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
    candidates: [
      { command: "vtsls", args: ["--stdio"] },
      { command: "typescript-language-server", args: ["--stdio"] },
    ],
  },
  {
    serverId: "python",
    label: "Python",
    extensions: [".py", ".pyi"],
    candidates: [
      { command: "basedpyright-langserver", args: ["--stdio"] },
      { command: "pyright-langserver", args: ["--stdio"] },
      { command: "pylsp", args: [] },
    ],
  },
  {
    serverId: "go",
    label: "Go",
    extensions: [".go"],
    candidates: [{ command: "gopls", args: [] }],
  },
  {
    serverId: "rust",
    label: "Rust",
    extensions: [".rs"],
    candidates: [{ command: "rust-analyzer", args: [] }],
  },
  {
    serverId: "cpp",
    label: "C / C++",
    extensions: [".c", ".h", ".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx"],
    candidates: [{ command: "clangd", args: [] }],
  },
];

function normalizeExtension(ext: string): string {
  const trimmed = ext.trim().toLowerCase();
  return trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
}

/** Searches only host PATH directories (never workspace-local node_modules/.bin by default). */
export const resolveExecutableOnPath = Effect.fn("LspRegistry.resolveExecutableOnPath")(function* (
  command: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;

  const isExecutableFile = Effect.fnUntraced(function* (candidatePath: string) {
    const stat = yield* fileSystem.stat(candidatePath).pipe(Effect.orElseSucceed(() => null));
    if (!stat || stat.type !== "File") return false;
    if (platform === "win32") return true;
    return (stat.mode & 0o111) !== 0;
  });

  if (path.isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    const resolved = path.resolve(command);
    return (yield* isExecutableFile(resolved)) ? resolved : null;
  }

  const rawPath = env["PATH"] ?? env["Path"] ?? "";
  const dirs = rawPath
    .split(platform === "win32" ? ";" : ":")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const suffixes =
    platform === "win32"
      ? (env["PATHEXT"] ?? ".EXE;.CMD;.BAT;.COM")
          .split(";")
          .map((suffix) => suffix.trim())
          .filter((suffix) => suffix.length > 0)
      : [""];

  const hasWindowsExtension = platform === "win32" && /\.[a-z0-9]+$/i.test(command);

  for (const dir of dirs) {
    const names = hasWindowsExtension ? [command] : suffixes.map((suffix) => `${command}${suffix}`);
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (yield* isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  return null;
});

export interface PresetEntry {
  readonly serverId: LspServerId;
  readonly label: string;
  readonly extensions: ReadonlyArray<string>;
  readonly enabled: boolean;
  readonly override: LspServerOverride | undefined;
  readonly candidates: ReadonlyArray<LspCommandCandidate>;
}

export function collectConfiguredPresets(
  settings: Pick<ServerSettings, "lspServers">,
): ReadonlyArray<PresetEntry> {
  const overrides = settings.lspServers ?? {};
  const entries: Array<PresetEntry> = [];
  const seen = new Set<string>();

  for (const preset of BUILTIN_LSP_PRESETS) {
    seen.add(preset.serverId);
    const override = overrides[preset.serverId];
    const extensions =
      override?.extensions && override.extensions.length > 0
        ? override.extensions.map(normalizeExtension)
        : preset.extensions;
    const candidates: ReadonlyArray<LspCommandCandidate> =
      override?.command !== undefined
        ? [{ command: override.command, args: override.args ?? [] }]
        : preset.candidates;
    entries.push({
      serverId: preset.serverId,
      label: preset.label,
      extensions,
      enabled: override?.enabled ?? true,
      override,
      candidates,
    });
  }

  for (const [serverId, override] of Object.entries(overrides)) {
    if (seen.has(serverId)) continue;
    if (!override.command || !override.extensions || override.extensions.length === 0) continue;
    entries.push({
      serverId,
      label: serverId,
      extensions: override.extensions.map(normalizeExtension),
      enabled: override.enabled ?? true,
      override,
      candidates: [{ command: override.command, args: override.args ?? [] }],
    });
  }

  return entries;
}

export function matchPresetForPath(
  filePath: string,
  settings: Pick<ServerSettings, "lspServers">,
): PresetEntry | null {
  const ext = extensionOfPath(filePath);
  if (ext.length === 0) return null;
  for (const entry of collectConfiguredPresets(settings)) {
    if (entry.extensions.includes(ext)) {
      return entry;
    }
  }
  return null;
}

export const resolvePresetCommand = Effect.fn("LspRegistry.resolvePresetCommand")(function* (
  entry: PresetEntry,
  lookupExecutable: (command: string) => Effect.Effect<string | null>,
): Effect.fn.Return<ResolvedLspServer | null> {
  for (const candidate of entry.candidates) {
    const resolved = yield* lookupExecutable(candidate.command);
    if (resolved !== null) {
      return {
        serverId: entry.serverId,
        label: entry.label,
        command: resolved,
        args: candidate.args,
        extensions: entry.extensions,
      };
    }
  }
  return null;
});
