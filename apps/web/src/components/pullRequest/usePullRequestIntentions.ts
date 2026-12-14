import type { FileDiffMetadata } from "@pierre/diffs";
import {
  buildHeuristicIntentionGroups,
  reconcileIntentionGroups,
  type ReconciledIntentionPlan,
} from "@t3tools/client-runtime/pull-request-intentions";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  PullRequestIntentionGroup,
  PullRequestIntentionRun,
  PullRequestOmittedFileStat,
  PullRequestRef,
} from "@t3tools/contracts";
import {
  intentionPlanMatchesLocale,
  normalizeIntentionLocale,
} from "@t3tools/shared/pullRequestIntentions";
import { useAtomValue } from "@effect/atom-react";
import { msg, useLocale, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { m } from "~/i18n/messages";
import {
  buildFileDiffRenderKey,
  getDiffLineStat,
  resolveFileDiffPath,
  resolveFileDiffPreviousPath,
} from "~/lib/diffRendering";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { toastManager } from "../ui/toast";
import { readableFailure } from "./pullRequestDetail.logic";
import { pullRequestReviewKey } from "./pullRequestReviewStore";

const POLL_INTERVAL_MS = 1_500;
const NO_GROUPS: ReadonlyArray<PullRequestIntentionGroup> = [];

export interface PullRequestIntentionsView {
  readonly reconciled: ReconciledIntentionPlan;
  readonly run: PullRequestIntentionRun | null;
  readonly running: boolean;
  readonly failure: string | null;
  readonly canGenerate: boolean;
  readonly generate: (options?: { readonly force?: boolean }) => Promise<void>;
}

export function usePullRequestIntentions(options: {
  readonly environmentId: EnvironmentId;
  readonly reference: PullRequestRef;
  readonly enabled: boolean;
  readonly shownHeadSha: string | null;
  readonly hasUnseenCommits: boolean;
  readonly loadedFiles: ReadonlyArray<FileDiffMetadata>;
  readonly totalLoadedFileCount?: number | undefined;
  readonly sourceFileStats: ReadonlyMap<string, ReturnType<typeof getDiffLineStat>>;
  readonly omittedFileStats: ReadonlyMap<string, PullRequestOmittedFileStat>;
  readonly isPartialList: boolean;
  readonly isPathHidden?: ((path: string) => boolean) | undefined;
  readonly isFileViewed: (path: string) => boolean;
  readonly isFileViewedStale: (path: string) => boolean;
}): PullRequestIntentionsView {
  const {
    environmentId,
    reference,
    enabled,
    shownHeadSha,
    hasUnseenCommits,
    loadedFiles,
    totalLoadedFileCount,
    sourceFileStats,
    omittedFileStats,
    isPartialList,
    isPathHidden,
    isFileViewed,
    isFileViewedStale,
  } = options;
  const resolve = useMessages();
  const locale = normalizeIntentionLocale(useLocale()) ?? undefined;
  const query = useEnvironmentQuery(
    enabled ? pullRequestEnvironment.intentions({ environmentId, input: reference }) : null,
    resolve,
  );
  const canGenerate = useAtomValue(
    pullRequestEnvironment.generateIntentions.permissionAtom(environmentId),
  );
  const generateCommand = useAtomCommand(pullRequestEnvironment.generateIntentions, {
    reportFailure: false,
  });
  const [startingRun, setStartingRun] = useState<{
    readonly scope: string;
    readonly startedAt: string;
  } | null>(null);

  const data = enabled ? query.data : null;
  const plan = data?.plan ?? null;
  const run = data?.run ?? null;
  // Strictly follow `shownHeadSha` while unseen commits await "Load new commits".
  const effectiveHeadSha = shownHeadSha ?? data?.currentHeadSha ?? null;
  const autoTriggeredKeyRef = useRef<string | null>(null);
  const referenceKey = pullRequestReviewKey(reference);
  const autoTriggerKey = `${environmentId}:${referenceKey}:${effectiveHeadSha ?? ""}:${locale ?? ""}`;
  const starting = startingRun !== null && startingRun.scope === autoTriggerKey;
  const activeRun: PullRequestIntentionRun | null = !enabled
    ? null
    : query.error === null && run?._tag === "Running"
      ? run
      : starting
        ? {
            _tag: "Running",
            headSha: effectiveHeadSha ?? "",
            startedAt: startingRun.startedAt,
            phase: "reading-diff",
          }
        : run;
  const running = enabled && (starting || (query.error === null && run?._tag === "Running"));
  const failure =
    enabled && !starting && run?._tag === "Failed" && run.headSha === effectiveHeadSha
      ? run.detail
      : null;

  const triggerGenerate = async (generateOptions?: {
    readonly force?: boolean;
    readonly silent?: boolean;
  }) => {
    if (!canGenerate || running) return;
    setStartingRun({ scope: autoTriggerKey, startedAt: new Date().toISOString() });
    const result = await generateCommand({
      environmentId,
      input: {
        ...reference,
        ...(generateOptions?.force === true ? { force: true } : {}),
        ...(locale === undefined ? {} : { locale }),
      },
    });
    setStartingRun(null);
    if (result._tag === "Failure" && generateOptions?.silent !== true) {
      toastManager.add({
        type: "error",
        title: m(msg("Could not group pull request by intention")),
        description: readableFailure(
          squashAtomCommandFailure(result),
          m(msg("Check your text generation model in Settings → Providers.")),
        ),
      });
    }
  };

  const needsLocaleRefresh =
    plan !== null &&
    plan.source === "fast" &&
    plan.headSha === effectiveHeadSha &&
    !intentionPlanMatchesLocale(plan, locale);

  const shouldAutoTrigger =
    enabled &&
    !hasUnseenCommits &&
    canGenerate &&
    effectiveHeadSha !== null &&
    data !== null &&
    (plan === null || needsLocaleRefresh) &&
    run === null &&
    !starting &&
    (totalLoadedFileCount ?? loadedFiles.length) > 2;

  const triggerAuto = useEffectEvent((key: string) => {
    if (autoTriggeredKeyRef.current === key) return;
    autoTriggeredKeyRef.current = key;
    void triggerGenerate({ silent: true });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts one on-demand grouping run when the user opens Intention mode and no cached plan exists
  useEffect(() => {
    if (!shouldAutoTrigger) return;
    triggerAuto(autoTriggerKey);
  }, [shouldAutoTrigger, autoTriggerKey]);

  const pollRefresh = useEffectEvent(() => {
    query.refresh();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the server while fast intention grouping is running
  useEffect(() => {
    if (!enabled || !running) return;
    const timer = setInterval(() => {
      pollRefresh();
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [enabled, running]);

  const heuristicGroups =
    enabled && plan === null
      ? buildHeuristicIntentionGroups(
          loadedFiles.map((file) => ({
            path: resolveFileDiffPath(file),
            previousPath: resolveFileDiffPreviousPath(file),
            additionLines: file.additionLines,
            deletionLines: file.deletionLines,
          })),
          resolve,
        )
      : NO_GROUPS;

  const currentDescriptors = enabled
    ? loadedFiles.map((file) => {
        const path = resolveFileDiffPath(file);
        const previousPath = resolveFileDiffPreviousPath(file);
        const stat = sourceFileStats.get(buildFileDiffRenderKey(file)) ?? getDiffLineStat([file]);
        const omitted = omittedFileStats.get(path);
        const additions =
          stat.additions === 0 && stat.deletions === 0 && omitted
            ? omitted.additions
            : stat.additions;
        const deletions =
          stat.additions === 0 && stat.deletions === 0 && omitted
            ? omitted.deletions
            : stat.deletions;
        return {
          path,
          previousPath,
          additions,
          deletions,
        };
      })
    : [];

  const reconciled = reconcileIntentionGroups({
    plan,
    heuristicGroups,
    currentFiles: currentDescriptors,
    currentHeadSha: effectiveHeadSha,
    isPartialList,
    isPathHidden,
    isPathViewed: isFileViewed,
    isPathStale: isFileViewedStale,
    omittedStatsByPath: omittedFileStats,
    resolve,
  });

  return {
    reconciled,
    run: activeRun,
    running,
    failure,
    canGenerate,
    generate: (generateOptions) => triggerGenerate(generateOptions),
  };
}
