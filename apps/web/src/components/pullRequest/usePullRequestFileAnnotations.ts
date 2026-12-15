import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  PullRequestDiffAnnotationSide,
  PullRequestFileAnnotationSet,
  PullRequestRef,
} from "@t3tools/contracts";
import { normalizeIntentionLocale } from "@t3tools/shared/pullRequestIntentions";
import { useAtomValue } from "@effect/atom-react";
import { msg, useLocale, useMessages } from "gt-react";
import { useState } from "react";

import { m } from "~/i18n/messages";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { toastManager } from "../ui/toast";
import { readableFailure } from "./pullRequestDetail.logic";
import { pullRequestReviewKey } from "./pullRequestReviewStore";

function annotationDismissKey(
  path: string,
  side: PullRequestDiffAnnotationSide,
  line: number,
): string {
  return `${path}::${side}:${line}`;
}

export interface PullRequestFileAnnotationsView {
  readonly byPath: ReadonlyMap<string, PullRequestFileAnnotationSet>;
  readonly totalAnnotatedFiles: number;
  readonly totalAnnotations: number;
  readonly canAnnotate: boolean;
  readonly isAnnotating: (path: string) => boolean;
  readonly isFileHidden: (path: string) => boolean;
  readonly isDismissed: (
    path: string,
    side: PullRequestDiffAnnotationSide,
    line: number,
  ) => boolean;
  readonly visibleCountForFile: (path: string) => number;
  readonly toggleFileVisible: (path: string) => void;
  readonly dismiss: (path: string, side: PullRequestDiffAnnotationSide, line: number) => void;
  readonly annotate: (path: string, options?: { readonly force?: boolean }) => Promise<void>;
}

export function usePullRequestFileAnnotations(options: {
  readonly environmentId: EnvironmentId;
  readonly reference: PullRequestRef;
  readonly enabled: boolean;
}): PullRequestFileAnnotationsView {
  const { environmentId, reference, enabled } = options;
  const resolve = useMessages();
  const locale = normalizeIntentionLocale(useLocale()) ?? undefined;
  const scopeKey = `${environmentId}:${pullRequestReviewKey(reference)}`;

  const query = useEnvironmentQuery(
    enabled ? pullRequestEnvironment.fileAnnotations({ environmentId, input: reference }) : null,
    resolve,
  );
  const canAnnotate = useAtomValue(
    pullRequestEnvironment.annotateFile.permissionAtom(environmentId),
  );
  const annotateCommand = useAtomCommand(pullRequestEnvironment.annotateFile, {
    reportFailure: false,
  });

  const [inFlightState, setInFlightState] = useState<{
    readonly scope: string;
    readonly paths: ReadonlySet<string>;
  }>({ scope: scopeKey, paths: new Set() });
  const [hiddenFilesState, setHiddenFilesState] = useState<{
    readonly scope: string;
    readonly paths: ReadonlySet<string>;
  }>({ scope: scopeKey, paths: new Set() });
  const [dismissedState, setDismissedState] = useState<{
    readonly scope: string;
    readonly keys: ReadonlySet<string>;
  }>({ scope: scopeKey, keys: new Set() });

  const inFlightPaths = inFlightState.scope === scopeKey ? inFlightState.paths : new Set<string>();
  const hiddenFiles =
    hiddenFilesState.scope === scopeKey ? hiddenFilesState.paths : new Set<string>();
  const dismissedKeys = dismissedState.scope === scopeKey ? dismissedState.keys : new Set<string>();

  const files = enabled ? (query.data?.files ?? []) : [];
  const byPath = new Map(files.map((entry) => [entry.path, entry] as const));
  let totalAnnotatedFiles = 0;
  let totalAnnotations = 0;
  for (const entry of files) {
    if (entry.annotations.length > 0) {
      totalAnnotatedFiles += 1;
      totalAnnotations += entry.annotations.length;
    }
  }

  const isAnnotating = (path: string) => inFlightPaths.has(path);
  const isFileHidden = (path: string) => hiddenFiles.has(path);
  const isDismissed = (path: string, side: PullRequestDiffAnnotationSide, line: number) =>
    dismissedKeys.has(annotationDismissKey(path, side, line));

  const visibleCountForFile = (path: string) => {
    const entry = byPath.get(path);
    if (entry === undefined || hiddenFiles.has(path)) return 0;
    let count = 0;
    for (const annotation of entry.annotations) {
      if (!dismissedKeys.has(annotationDismissKey(path, annotation.side, annotation.line))) {
        count += 1;
      }
    }
    return count;
  };

  const clearHiddenAndDismissedForPath = (path: string) => {
    setHiddenFilesState((previous) => {
      const base = previous.scope === scopeKey ? previous.paths : new Set<string>();
      if (!base.has(path))
        return previous.scope === scopeKey ? previous : { scope: scopeKey, paths: new Set() };
      const next = new Set(base);
      next.delete(path);
      return { scope: scopeKey, paths: next };
    });
    setDismissedState((previous) => {
      const base = previous.scope === scopeKey ? previous.keys : new Set<string>();
      const prefix = `${path}::`;
      let changed = false;
      const next = new Set<string>();
      for (const key of base) {
        if (key.startsWith(prefix)) changed = true;
        else next.add(key);
      }
      if (!changed)
        return previous.scope === scopeKey ? previous : { scope: scopeKey, keys: new Set() };
      return { scope: scopeKey, keys: next };
    });
  };

  const toggleFileVisible = (path: string) => {
    const entry = byPath.get(path);
    if (entry === undefined || entry.annotations.length === 0) return;
    const currentlyVisible = visibleCountForFile(path);
    if (currentlyVisible < entry.annotations.length) {
      clearHiddenAndDismissedForPath(path);
      return;
    }
    setHiddenFilesState((previous) => {
      const base = previous.scope === scopeKey ? previous.paths : new Set<string>();
      const next = new Set(base);
      next.add(path);
      return { scope: scopeKey, paths: next };
    });
  };

  const dismiss = (path: string, side: PullRequestDiffAnnotationSide, line: number) => {
    setDismissedState((previous) => {
      const base = previous.scope === scopeKey ? previous.keys : new Set<string>();
      const next = new Set(base);
      next.add(annotationDismissKey(path, side, line));
      return { scope: scopeKey, keys: next };
    });
  };

  const annotate = async (path: string, annotateOptions?: { readonly force?: boolean }) => {
    if (!enabled || !canAnnotate || inFlightPaths.has(path)) return;
    setInFlightState((previous) => {
      const base = previous.scope === scopeKey ? previous.paths : new Set<string>();
      const next = new Set(base);
      next.add(path);
      return { scope: scopeKey, paths: next };
    });
    const result = await annotateCommand({
      environmentId,
      input: {
        ...reference,
        path,
        ...(annotateOptions?.force === true ? { force: true } : {}),
        ...(locale === undefined ? {} : { locale }),
      },
    });
    setInFlightState((previous) => {
      const base = previous.scope === scopeKey ? previous.paths : new Set<string>();
      if (!base.has(path)) return previous;
      const next = new Set(base);
      next.delete(path);
      return { scope: scopeKey, paths: next };
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: m(msg("Could not annotate this file")),
        description: readableFailure(
          squashAtomCommandFailure(result),
          m(msg("Check your text generation model in Settings → Providers.")),
        ),
      });
      return;
    }
    clearHiddenAndDismissedForPath(path);
  };

  return {
    byPath,
    totalAnnotatedFiles,
    totalAnnotations,
    canAnnotate,
    isAnnotating,
    isFileHidden,
    isDismissed,
    visibleCountForFile,
    toggleFileVisible,
    dismiss,
    annotate,
  };
}
