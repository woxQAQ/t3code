import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type LspPresetStatus,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { RotateCwIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupInput } from "~/components/ui/input-group";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { toastManager } from "~/components/ui/toast";
import { lspEnvironment } from "~/state/lsp";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

function parseCommandInput(raw: string): { command: string; args: string[] } | null {
  const parts = raw
    .trim()
    .split(/\s+/)
    .filter((segment) => segment.length > 0);
  const [command, ...args] = parts;
  if (!command) return null;
  return { command, args };
}

function LspPresetRow({
  preset,
  canToggle,
  canEditCommand,
  onToggle,
  onSaveCommand,
}: {
  readonly preset: LspPresetStatus;
  readonly canToggle: boolean;
  readonly canEditCommand: boolean;
  readonly onToggle: (enabled: boolean) => void;
  readonly onSaveCommand: (commandLine: string) => void;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(preset.configuredCommand ?? "");

  return (
    <SettingsRow
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          <span>{preset.label}</span>
          {preset.detectedCommand ? (
            <Badge variant="outline" size="sm">
              <T>Detected</T>
            </Badge>
          ) : (
            <Badge variant="outline" size="sm">
              <T>Not found</T>
            </Badge>
          )}
        </span>
      }
      description={
        <div className="space-y-1.5">
          <div className="font-mono text-2xs text-muted-foreground">
            {preset.detectedCommand ?? preset.extensions.join(", ")}
          </div>
          {editing ? (
            <div className="flex items-center gap-2 pt-1">
              <InputGroup variant="ghost" className="h-7 max-w-sm flex-1">
                <InputGroupInput
                  type="text"
                  size="sm"
                  value={draft}
                  placeholder={gt`Command and args (empty to reset)`}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      onSaveCommand(draft);
                      setEditing(false);
                    } else if (event.key === "Escape") {
                      setEditing(false);
                    }
                  }}
                />
              </InputGroup>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => {
                  onSaveCommand(draft);
                  setEditing(false);
                }}
              >
                <T>Save</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setDraft(preset.configuredCommand ?? "");
                  setEditing(false);
                }}
              >
                <T>Cancel</T>
              </Button>
            </div>
          ) : null}
        </div>
      }
      control={
        <div className="flex items-center gap-2">
          {canEditCommand && !editing ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                setDraft(preset.configuredCommand ?? "");
                setEditing(true);
              }}
            >
              <T>Command</T>
            </Button>
          ) : null}
          <Switch
            checked={preset.enabled}
            disabled={!canToggle}
            aria-label={gt`Enable ${{ name: preset.label }}`}
            onCheckedChange={onToggle}
          />
        </div>
      }
    />
  );
}

export function LanguageServersSettingsSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { scope } = useSettingsScope();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const restartLsp = useAtomCommand(lspEnvironment.restart, { reportFailure: false });
  const canRestart = useAtomValue(lspEnvironment.restart.permissionAtom(environmentId));
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  const canToggle = canWriteSettings && settings !== null && !projectScoped;
  const canEditCommand = canToggle && canOperate;

  const activeQuery = useEnvironmentQuery(
    lspEnvironment.listActive({ environmentId, input: {} }),
    messages,
  );

  const patchSettings = async (patch: ServerSettingsPatch) => {
    const result = await updateSettings({ environmentId, input: { patch } });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Couldn't update language server settings`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
            gt`An error occurred.`,
        });
      }
      return;
    }
    activeQuery.refresh();
  };

  const handleRestartAll = async (cwd?: string, serverId?: string) => {
    const result = await restartLsp({
      environmentId,
      input: {
        ...(cwd === undefined ? {} : { cwd }),
        ...(serverId === undefined ? {} : { serverId }),
      },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Couldn't stop language servers`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
            gt`An error occurred.`,
        });
      }
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Stopped ${{ count: result.value.stoppedCount }} language server(s)`,
    });
    activeQuery.refresh();
  };

  const lspEnabled = settings?.lspEnabled ?? true;

  return (
    <SettingsSection
      id="language-servers"
      title={gt`Language servers`}
      description={
        <T>
          Read-only hover, go-to-definition, references, and document outline powered by language
          servers installed on this host. Started lazily on demand and stopped when idle.
        </T>
      }
    >
      <SettingsRow
        title={<T>Enable read-only language servers</T>}
        description={
          <T>
            Resolves language servers from host PATH by default. Workspace binaries are not executed
            unless configured below.
          </T>
        }
        control={
          <div className="flex items-center gap-2">
            {canRestart ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void handleRestartAll()}
              >
                <RotateCwIcon className="size-3.5" />
                <T>Restart all</T>
              </Button>
            ) : null}
            <Switch
              checked={lspEnabled}
              disabled={!canToggle}
              aria-label={gt`Enable read-only language servers`}
              onCheckedChange={(checked) => {
                void patchSettings({ lspEnabled: checked });
              }}
            />
          </div>
        }
      />
      {activeQuery.data === null ? (
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-2">
              <Spinner size="sm" tone="muted" />
              <T>Checking language servers…</T>
            </span>
          }
        />
      ) : (
        <>
          {activeQuery.data.presets.map((preset) => (
            <LspPresetRow
              key={preset.serverId}
              preset={preset}
              canToggle={canToggle && lspEnabled}
              canEditCommand={canEditCommand && lspEnabled}
              onToggle={(enabled) => {
                const existing = settings?.lspServers?.[preset.serverId];
                void patchSettings({
                  lspServers: {
                    [preset.serverId]: {
                      ...existing,
                      enabled,
                    },
                  },
                });
              }}
              onSaveCommand={(commandLine) => {
                const existing = settings?.lspServers?.[preset.serverId];
                const parsed = parseCommandInput(commandLine);
                if (!parsed) {
                  void patchSettings({
                    lspServers: {
                      [preset.serverId]:
                        existing?.enabled === undefined ? null : { enabled: existing.enabled },
                    },
                  });
                  return;
                }
                void patchSettings({
                  lspServers: {
                    [preset.serverId]: {
                      ...existing,
                      command: parsed.command,
                      args: parsed.args,
                    },
                  },
                });
              }}
            />
          ))}
          {activeQuery.data.servers.length > 0 ? (
            activeQuery.data.servers.map((server) => (
              <SettingsRow
                key={`${server.cwd}:${server.serverId}`}
                title={
                  <span className="inline-flex items-center gap-2">
                    <span className="font-mono text-xs">{server.serverId}</span>
                    <Badge variant="outline" size="sm">
                      {server.state}
                    </Badge>
                  </span>
                }
                description={
                  <span className="font-mono text-2xs text-muted-foreground">
                    <T>
                      <Var>{server.cwd}</Var> (<Var>{server.openDocuments}</Var> open docs)
                    </T>
                  </span>
                }
                control={
                  canRestart ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => void handleRestartAll(server.cwd, server.serverId)}
                    >
                      <T>Stop</T>
                    </Button>
                  ) : undefined
                }
              />
            ))
          ) : (
            <SettingsRow
              title={<T>Active language servers</T>}
              description={<T>No language servers are currently running.</T>}
            />
          )}
        </>
      )}
    </SettingsSection>
  );
}
