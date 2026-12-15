import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  type PullRequestActivity,
  type PullRequestDetail,
  type PullRequestDiffResult,
  type PullRequestRef,
  type PullRequestReviewGuide,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../config.ts";
import * as PullRequestIntentions from "../persistence/PullRequestIntentions.ts";
import * as PullRequestReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as PullRequestIntentionService from "./PullRequestIntentionService.ts";
import * as PullRequestService from "./PullRequestService.ts";

const projectId = ProjectId.make("project-1");
const reference: PullRequestRef = {
  projectId,
  host: "github.com",
  repository: "external/other-repo",
  number: 42,
};

const samplePatch = [
  "diff --git a/packages/contracts/src/a.ts b/packages/contracts/src/a.ts",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/packages/contracts/src/a.ts",
  "@@ -0,0 +1,2 @@",
  "+export const a = 1;",
  "diff --git a/apps/server/src/b.ts b/apps/server/src/b.ts",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/apps/server/src/b.ts",
  "@@ -0,0 +1,2 @@",
  "+export const b = 2;",
  "diff --git a/apps/server/src/b.test.ts b/apps/server/src/b.test.ts",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/apps/server/src/b.test.ts",
  "@@ -0,0 +1,2 @@",
  "+expect(b).toBe(2);",
].join("\n");

const makeDetail = (headSha: string): PullRequestDetail =>
  ({
    provider: "github",
    projectId,
    projectTitle: "Local Project",
    workspaceRoot: "/tmp/local-project",
    repository: "external/other-repo",
    number: 42,
    title: "Add feature without local checkout",
    body: "Works even when local project is a different repo.",
    url: "https://github.com/external/other-repo/pull/42",
    baseBranch: "main",
    headBranch: "feat/no-checkout",
    headSha,
  }) as PullRequestDetail;

const makeActivity = (
  commits: ReadonlyArray<{ oid: string; messageHeadline: string }>,
): PullRequestActivity => ({
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [],
  commits: commits.map((commit) => ({
    ...commit,
    committedDate: "2026-12-15T00:00:00.000Z",
  })),
});

const makeGuide = (
  headSha: string,
  generatedAt = "2026-12-15T00:00:00.000Z",
): PullRequestReviewGuide => ({
  headSha,
  generatedAt,
  modelSelection: {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5-mini",
  },
  stops: [
    {
      title: "Contracts from guide",
      summary: "Stop 1",
      attention: null,
      excerpts: [
        { path: "packages/contracts/src/a.ts", side: "new", start: 1, end: 2, caption: "Contract" },
      ],
      files: [{ path: "apps/server/src/b.ts" }, { path: "apps/server/src/b.test.ts" }],
      notes: [],
      questions: [],
    },
  ],
});

const makeTestLayer = (options: {
  readonly headShaRef: Ref.Ref<string>;
  readonly diff?: PullRequestDiffResult;
  readonly diffEffect?: Effect.Effect<PullRequestDiffResult>;
  readonly activity?: PullRequestActivity;
  readonly generateIntentions: TextGeneration.TextGeneration["Service"]["generatePullRequestIntentions"];
  readonly generateFileAnnotations?: TextGeneration.TextGeneration["Service"]["generatePullRequestFileAnnotations"];
  readonly onStored?: Deferred.Deferred<void>;
}) => {
  const sqlite = SqlitePersistence.layerMemory;
  const guidesRepo = PullRequestReviewGuides.layer.pipe(Layer.provide(sqlite));
  const rawIntentionsRepo = PullRequestIntentions.layer.pipe(Layer.provide(sqlite));
  const intentionsRepo =
    options.onStored === undefined
      ? rawIntentionsRepo
      : Layer.effect(
          PullRequestIntentions.PullRequestIntentionRepository,
          Effect.gen(function* () {
            const inner = yield* PullRequestIntentions.PullRequestIntentionRepository;
            return PullRequestIntentions.PullRequestIntentionRepository.of({
              get: inner.get,
              put: (key, plan) =>
                inner
                  .put(key, plan)
                  .pipe(Effect.tap(() => Deferred.succeed(options.onStored!, undefined))),
              listFileAnnotations: inner.listFileAnnotations,
              putFileAnnotation: inner.putFileAnnotation,
            });
          }),
        ).pipe(Layer.provide(rawIntentionsRepo));

  return PullRequestIntentionService.layer.pipe(
    Layer.provideMerge(guidesRepo),
    Layer.provideMerge(intentionsRepo),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(PullRequestService.PullRequestService, {
          detail: () => Ref.get(options.headShaRef).pipe(Effect.map(makeDetail)),
          activity: () =>
            Effect.succeed(
              options.activity ??
                makeActivity([{ oid: "sha-a", messageHeadline: "feat: initial commit" }]),
            ),
          diff: () =>
            options.diffEffect ??
            Effect.succeed(
              options.diff ?? {
                patch: samplePatch,
                truncated: false,
                nextCursor: null,
              },
            ),
          stack: () => Effect.succeed(null),
          invalidate: () => Effect.void,
        } as unknown as PullRequestService.PullRequestService["Service"]),
        // Deliberately return no matching local repository so we verify zero-checkout support.
        Layer.succeed(ProjectService.ProjectService, {
          getShell: () => Effect.succeedNone,
        } as unknown as ProjectService.ProjectService["Service"]),
        // Review guides are off by default; fast intentions must still run.
        ServerSettings.layerTest({ reviewGuidesEnabled: false }),
        Layer.succeed(ProviderRegistry.ProviderRegistry, {
          getProviders: Effect.succeed([]),
        } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
        Layer.succeed(
          TextGeneration.TextGeneration,
          TextGeneration.TextGeneration.of({
            generateCommitMessage: () => Effect.die("unused"),
            generatePrContent: () => Effect.die("unused"),
            generateBranchName: () => Effect.die("unused"),
            generateThreadTitle: () => Effect.die("unused"),
            generateReviewGuide: () => Effect.die("unused"),
            generateTranscriptionPostProcessing: () => Effect.die("unused"),
            generatePullRequestIntentions: options.generateIntentions,
            generatePullRequestFileAnnotations:
              options.generateFileAnnotations ?? (() => Effect.succeed({ annotations: [] })),
          }),
        ),
        NodeServices.layer,
        NodeCrypto.layer,
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-pr-intentions-test-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        Layer.succeed(GitVcsDriver.GitVcsDriver, {
          execute: () => Effect.die("unexpected git call without matching checkout"),
          resolveCommit: () => Effect.die("unexpected git call without matching checkout"),
          removeWorktree: () => Effect.void,
        } as unknown as GitVcsDriver.GitVcsDriver["Service"]),
      ),
    ),
  );
};

it.effect("reuses a fresh ReviewGuide at 0ms and 0 LLM calls", () =>
  Effect.gen(function* () {
    const headShaRef = yield* Ref.make("sha-a");
    const llmCalls = yield* Ref.make(0);

    yield* Effect.gen(function* () {
      const guides = yield* PullRequestReviewGuides.PullRequestReviewGuideRepository;
      const service = yield* PullRequestIntentionService.PullRequestIntentionService;
      yield* guides.put(
        { host: "github.com", repository: "external/other-repo", number: 42 },
        makeGuide("sha-a"),
      );

      const got = yield* service.get(reference);
      assert.equal(got.plan?.source, "guide");
      assert.equal(got.plan?.groups[0]?.title, "Contracts from guide");

      const gen = yield* service.generate(reference);
      assert.equal(gen.started, false);
      assert.equal(gen.plan?.source, "guide");
      assert.equal(yield* Ref.get(llmCalls), 0);
    }).pipe(
      Effect.provide(
        makeTestLayer({
          headShaRef,
          generateIntentions: () =>
            Ref.update(llmCalls, (n) => n + 1).pipe(Effect.as({ groups: [] })),
        }),
      ),
    );
  }),
);

it.effect(
  "generates fast intentions without a local checkout, prefers fresh fast@B over stale guide@A, and passes anchor previousPlan",
  () =>
    Effect.gen(function* () {
      const headShaRef = yield* Ref.make("sha-b");
      const stored = yield* Deferred.make<void>();
      const capturedInputs = yield* Ref.make<
        ReadonlyArray<TextGeneration.PullRequestIntentionsGenerationInput>
      >([]);

      yield* Effect.gen(function* () {
        const guides = yield* PullRequestReviewGuides.PullRequestReviewGuideRepository;
        const service = yield* PullRequestIntentionService.PullRequestIntentionService;
        yield* guides.put(
          { host: "github.com", repository: "external/other-repo", number: 42 },
          makeGuide("sha-a"),
        );

        const started = yield* service.generate(reference);
        assert.equal(started.started, true);
        assert.equal(started.run?._tag, "Running");

        yield* Deferred.await(stored);

        const after = yield* service.get(reference);
        assert.equal(after.plan?.source, "fast");
        assert.equal(after.plan?.headSha, "sha-b");
        assert.equal(after.plan?.groups[0]?.title, "Contracts and server");
        // Omitted test file is deterministically recovered by Layer 3 referee.
        assert.deepEqual(
          after.plan?.groups.flatMap((group) => group.files.map((file) => file.path)).sort(),
          ["apps/server/src/b.test.ts", "apps/server/src/b.ts", "packages/contracts/src/a.ts"],
        );

        const inputs = yield* Ref.get(capturedInputs);
        assert.equal(inputs.length, 1);
        assert.equal(inputs[0]?.previousPlan?.headSha, "sha-a");
        assert.equal(inputs[0]?.previousPlan?.groups[0]?.title, "Contracts from guide");

        // Once a fresh guide@B is written, get() upgrades seamlessly back to guide@B.
        yield* guides.put(
          { host: "github.com", repository: "external/other-repo", number: 42 },
          makeGuide("sha-b", "2026-12-15T05:00:00.000Z"),
        );
        const upgraded = yield* service.get(reference);
        assert.equal(upgraded.plan?.source, "guide");
        assert.equal(upgraded.plan?.headSha, "sha-b");
      }).pipe(
        Effect.provide(
          makeTestLayer({
            headShaRef,
            onStored: stored,
            generateIntentions: (input) =>
              Ref.update(capturedInputs, (list) => [...list, input]).pipe(
                Effect.as({
                  groups: [
                    {
                      id: "contracts-and-server",
                      title: "Contracts and server",
                      summary: "Adds contract and server module.",
                      kind: "core" as const,
                      attention: null,
                      files: [
                        { path: "packages/contracts/src/a.ts", note: "Contract" },
                        { path: "apps/server/src/b.ts", note: "Server" },
                      ],
                      alsoTouches: [],
                    },
                  ],
                }),
              ),
          }),
        ),
      );
    }),
);

it.effect("interrupts an in-flight older headSha run when a newer headSha starts", () =>
  Effect.gen(function* () {
    const headShaRef = yield* Ref.make("sha-old");
    const firstStarted = yield* Deferred.make<void>();
    const firstInterrupted = yield* Deferred.make<void>();
    const stored = yield* Deferred.make<void>();
    const callCount = yield* Ref.make(0);

    yield* Effect.gen(function* () {
      const service = yield* PullRequestIntentionService.PullRequestIntentionService;

      const run1 = yield* service.generate(reference);
      assert.equal(run1.started, true);
      assert.equal(run1.run?._tag, "Running");
      if (run1.run?._tag === "Running") {
        assert.equal(run1.run.phase, "reading-diff");
      }
      yield* Deferred.await(firstStarted);

      const inFlight = yield* service.get(reference);
      assert.equal(inFlight.run?._tag, "Running");
      if (inFlight.run?._tag === "Running") {
        assert.equal(inFlight.run.phase, "grouping");
        assert.equal(inFlight.run.fileCount, 3);
        assert.equal(inFlight.run.streamStage, "thinking");
        assert.equal(inFlight.run.streamChars, 42);
      }

      yield* Ref.set(headShaRef, "sha-new");
      const run2 = yield* service.generate(reference);
      assert.equal(run2.started, true);
      assert.equal(run2.currentHeadSha, "sha-new");

      yield* Deferred.await(firstInterrupted);
      yield* Deferred.await(stored);

      const finalResult = yield* service.get(reference);
      assert.equal(finalResult.plan?.headSha, "sha-new");
      assert.equal(finalResult.plan?.groups[0]?.title, "New head group");
    }).pipe(
      Effect.provide(
        makeTestLayer({
          headShaRef,
          onStored: stored,
          generateIntentions: (input) =>
            Ref.modify(callCount, (n) => [n + 1, n + 1] as const).pipe(
              Effect.flatMap((call) =>
                call === 1
                  ? Effect.sync(() => {
                      input.onProgress?.({ stage: "thinking", chars: 42 });
                    }).pipe(
                      Effect.andThen(Deferred.succeed(firstStarted, undefined)),
                      Effect.andThen(Effect.never),
                      Effect.onInterrupt(() => Deferred.succeed(firstInterrupted, undefined)),
                    )
                  : Effect.succeed({
                      groups: [
                        {
                          id: "new-head",
                          title: "New head group",
                          summary: "Fresh result.",
                          kind: "core" as const,
                          attention: null,
                          files: [
                            { path: "packages/contracts/src/a.ts", note: "" },
                            { path: "apps/server/src/b.ts", note: "" },
                            { path: "apps/server/src/b.test.ts", note: "" },
                          ],
                          alsoTouches: [],
                        },
                      ],
                    }),
              ),
            ),
        }),
      ),
    );
  }),
);

it.effect(
  "forwards locale to text generation, persists it on the plan, and regenerates when locale changes",
  () =>
    Effect.gen(function* () {
      const headShaRef = yield* Ref.make("sha-a");
      const firstStored = yield* Deferred.make<void>();
      const secondStored = yield* Deferred.make<void>();
      const storeCount = yield* Ref.make(0);
      const capturedLocales = yield* Ref.make<ReadonlyArray<string | undefined>>([]);

      const sqlite = SqlitePersistence.layerMemory;
      const guidesRepo = PullRequestReviewGuides.layer.pipe(Layer.provide(sqlite));
      const rawIntentionsRepo = PullRequestIntentions.layer.pipe(Layer.provide(sqlite));
      const intentionsRepo = Layer.effect(
        PullRequestIntentions.PullRequestIntentionRepository,
        Effect.gen(function* () {
          const inner = yield* PullRequestIntentions.PullRequestIntentionRepository;
          return PullRequestIntentions.PullRequestIntentionRepository.of({
            get: inner.get,
            put: (key, plan) =>
              inner.put(key, plan).pipe(
                Effect.andThen(Ref.modify(storeCount, (n) => [n + 1, n + 1] as const)),
                Effect.flatMap((count) =>
                  Deferred.succeed(count === 1 ? firstStored : secondStored, undefined),
                ),
              ),
            listFileAnnotations: inner.listFileAnnotations,
            putFileAnnotation: inner.putFileAnnotation,
          });
        }),
      ).pipe(Layer.provide(rawIntentionsRepo));

      const testLayer = PullRequestIntentionService.layer.pipe(
        Layer.provideMerge(guidesRepo),
        Layer.provideMerge(intentionsRepo),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(PullRequestService.PullRequestService, {
              detail: () => Ref.get(headShaRef).pipe(Effect.map(makeDetail)),
              activity: () =>
                Effect.succeed(makeActivity([{ oid: "sha-a", messageHeadline: "feat: initial" }])),
              diff: () =>
                Effect.succeed({ patch: samplePatch, truncated: false, nextCursor: null }),
              stack: () => Effect.succeed(null),
              invalidate: () => Effect.void,
            } as unknown as PullRequestService.PullRequestService["Service"]),
            Layer.succeed(ProjectService.ProjectService, {
              getShell: () => Effect.succeedNone,
            } as unknown as ProjectService.ProjectService["Service"]),
            ServerSettings.layerTest({ reviewGuidesEnabled: false }),
            Layer.succeed(ProviderRegistry.ProviderRegistry, {
              getProviders: Effect.succeed([]),
            } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
            Layer.succeed(
              TextGeneration.TextGeneration,
              TextGeneration.TextGeneration.of({
                generateCommitMessage: () => Effect.die("unused"),
                generatePrContent: () => Effect.die("unused"),
                generateBranchName: () => Effect.die("unused"),
                generateThreadTitle: () => Effect.die("unused"),
                generateReviewGuide: () => Effect.die("unused"),
                generateTranscriptionPostProcessing: () => Effect.die("unused"),
                generatePullRequestIntentions: (input) =>
                  Ref.update(capturedLocales, (list) => [...list, input.locale]).pipe(
                    Effect.as({
                      groups: [
                        {
                          id: "core-change",
                          title: input.locale === "zh" ? "核心合约与服务" : "コア契約とサービス",
                          summary:
                            input.locale === "zh"
                              ? "新增合约和服务端实现。"
                              : "契約とサーバー実装を追加。",
                          kind: "core" as const,
                          attention: null,
                          files: [
                            { path: "packages/contracts/src/a.ts", note: "" },
                            { path: "apps/server/src/b.ts", note: "" },
                            { path: "apps/server/src/b.test.ts", note: "" },
                          ],
                          alsoTouches: [],
                        },
                      ],
                    }),
                  ),
                generatePullRequestFileAnnotations: () => Effect.succeed({ annotations: [] }),
              }),
            ),
            NodeServices.layer,
            NodeCrypto.layer,
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-pr-intentions-locale-test-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
            Layer.succeed(GitVcsDriver.GitVcsDriver, {
              execute: () => Effect.die("unexpected git call without matching checkout"),
              resolveCommit: () => Effect.die("unexpected git call without matching checkout"),
              removeWorktree: () => Effect.void,
            } as unknown as GitVcsDriver.GitVcsDriver["Service"]),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const guides = yield* PullRequestReviewGuides.PullRequestReviewGuideRepository;
        const service = yield* PullRequestIntentionService.PullRequestIntentionService;
        // Seed an older English guide to verify localized fast plans remain visible.
        yield* guides.put(
          { host: "github.com", repository: "external/other-repo", number: 42 },
          makeGuide("sha-a", "1970-01-01T00:00:00.000Z"),
        );

        const zhStart = yield* service.generate({ ...reference, locale: "zh" });
        assert.equal(zhStart.started, true);
        yield* Deferred.await(firstStored);

        const zhCached = yield* service.get(reference);
        assert.equal(zhCached.plan?.source, "fast");
        assert.equal(zhCached.plan?.locale, "zh");
        assert.equal(zhCached.plan?.groups[0]?.title, "核心合约与服务");

        // Same locale + headSha reuses the cached localized plan without another LLM call.
        const zhRepeat = yield* service.generate({ ...reference, locale: "zh" });
        assert.equal(zhRepeat.started, false);
        assert.equal(zhRepeat.plan?.locale, "zh");

        // Switching to a different locale triggers a fresh run for that locale.
        const jaStart = yield* service.generate({ ...reference, locale: "ja" });
        assert.equal(jaStart.started, true);
        yield* Deferred.await(secondStored);

        const jaCached = yield* service.get(reference);
        assert.equal(jaCached.plan?.locale, "ja");
        assert.equal(jaCached.plan?.groups[0]?.title, "コア契約とサービス");
        assert.deepEqual(yield* Ref.get(capturedLocales), ["zh", "ja"]);
      }).pipe(Effect.provide(testLayer));
    }),
);

it.effect(
  "annotates a single file on demand, caches by patchHash across headSha bumps, and regenerates on locale change or force",
  () =>
    Effect.gen(function* () {
      const headShaRef = yield* Ref.make("sha-a");
      const capturedInputs = yield* Ref.make<
        ReadonlyArray<TextGeneration.PullRequestFileAnnotationsGenerationInput>
      >([]);
      const gate = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      const callCount = yield* Ref.make(0);

      yield* Effect.gen(function* () {
        const intentionsRepo = yield* PullRequestIntentions.PullRequestIntentionRepository;
        const service = yield* PullRequestIntentionService.PullRequestIntentionService;

        // Seed a stored intention plan so annotateFile passes groupContext into the prompt.
        yield* intentionsRepo.put(
          { host: "github.com", repository: "external/other-repo", number: 42 },
          {
            headSha: "sha-a",
            generatedAt: "2026-12-15T00:00:00.000Z",
            source: "fast",
            locale: "zh",
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-mini" },
            groups: [
              {
                id: "server-core",
                title: "服务端核心",
                summary: "新增服务端实现。",
                kind: "core",
                attention: null,
                files: [{ path: "apps/server/src/b.ts", note: "导出常量 b" }],
                alsoTouches: [],
              },
            ],
          },
        );

        // Two concurrent calls for the same file must share one LLM invocation.
        const fiber1 = yield* Effect.forkChild(
          service.annotateFile({ ...reference, path: "apps/server/src/b.ts", locale: "zh" }),
        );
        yield* Deferred.await(started);
        const fiber2 = yield* Effect.forkChild(
          service.annotateFile({ ...reference, path: "apps/server/src/b.ts", locale: "zh" }),
        );
        yield* Deferred.succeed(gate, undefined);

        const [first, second] = yield* Effect.all([Fiber.join(fiber1), Fiber.join(fiber2)]);
        assert.equal(first.cached, false);
        assert.equal(second.cached, true);
        assert.equal(yield* Ref.get(callCount), 1);
        // Hallucinated line 999 must be dropped while valid line 1 is kept.
        assert.deepEqual(first.file.annotations, [
          {
            side: "new",
            line: 1,
            kind: "why",
            title: "核心常量定义",
            body: "供下游模块消费。",
          },
        ]);
        assert.equal(first.file.locale, "zh");
        assert.equal(first.file.mode, "diff-only");

        const listed = yield* service.getFileAnnotations(reference);
        assert.equal(listed.files.length, 1);
        assert.equal(listed.files[0]?.path, "apps/server/src/b.ts");

        // Moving headSha without changing this file's patch reuses the cached annotation set.
        yield* Ref.set(headShaRef, "sha-b");
        const cachedHit = yield* service.annotateFile({
          ...reference,
          path: "apps/server/src/b.ts",
          locale: "zh",
        });
        assert.equal(cachedHit.cached, true);
        assert.equal(yield* Ref.get(callCount), 1);

        // Switching locale or forcing regeneration invokes the model again and updates storage.
        const localeRefresh = yield* service.annotateFile({
          ...reference,
          path: "apps/server/src/b.ts",
          locale: "en",
        });
        assert.equal(localeRefresh.cached, false);
        assert.equal(localeRefresh.file.locale, "en");
        assert.equal(localeRefresh.file.headSha, "sha-b");
        assert.equal(yield* Ref.get(callCount), 2);

        const forced = yield* service.annotateFile({
          ...reference,
          path: "apps/server/src/b.ts",
          locale: "en",
          force: true,
        });
        assert.equal(forced.cached, false);
        assert.equal(yield* Ref.get(callCount), 3);

        const inputs = yield* Ref.get(capturedInputs);
        assert.deepEqual(inputs[0]?.groupContext, {
          title: "服务端核心",
          summary: "新增服务端实现。",
          fileNote: "导出常量 b",
        });
        assert.isUndefined(inputs[0]?.projectCwd);
      }).pipe(
        Effect.provide(
          makeTestLayer({
            headShaRef,
            generateIntentions: () => Effect.succeed({ groups: [] }),
            generateFileAnnotations: (input) =>
              Ref.modify(callCount, (n) => [n + 1, n + 1] as const).pipe(
                Effect.tap(() => Ref.update(capturedInputs, (list) => [...list, input])),
                Effect.flatMap((call) =>
                  call === 1
                    ? Deferred.succeed(started, undefined).pipe(
                        Effect.andThen(Deferred.await(gate)),
                        Effect.as({
                          annotations: [
                            {
                              side: "new" as const,
                              line: 1,
                              kind: "why" as const,
                              title: "核心常量定义",
                              body: "供下游模块消费。",
                            },
                            {
                              side: "new" as const,
                              line: 999,
                              kind: "risk" as const,
                              title: "Hallucinated",
                              body: "Outside diff.",
                            },
                          ],
                        }),
                      )
                    : Effect.succeed({
                        annotations: [
                          {
                            side: "new" as const,
                            line: 1,
                            kind: "why" as const,
                            title: "Core constant export",
                            body: "Consumed by downstream callers.",
                          },
                        ],
                      }),
                ),
              ),
          }),
        ),
      );
    }),
);

it.effect(
  "checks out the PR head into a temporary worktree for codebase investigation when the local repo matches and cleans up afterward",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const gitDriver = yield* GitVcsDriver.GitVcsDriver;
        const runGit = (cwd: string, args: ReadonlyArray<string>) =>
          gitDriver
            .execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 })
            .pipe(Effect.map((result) => result.stdout.trim()));

        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-annotate-checkout-" });
        const remote = `${root}/remote`;
        const workspace = `${root}/workspace`;
        yield* fs.makeDirectory(remote);
        yield* runGit(remote, ["init", "--quiet", "--initial-branch=main"]);
        yield* runGit(remote, ["config", "user.email", "test@example.com"]);
        yield* runGit(remote, ["config", "user.name", "Test"]);
        yield* fs.writeFileString(`${remote}/README.md`, "base\n");
        yield* runGit(remote, ["add", "README.md"]);
        yield* runGit(remote, ["commit", "--quiet", "-m", "base"]);
        yield* runGit(remote, ["checkout", "--quiet", "-b", "feat/annotate"]);
        yield* fs.makeDirectory(`${remote}/src`, { recursive: true });
        yield* fs.writeFileString(
          `${remote}/src/service.ts`,
          "export function compute() {\n  return 42;\n}\n",
        );
        yield* fs.writeFileString(
          `${remote}/src/caller.ts`,
          'import { compute } from "./service";\nexport const answer = compute();\n',
        );
        yield* runGit(remote, ["add", "src/service.ts", "src/caller.ts"]);
        yield* runGit(remote, ["commit", "--quiet", "-m", "feat: add compute"]);
        const headSha = yield* runGit(remote, ["rev-parse", "HEAD"]);
        yield* runGit(remote, ["checkout", "--quiet", "main"]);
        yield* runGit(root, ["clone", "--quiet", remote, workspace]);

        const patch = [
          "diff --git a/src/service.ts b/src/service.ts",
          "new file mode 100644",
          "--- /dev/null",
          "+++ b/src/service.ts",
          "@@ -0,0 +1,3 @@",
          "+export function compute() {",
          "+  return 42;",
          "+}",
          "diff --git a/src/caller.ts b/src/caller.ts",
          "new file mode 100644",
          "--- /dev/null",
          "+++ b/src/caller.ts",
          "@@ -0,0 +1,2 @@",
          '+import { compute } from "./service";',
          "+export const answer = compute();",
        ].join("\n");

        let capturedCwd = "";
        let capturedProjectCwd: string | undefined = undefined;
        let capturedRelatedFiles: ReadonlyArray<string> | undefined = undefined;
        let callerFileReadableDuringRun = false;

        const ownReference: PullRequestRef = {
          projectId,
          host: "github.com",
          repository: "acme/app",
          number: 99,
        };
        const sqlite = SqlitePersistence.layerMemory;
        const serviceLayer = PullRequestIntentionService.layer.pipe(
          Layer.provideMerge(PullRequestReviewGuides.layer.pipe(Layer.provide(sqlite))),
          Layer.provideMerge(PullRequestIntentions.layer.pipe(Layer.provide(sqlite))),
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(PullRequestService.PullRequestService, {
                detail: () =>
                  Effect.succeed({
                    provider: "github",
                    projectId,
                    projectTitle: "Acme App",
                    workspaceRoot: workspace,
                    repository: "acme/app",
                    number: 99,
                    title: "Add compute helper",
                    body: "Adds compute helper and caller.",
                    url: "https://github.com/acme/app/pull/99",
                    baseBranch: "main",
                    headBranch: "feat/annotate",
                    headSha,
                  } as PullRequestDetail),
                activity: () => Effect.succeed(makeActivity([])),
                diff: () => Effect.succeed({ patch, truncated: false, nextCursor: null }),
                stack: () => Effect.succeed(null),
                invalidate: () => Effect.void,
              } as unknown as PullRequestService.PullRequestService["Service"]),
              Layer.succeed(ProjectService.ProjectService, {
                getShell: () =>
                  Effect.succeedSome({
                    id: projectId,
                    workspaceRoot: workspace,
                    repositoryIdentity: {
                      canonicalKey: "github.com/acme/app",
                      locator: {
                        source: "git-remote" as const,
                        remoteName: "origin",
                        remoteUrl: remote,
                      },
                      provider: "github",
                      displayName: "acme/app",
                      owner: "acme",
                      name: "app",
                    },
                  }),
              } as unknown as ProjectService.ProjectService["Service"]),
              ServerSettings.layerTest({ reviewGuidesEnabled: false }),
              Layer.succeed(ProviderRegistry.ProviderRegistry, {
                getProviders: Effect.succeed([]),
              } as unknown as ProviderRegistry.ProviderRegistry["Service"]),
              Layer.succeed(
                TextGeneration.TextGeneration,
                TextGeneration.TextGeneration.of({
                  generateCommitMessage: () => Effect.die("unused"),
                  generatePrContent: () => Effect.die("unused"),
                  generateBranchName: () => Effect.die("unused"),
                  generateThreadTitle: () => Effect.die("unused"),
                  generateReviewGuide: () => Effect.die("unused"),
                  generateTranscriptionPostProcessing: () => Effect.die("unused"),
                  generatePullRequestIntentions: () => Effect.die("unused"),
                  generatePullRequestFileAnnotations: (input) =>
                    Effect.gen(function* () {
                      capturedCwd = input.cwd;
                      capturedProjectCwd = input.projectCwd;
                      capturedRelatedFiles = input.relatedPrFiles;
                      callerFileReadableDuringRun = yield* fs
                        .exists(`${input.cwd}/src/caller.ts`)
                        .pipe(Effect.orElseSucceed(() => false));
                      return {
                        mode: "investigated" as const,
                        annotations: [
                          {
                            side: "new" as const,
                            line: 2,
                            kind: "flow" as const,
                            title: "Called from src/caller.ts",
                            body: "Verified caller reads this constant directly.",
                          },
                        ],
                      };
                    }),
                }),
              ),
              ServerConfig.layerTest(root, { prefix: "t3-annotate-config-" }),
              Layer.succeed(GitVcsDriver.GitVcsDriver, gitDriver),
              NodeCrypto.layer,
            ),
          ),
        );

        const result = yield* Effect.gen(function* () {
          const service = yield* PullRequestIntentionService.PullRequestIntentionService;
          return yield* service.annotateFile({ ...ownReference, path: "src/service.ts" });
        }).pipe(Effect.provide(serviceLayer));

        assert.equal(result.cached, false);
        assert.equal(result.file.mode, "investigated");
        assert.notEqual(capturedCwd, workspace);
        assert.equal(capturedProjectCwd, workspace);
        assert.isTrue(callerFileReadableDuringRun);
        assert.deepEqual(capturedRelatedFiles, ["src/caller.ts"]);
        // Temporary worktree must be removed once annotation completes.
        assert.isFalse(yield* fs.exists(capturedCwd));
      }).pipe(
        Effect.provide(
          GitVcsDriver.layer.pipe(
            Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-annotate-git-" })),
            Layer.provideMerge(VcsProcess.layer),
            Layer.provideMerge(NodeServices.layer),
            Layer.provideMerge(NodeCrypto.layer),
          ),
        ),
      ),
    ),
);
