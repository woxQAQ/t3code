import * as NodeOS from "node:os";

import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import {
  PullRequestOperationError,
  type GeneratePullRequestIntentionsInput,
  type GeneratePullRequestIntentionsResult,
  type PullRequestDetail,
  type PullRequestDiffResult,
  type PullRequestIntentionPlan,
  type PullRequestIntentionResult,
  type PullRequestRef,
  type PullRequestReviewGuideRun,
  type ThreadPullRequestKey,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { selectBestIntentionPlan } from "@t3tools/shared/pullRequestIntentions";

import * as PullRequestIntentions from "../persistence/PullRequestIntentions.ts";
import * as PullRequestReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { normalizeThreadPullRequestKey } from "../sourceControl/threadPullRequests.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as PullRequestService from "./PullRequestService.ts";
import {
  buildIntentionPromptPayload,
  normalizeIntentionGroups,
  parsePullRequestDiffForIntentions,
} from "./pullRequestIntentionNormalize.ts";
import { pullRequestSyncKey } from "./pullRequestSyncKey.ts";

const MAX_DIFF_PAGES = 20;
const MAX_INCREMENTAL_COMMIT_READS = 5;

interface ActiveRun {
  readonly run: PullRequestReviewGuideRun;
  fiber: Fiber.Fiber<void, never> | null;
}

export class PullRequestIntentionService extends Context.Service<
  PullRequestIntentionService,
  {
    readonly get: (
      input: PullRequestRef,
    ) => Effect.Effect<PullRequestIntentionResult, PullRequestService.PullRequestError>;
    readonly generate: (
      input: GeneratePullRequestIntentionsInput,
    ) => Effect.Effect<GeneratePullRequestIntentionsResult, PullRequestService.PullRequestError>;
  }
>()("t3/pullRequest/PullRequestIntentionService") {}

const keyString = (key: ThreadPullRequestKey) => `${key.host}/${key.repository}#${key.number}`;

const nowIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => DateTime.formatIso(DateTime.makeUnsafe(millis))),
);

function keyFromDetailUrl(detail: PullRequestDetail): ThreadPullRequestKey | null {
  try {
    const host = new URL(detail.url).host;
    if (!host) return null;
    return normalizeThreadPullRequestKey({
      host,
      repository: detail.repository,
      number: detail.number,
    });
  } catch {
    return null;
  }
}

const make = Effect.gen(function* () {
  const pullRequests = yield* PullRequestService.PullRequestService;
  const guides = yield* PullRequestReviewGuides.PullRequestReviewGuideRepository;
  const intentions = yield* PullRequestIntentions.PullRequestIntentionRepository;
  const projects = yield* ProjectService.ProjectService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const serviceScope = yield* Effect.scope;
  const runs = yield* Ref.make<ReadonlyMap<string, ActiveRun>>(new Map());
  // Serialize claims, interruptions, and plan writes so a superseded run cannot overwrite a newer one.
  const ownership = yield* Semaphore.make(1);

  const resolveKeyAndWorkspace = Effect.fn("PullRequestIntentionService.resolveKeyAndWorkspace")(
    function* (input: PullRequestRef, detail: PullRequestDetail) {
      const project = Option.getOrUndefined(
        yield* projects.getShell(input.projectId).pipe(Effect.orElseSucceed(() => Option.none())),
      );
      const key =
        pullRequestSyncKey(input, project?.repositoryIdentity ?? undefined) ??
        keyFromDetailUrl(detail);
      if (key === null) {
        return yield* new PullRequestOperationError({
          operation: "intentions",
          detail: "Could not identify this pull request's host.",
        });
      }
      return {
        key,
        workspaceRoot: project?.workspaceRoot ?? detail.workspaceRoot ?? NodeOS.tmpdir(),
      };
    },
  );

  const readStoredGuide = (key: ThreadPullRequestKey) =>
    guides.get(key).pipe(
      Effect.mapError(
        (cause) =>
          new PullRequestOperationError({
            operation: "intentions",
            detail: "Could not read the stored review guide.",
            cause,
          }),
      ),
      Effect.map(Option.getOrNull),
    );

  const readStoredPlan = (key: ThreadPullRequestKey) =>
    intentions.get(key).pipe(
      Effect.mapError(
        (cause) =>
          new PullRequestOperationError({
            operation: "intentions",
            detail: "Could not read the stored intention plan.",
            cause,
          }),
      ),
      Effect.map(Option.getOrNull),
    );

  const get: PullRequestIntentionService["Service"]["get"] = Effect.fn(
    "PullRequestIntentionService.get",
  )(function* (input) {
    const detail = yield* pullRequests.detail(input);
    const { key } = yield* resolveKeyAndWorkspace(input, detail);
    const [guide, storedPlan, activeRuns] = yield* Effect.all(
      [readStoredGuide(key), readStoredPlan(key), Ref.get(runs)],
      { concurrency: "unbounded" },
    );
    const currentHeadSha = detail.headSha ?? null;
    return {
      plan: selectBestIntentionPlan({ guide, storedPlan, currentHeadSha }),
      run: activeRuns.get(keyString(key))?.run ?? null,
      currentHeadSha,
    };
  });

  const readAllDiffSlices = Effect.fn("PullRequestIntentionService.readAllDiffSlices")(function* (
    input: PullRequestRef,
  ) {
    const slices: PullRequestDiffResult[] = [];
    let cursor: string | undefined = undefined;
    const seenCursors = new Set<string>();
    for (let page = 0; page < MAX_DIFF_PAGES; page += 1) {
      const slice: PullRequestDiffResult = yield* pullRequests.diff({
        ...input,
        ...(cursor === undefined ? {} : { cursor }),
      });
      slices.push(slice);
      if (slice.nextCursor === null || seenCursors.has(slice.nextCursor)) break;
      seenCursors.add(slice.nextCursor);
      cursor = slice.nextCursor;
    }
    return slices;
  });

  const detectChangedPathsSincePrevious = Effect.fn(
    "PullRequestIntentionService.detectChangedPathsSincePrevious",
  )(function* (
    input: PullRequestRef,
    commits: ReadonlyArray<{ readonly oid: string }>,
    currentPaths: ReadonlyArray<string>,
    previousPlan: PullRequestIntentionPlan,
  ) {
    const previousPaths = new Set(
      previousPlan.groups.flatMap((group) => group.files.map((file) => file.path)),
    );
    const previousIndex = commits.findIndex((commit) => commit.oid === previousPlan.headSha);
    if (previousIndex === -1) return null;

    const newerCommits = commits.slice(previousIndex + 1);
    if (newerCommits.length === 0 || newerCommits.length > MAX_INCREMENTAL_COMMIT_READS) {
      return null;
    }

    const changed = new Set<string>();
    for (const path of currentPaths) {
      if (!previousPaths.has(path)) changed.add(path);
    }

    const commitDiffs = yield* Effect.forEach(
      newerCommits,
      (commit) =>
        pullRequests.diff({ ...input, commit: commit.oid }).pipe(
          Effect.asSome,
          Effect.orElseSucceed(() => Option.none()),
        ),
      { concurrency: 3 },
    );
    if (commitDiffs.some(Option.isNone)) return null;
    for (const option of commitDiffs) {
      if (Option.isNone(option)) continue;
      for (const file of parsePullRequestDiffForIntentions([option.value])) {
        changed.add(file.path);
      }
    }
    return changed;
  });

  const write = Effect.fn("PullRequestIntentionService.write")(function* (
    input: GeneratePullRequestIntentionsInput,
    key: ThreadPullRequestKey,
    workspaceRoot: string,
    detail: PullRequestDetail,
    headSha: string,
    previousPlan: PullRequestIntentionPlan | null,
    owns: Effect.Effect<boolean>,
  ) {
    const [activity, settings, providers, stack, diffSlices] = yield* Effect.all(
      [
        pullRequests.activity(input),
        serverSettings.getSettings,
        providerRegistry.getProviders,
        pullRequests.stack(input).pipe(Effect.orElseSucceed(() => null)),
        readAllDiffSlices(input),
      ],
      { concurrency: "unbounded" },
    );

    const parsedFiles = parsePullRequestDiffForIntentions(diffSlices);
    if (parsedFiles.length === 0) {
      return yield* new PullRequestOperationError({
        operation: "generateIntentions",
        detail: "This pull request has no changed files to group.",
      });
    }

    const projectSettings = resolveProjectSettings(settings, input.projectId).settings;
    const modelSelection = ServerSettings.resolvePullRequestIntentionModelSelection(
      projectSettings,
      providers,
      input.projectId,
    );

    const anchorPlan =
      input.force === true || previousPlan === null || previousPlan.headSha === headSha
        ? null
        : previousPlan;

    const changedPathsSincePrevious =
      anchorPlan === null
        ? null
        : yield* detectChangedPathsSincePrevious(
            input,
            activity.commits,
            parsedFiles.map((file) => file.path),
            anchorPlan,
          );

    const { fileInputs, diffPatch } = buildIntentionPromptPayload(parsedFiles, {
      changedPathsSincePrevious,
    });

    const generated = yield* textGeneration.generatePullRequestIntentions({
      cwd: workspaceRoot,
      number: detail.number,
      title: detail.title,
      description: detail.body,
      baseBranch: detail.baseBranch,
      headBranch: detail.headBranch,
      commits: activity.commits.map((commit) => ({
        oid: commit.oid,
        messageHeadline: commit.messageHeadline,
      })),
      files: fileInputs,
      diffPatch,
      ...(stack === null
        ? {}
        : {
            stack: stack.layers.map((layer) => ({
              number: layer.number,
              title: layer.title ?? null,
              headSha: layer.headSha ?? null,
              state: layer.state,
            })),
          }),
      ...(anchorPlan === null
        ? {}
        : {
            previousPlan: {
              headSha: anchorPlan.headSha,
              groups: anchorPlan.groups.map((group) => ({
                id: group.id,
                title: group.title,
                summary: group.summary,
                kind: group.kind,
                files: group.files.map((file) => file.path),
              })),
            },
          }),
      instructions: projectSettings.reviewGuideInstructions,
      modelSelection,
      projectId: input.projectId,
    });

    const groups = normalizeIntentionGroups(generated, parsedFiles);
    const plan: PullRequestIntentionPlan = {
      headSha,
      generatedAt: yield* nowIso,
      source: "fast",
      modelSelection,
      groups,
    };

    yield* ownership.withPermits(1)(
      Effect.gen(function* () {
        if (yield* owns) {
          yield* intentions.put(key, plan);
        }
      }),
    );
  });

  const failureDetail = (cause: Cause.Cause<unknown>): string => {
    const error = Cause.squash(cause);
    if (error instanceof Error && "detail" in error && typeof error.detail === "string") {
      return error.detail;
    }
    return "Could not group this pull request by intention.";
  };

  const generate: PullRequestIntentionService["Service"]["generate"] = Effect.fn(
    "PullRequestIntentionService.generate",
  )(function* (input) {
    if (input.force === true) {
      yield* pullRequests.invalidate({ reference: input });
    }
    const detail = yield* pullRequests.detail(input);
    const { key, workspaceRoot } = yield* resolveKeyAndWorkspace(input, detail);
    const runKey = keyString(key);
    const [guide, storedPlan] = yield* Effect.all([readStoredGuide(key), readStoredPlan(key)], {
      concurrency: "unbounded",
    });
    const currentHeadSha = detail.headSha ?? null;
    if (currentHeadSha === null) {
      return yield* new PullRequestOperationError({
        operation: "generateIntentions",
        detail: "This host did not report the pull request's head commit.",
      });
    }

    const bestPlan = selectBestIntentionPlan({ guide, storedPlan, currentHeadSha });
    if (input.force !== true && bestPlan !== null && bestPlan.headSha === currentHeadSha) {
      return {
        plan: bestPlan,
        run: null,
        currentHeadSha,
        started: false,
      };
    }

    const running: PullRequestReviewGuideRun = {
      _tag: "Running",
      headSha: currentHeadSha,
      startedAt: yield* nowIso,
    };
    const claimEntry: ActiveRun = { run: running, fiber: null };

    const owns = Ref.get(runs).pipe(Effect.map((current) => current.get(runKey) === claimEntry));
    const finish = (next: PullRequestReviewGuideRun | null) =>
      Ref.update(runs, (current) => {
        if (current.get(runKey) !== claimEntry) return current;
        const updated = new Map(current);
        if (next === null) updated.delete(runKey);
        else updated.set(runKey, { run: next, fiber: null });
        return updated;
      });

    const claimOutcome = yield* ownership.withPermits(1)(
      Effect.gen(function* () {
        const { claimed, supersededFiber } = yield* Ref.modify(runs, (current) => {
          const existing = current.get(runKey);
          if (
            input.force !== true &&
            existing?.run._tag === "Running" &&
            existing.run.headSha === currentHeadSha
          ) {
            return [{ claimed: existing, supersededFiber: null }, current] as const;
          }
          const nextMap = new Map(current).set(runKey, claimEntry);
          return [
            {
              claimed: claimEntry,
              supersededFiber: existing?.run._tag === "Running" ? existing.fiber : null,
            },
            nextMap,
          ] as const;
        });

        if (claimed !== claimEntry) {
          return { claimed, supersededFiber } as const;
        }

        const fiber = yield* write(
          input,
          key,
          workspaceRoot,
          detail,
          currentHeadSha,
          bestPlan,
          owns,
        ).pipe(
          Effect.andThen(finish(null)),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? finish(null)
              : Effect.logWarning("Pull request intention grouping failed", {
                  key: runKey,
                  cause: Cause.pretty(cause),
                }).pipe(
                  Effect.andThen(nowIso),
                  Effect.flatMap((failedAt) =>
                    finish({
                      _tag: "Failed",
                      headSha: currentHeadSha,
                      failedAt,
                      detail: failureDetail(cause),
                    }),
                  ),
                ),
          ),
          Effect.forkIn(serviceScope),
        );
        claimEntry.fiber = fiber;
        return { claimed, supersededFiber } as const;
      }),
    );

    if (claimOutcome.supersededFiber !== null) {
      yield* Fiber.interrupt(claimOutcome.supersededFiber).pipe(Effect.forkIn(serviceScope));
    }

    if (claimOutcome.claimed !== claimEntry) {
      return {
        plan: bestPlan,
        run: claimOutcome.claimed.run,
        currentHeadSha,
        started: false,
      };
    }

    return {
      plan: bestPlan,
      run: running,
      currentHeadSha,
      started: true,
    };
  });

  return PullRequestIntentionService.of({ get, generate });
});

export const layer = Layer.effect(PullRequestIntentionService, make);
