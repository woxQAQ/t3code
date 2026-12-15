import * as NodeOS from "node:os";

import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import {
  PullRequestOperationError,
  type AnnotatePullRequestFileInput,
  type AnnotatePullRequestFileResult,
  type GeneratePullRequestIntentionsInput,
  type GeneratePullRequestIntentionsResult,
  type ModelSelection,
  type PullRequestDetail,
  type PullRequestDiffResult,
  type PullRequestFileAnnotationSet,
  type PullRequestFileAnnotationsResult,
  type PullRequestIntentionPlan,
  type PullRequestIntentionResult,
  type PullRequestIntentionRun,
  type PullRequestRef,
  type RepositoryIdentity,
  type ThreadPullRequestKey,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  intentionPlanMatchesLocale,
  normalizeIntentionLocale,
  selectBestIntentionPlan,
} from "@t3tools/shared/pullRequestIntentions";

import * as ServerConfig from "../config.ts";
import * as PullRequestIntentions from "../persistence/PullRequestIntentions.ts";
import * as PullRequestReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { normalizeThreadPullRequestKey } from "../sourceControl/threadPullRequests.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as PullRequestService from "./PullRequestService.ts";
import {
  addDetachedPullRequestWorktree,
  fetchPullRequestCommit,
  findPullRequestRemote,
} from "./pullRequestHeadCheckout.ts";
import {
  buildIntentionPromptPayload,
  normalizeFileDiffAnnotations,
  normalizeIntentionGroups,
  parsePullRequestDiffForIntentions,
  prepareNumberedDiffForAnnotations,
} from "./pullRequestIntentionNormalize.ts";
import { ownPullRequestRepositories, pullRequestSyncKey } from "./pullRequestSyncKey.ts";

const MAX_DIFF_PAGES = 20;
const MAX_INCREMENTAL_COMMIT_READS = 5;

interface ActiveRun {
  readonly token: symbol;
  readonly locale: string | null;
  readonly run: PullRequestIntentionRun;
  fiber: Fiber.Fiber<void, never> | null;
}

type RunningIntentionRun = Extract<PullRequestIntentionRun, { readonly _tag: "Running" }>;

export class PullRequestIntentionService extends Context.Service<
  PullRequestIntentionService,
  {
    readonly get: (
      input: PullRequestRef,
    ) => Effect.Effect<PullRequestIntentionResult, PullRequestService.PullRequestError>;
    readonly generate: (
      input: GeneratePullRequestIntentionsInput,
    ) => Effect.Effect<GeneratePullRequestIntentionsResult, PullRequestService.PullRequestError>;
    readonly getFileAnnotations: (
      input: PullRequestRef,
    ) => Effect.Effect<PullRequestFileAnnotationsResult, PullRequestService.PullRequestError>;
    readonly annotateFile: (
      input: AnnotatePullRequestFileInput,
    ) => Effect.Effect<AnnotatePullRequestFileResult, PullRequestService.PullRequestError>;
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
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const serviceScope = yield* Effect.scope;
  const runs = yield* Ref.make<ReadonlyMap<string, ActiveRun>>(new Map());
  const inFlightFileAnnotations = yield* Ref.make<
    ReadonlyMap<
      string,
      Deferred.Deferred<PullRequestFileAnnotationSet, PullRequestService.PullRequestError>
    >
  >(new Map());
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
        identity: project?.repositoryIdentity ?? null,
      };
    },
  );

  const checkoutForFileAnnotation = Effect.fn(
    "PullRequestIntentionService.checkoutForFileAnnotation",
  )(function* (
    workspaceRoot: string,
    locator: RepositoryIdentity["locator"],
    detail: PullRequestDetail,
    headSha: string,
  ) {
    const remote = yield* findPullRequestRemote(git, workspaceRoot, locator, "annotateFile");
    const resolved = yield* fetchPullRequestCommit(git, {
      workspaceRoot,
      remote,
      provider: detail.provider,
      number: detail.number,
      reportedSha: headSha,
      branch: detail.headBranch,
      operation: "annotateFile",
    });
    return yield* addDetachedPullRequestWorktree(git, fileSystem, {
      workspaceRoot,
      worktreesDir: config.worktreesDir,
      prefix: "pr-annotate-",
      commitSha: resolved.commitSha,
      operation: "PullRequestIntentionService",
    });
  });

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

  const readStoredFileAnnotations = (key: ThreadPullRequestKey) =>
    intentions.listFileAnnotations(key).pipe(
      Effect.mapError(
        (cause) =>
          new PullRequestOperationError({
            operation: "fileAnnotations",
            detail: "Could not read the stored file annotations.",
            cause,
          }),
      ),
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
    stopAtPath?: string,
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
      if (
        stopAtPath !== undefined &&
        parsePullRequestDiffForIntentions([slice]).some(
          (file) => file.path === stopAtPath && !file.isBinaryOrOmitted,
        )
      ) {
        break;
      }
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
    requestedLocale: string | null,
    previousPlan: PullRequestIntentionPlan | null,
    owns: Effect.Effect<boolean>,
    updateRunning: (
      patch: (current: RunningIntentionRun) => RunningIntentionRun,
    ) => Effect.Effect<void>,
    onResolvedModelSelection: (selection: ModelSelection) => void,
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
    onResolvedModelSelection(modelSelection);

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

    yield* updateRunning((current) => ({
      ...current,
      phase: "grouping",
      incremental: anchorPlan !== null,
      fileCount: parsedFiles.length,
      modelSelection,
    }));

    const runSync = Effect.runSyncWith(yield* Effect.context<never>());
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
      ...(requestedLocale === null ? {} : { locale: requestedLocale }),
      onProgress: ({ stage, chars }) => {
        runSync(
          updateRunning((current) => ({
            ...current,
            streamStage: stage,
            streamChars: Math.max(0, Math.trunc(chars)),
          })),
        );
      },
      modelSelection,
      projectId: input.projectId,
    });

    yield* updateRunning((current) => ({
      ...current,
      phase: "finalizing",
    }));

    const groups = normalizeIntentionGroups(generated, parsedFiles);
    const plan: PullRequestIntentionPlan = {
      headSha,
      generatedAt: yield* nowIso,
      source: "fast",
      modelSelection,
      ...(requestedLocale === null ? {} : { locale: requestedLocale }),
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

    const requestedLocale = normalizeIntentionLocale(input.locale);
    const bestPlan = selectBestIntentionPlan({
      guide,
      storedPlan,
      currentHeadSha,
      preferredLocale: requestedLocale,
    });
    if (
      input.force !== true &&
      bestPlan !== null &&
      bestPlan.headSha === currentHeadSha &&
      intentionPlanMatchesLocale(bestPlan, requestedLocale)
    ) {
      return {
        plan: bestPlan,
        run: null,
        currentHeadSha,
        started: false,
      };
    }

    const running: RunningIntentionRun = {
      _tag: "Running",
      headSha: currentHeadSha,
      startedAt: yield* nowIso,
      phase: "reading-diff",
      incremental: bestPlan !== null && bestPlan.headSha !== currentHeadSha && input.force !== true,
    };
    const token = Symbol("intention-run");
    const claimEntry: ActiveRun = { token, locale: requestedLocale, run: running, fiber: null };
    let resolvedModelSelection: ModelSelection | undefined;

    const owns = Ref.get(runs).pipe(Effect.map((current) => current.get(runKey)?.token === token));
    const updateRunning = (patch: (current: RunningIntentionRun) => RunningIntentionRun) =>
      Ref.update(runs, (current) => {
        const entry = current.get(runKey);
        if (entry === undefined || entry.token !== token || entry.run._tag !== "Running") {
          return current;
        }
        const updated = new Map(current);
        updated.set(runKey, { ...entry, run: patch(entry.run) });
        return updated;
      });
    const finish = (next: PullRequestIntentionRun | null) =>
      Ref.update(runs, (current) => {
        if (current.get(runKey)?.token !== token) return current;
        const updated = new Map(current);
        if (next === null) updated.delete(runKey);
        else updated.set(runKey, { token, locale: requestedLocale, run: next, fiber: null });
        return updated;
      });

    const claimOutcome = yield* ownership.withPermits(1)(
      Effect.gen(function* () {
        const { claimed, supersededFiber } = yield* Ref.modify(runs, (current) => {
          const existing = current.get(runKey);
          if (
            input.force !== true &&
            existing?.run._tag === "Running" &&
            existing.run.headSha === currentHeadSha &&
            (requestedLocale === null ||
              (existing.locale ?? "en").toLowerCase() === requestedLocale.toLowerCase())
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
          requestedLocale,
          bestPlan,
          owns,
          updateRunning,
          (selection) => {
            resolvedModelSelection = selection;
          },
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
                      ...(resolvedModelSelection === undefined
                        ? {}
                        : { modelSelection: resolvedModelSelection }),
                    }),
                  ),
                ),
          ),
          Effect.forkIn(serviceScope),
        );
        yield* Ref.update(runs, (current) => {
          const entry = current.get(runKey);
          if (entry === undefined || entry.token !== token) return current;
          const updated = new Map(current);
          updated.set(runKey, { ...entry, fiber });
          return updated;
        });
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

  const getFileAnnotations: PullRequestIntentionService["Service"]["getFileAnnotations"] =
    Effect.fn("PullRequestIntentionService.getFileAnnotations")(function* (input) {
      const detail = yield* pullRequests.detail(input);
      const { key } = yield* resolveKeyAndWorkspace(input, detail);
      const files = yield* readStoredFileAnnotations(key);
      return {
        files,
        currentHeadSha: detail.headSha ?? null,
      };
    });

  const annotateFile: PullRequestIntentionService["Service"]["annotateFile"] = Effect.fn(
    "PullRequestIntentionService.annotateFile",
  )(function* (input) {
    if (input.force === true) {
      yield* pullRequests.invalidate({ reference: input });
    }
    const detail = yield* pullRequests.detail(input);
    const { key, workspaceRoot, identity } = yield* resolveKeyAndWorkspace(input, detail);
    const currentHeadSha = detail.headSha ?? null;
    if (currentHeadSha === null) {
      return yield* new PullRequestOperationError({
        operation: "annotateFile",
        detail: "This host did not report the pull request's head commit.",
      });
    }

    const requestedLocale = normalizeIntentionLocale(input.locale);
    const [storedFiles, diffSlices] = yield* Effect.all(
      [readStoredFileAnnotations(key), readAllDiffSlices(input, input.path)],
      { concurrency: "unbounded" },
    );
    const parsedFiles = parsePullRequestDiffForIntentions(diffSlices);
    const parsedFile = parsedFiles.find((file) => file.path === input.path);
    if (parsedFile === undefined) {
      return yield* new PullRequestOperationError({
        operation: "annotateFile",
        detail: `Could not find ${input.path} in this pull request's diff.`,
      });
    }
    if (parsedFile.isBinaryOrOmitted || parsedFile.patchSection.trim() === "") {
      return yield* new PullRequestOperationError({
        operation: "annotateFile",
        detail: "No text diff hunks are available to annotate for this file.",
      });
    }

    const prepared = prepareNumberedDiffForAnnotations(parsedFile.patchSection);
    if (prepared.numberedDiff.trim() === "") {
      return yield* new PullRequestOperationError({
        operation: "annotateFile",
        detail: "No text diff hunks are available to annotate for this file.",
      });
    }

    const existing = storedFiles.find((file) => file.path === input.path);
    if (
      input.force !== true &&
      existing !== undefined &&
      existing.patchHash === prepared.patchHash &&
      intentionPlanMatchesLocale(existing, requestedLocale)
    ) {
      return { file: existing, cached: true };
    }

    const inflightKey = `${keyString(key)}::${input.path}::${requestedLocale ?? ""}::${prepared.patchHash}`;
    const createdDeferred = yield* Deferred.make<
      PullRequestFileAnnotationSet,
      PullRequestService.PullRequestError
    >();
    type FileAnnotationClaim =
      | {
          readonly owner: false;
          readonly deferred: Deferred.Deferred<
            PullRequestFileAnnotationSet,
            PullRequestService.PullRequestError
          >;
        }
      | {
          readonly owner: true;
          readonly deferred: Deferred.Deferred<
            PullRequestFileAnnotationSet,
            PullRequestService.PullRequestError
          >;
        };
    const claim: FileAnnotationClaim = yield* Ref.modify(inFlightFileAnnotations, (current) => {
      const running = current.get(inflightKey);
      if (running !== undefined && input.force !== true) {
        return [{ owner: false, deferred: running } as FileAnnotationClaim, current] as const;
      }
      const next = new Map(current);
      next.set(inflightKey, createdDeferred);
      return [{ owner: true, deferred: createdDeferred } as FileAnnotationClaim, next] as const;
    });

    if (!claim.owner) {
      const file = yield* Deferred.await(claim.deferred);
      return { file, cached: true };
    }

    const runAnnotation = Effect.gen(function* () {
      const [settings, providers, guide, storedPlan] = yield* Effect.all(
        [
          serverSettings.getSettings.pipe(
            Effect.mapError(
              (cause) =>
                new PullRequestOperationError({
                  operation: "annotateFile",
                  detail: "Could not read server settings.",
                  cause,
                }),
            ),
          ),
          providerRegistry.getProviders,
          readStoredGuide(key).pipe(Effect.orElseSucceed(() => null)),
          readStoredPlan(key).pipe(Effect.orElseSucceed(() => null)),
        ],
        { concurrency: "unbounded" },
      );
      const projectSettings = resolveProjectSettings(settings, input.projectId).settings;
      const modelSelection = ServerSettings.resolvePullRequestIntentionModelSelection(
        projectSettings,
        providers,
        input.projectId,
      );
      const plan = selectBestIntentionPlan({
        guide,
        storedPlan,
        currentHeadSha,
        preferredLocale: requestedLocale,
      });
      const owningGroup = plan?.groups.find((group) =>
        group.files.some((file) => file.path === input.path),
      );
      const fileNote = owningGroup?.files.find((file) => file.path === input.path)?.note;
      const relatedPrFiles = (
        plan !== null
          ? plan.groups.flatMap((group) => group.files.map((file) => file.path))
          : parsedFiles.map((file) => file.path)
      ).filter((filePath) => filePath !== parsedFile.path);
      const ownRepo = ownPullRequestRepositories(identity).find(
        (candidate) =>
          candidate.key.host === key.host && candidate.key.repository === key.repository,
      );

      const generated = yield* Effect.gen(function* () {
        const checkoutPath =
          ownRepo === undefined
            ? undefined
            : yield* checkoutForFileAnnotation(
                workspaceRoot,
                ownRepo.locator,
                detail,
                currentHeadSha,
              ).pipe(
                Effect.catch((error) =>
                  Effect.logInfo(
                    "Pull request file annotations falling back to diff-only without checkout",
                    {
                      repository: key.repository,
                      number: key.number,
                      path: parsedFile.path,
                      detail: error.message,
                    },
                  ).pipe(Effect.as(undefined)),
                ),
              );
        return yield* textGeneration
          .generatePullRequestFileAnnotations({
            cwd: checkoutPath ?? workspaceRoot,
            ...(checkoutPath === undefined ? {} : { projectCwd: workspaceRoot }),
            number: detail.number,
            title: detail.title,
            description: detail.body,
            path: parsedFile.path,
            previousPath: parsedFile.previousPath,
            status: parsedFile.status,
            additions: parsedFile.additions,
            deletions: parsedFile.deletions,
            numberedDiff: prepared.numberedDiff,
            ...(relatedPrFiles.length === 0 ? {} : { relatedPrFiles }),
            ...(owningGroup === undefined
              ? {}
              : {
                  groupContext: {
                    title: owningGroup.title,
                    summary: owningGroup.summary,
                    ...(fileNote === undefined ? {} : { fileNote }),
                  },
                }),
            instructions: projectSettings.reviewGuideInstructions,
            ...(requestedLocale === null ? {} : { locale: requestedLocale }),
            modelSelection,
            projectId: input.projectId,
          })
          .pipe(
            Effect.map((result) => ({
              ...result,
              mode:
                result.mode ??
                (checkoutPath === undefined ? ("diff-only" as const) : ("investigated" as const)),
            })),
            Effect.mapError(
              (cause) =>
                new PullRequestOperationError({
                  operation: "annotateFile",
                  detail: cause.detail || "Could not annotate this file diff.",
                  cause,
                }),
            ),
          );
      }).pipe(Effect.scoped);

      const annotations = normalizeFileDiffAnnotations(generated, prepared, parsedFile.status);
      const fileSet: PullRequestFileAnnotationSet = {
        path: parsedFile.path,
        headSha: currentHeadSha,
        patchHash: prepared.patchHash,
        generatedAt: yield* nowIso,
        modelSelection,
        ...(requestedLocale === null ? {} : { locale: requestedLocale }),
        mode: generated.mode,
        annotations,
      };
      yield* intentions.putFileAnnotation(key, fileSet).pipe(
        Effect.mapError(
          (cause) =>
            new PullRequestOperationError({
              operation: "annotateFile",
              detail: "Could not save file annotations.",
              cause,
            }),
        ),
      );
      return fileSet;
    });

    const exit = yield* Effect.exit(runAnnotation).pipe(
      Effect.ensuring(
        Ref.update(inFlightFileAnnotations, (current) => {
          if (current.get(inflightKey) !== createdDeferred) return current;
          const next = new Map(current);
          next.delete(inflightKey);
          return next;
        }),
      ),
    );
    yield* Deferred.done(createdDeferred, exit);
    const file = yield* exit;
    return { file, cached: false };
  });

  return PullRequestIntentionService.of({ get, generate, getFileAnnotations, annotateFile });
});

export const layer = Layer.effect(PullRequestIntentionService, make);
