import { createLspEnvironmentAtoms } from "@t3tools/client-runtime/state/lsp";
import type { EnvironmentId } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";
import { useFilesystemReadAccess } from "./filesystem";

export const lspEnvironment = createLspEnvironmentAtoms(connectionAtomRuntime);

export function useLspFileStatus(
  environmentId: EnvironmentId | null,
  cwd: string | null,
  relativePath: string | null,
  enabled = true,
) {
  const access = useFilesystemReadAccess(environmentId);
  const canQuery =
    enabled &&
    access.canReadFiles &&
    environmentId !== null &&
    cwd !== null &&
    cwd.length > 0 &&
    relativePath !== null &&
    relativePath.length > 0;

  return useEnvironmentQuery(
    canQuery ? lspEnvironment.status({ environmentId, input: { cwd, relativePath } }) : null,
  );
}
