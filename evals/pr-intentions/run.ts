#!/usr/bin/env node
import * as NodeUtil from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CodexSettings, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as CodexTextGeneration from "../../apps/server/src/textGeneration/CodexTextGeneration.ts";
import * as ServerConfig from "../../apps/server/src/config.ts";
import { PR_INTENTION_EVAL_CASES } from "./cases.ts";
import { gradePrIntentions } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    model: { type: "string" },
    out: { type: "string" },
    baseline: { type: "string" },
    case: { type: "string" },
    samples: { type: "string" },
  },
});
if (!values.model || !values.out) throw new Error("Use --model <model> --out <directory>.");
const model = values.model;
const outputDirectory = values.out;
const sampleCount = Math.max(1, Number.parseInt(values.samples ?? "3", 10) || 3);
const decodeSettings = Schema.decodeUnknownSync(CodexSettings);
const encodeReport = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const selectedCases = PR_INTENTION_EVAL_CASES.filter(
  (evalCase) => values.case === undefined || evalCase.id === values.case,
);
if (selectedCases.length === 0) {
  throw new Error(
    `Unknown --case ${values.case}. Available cases: ${PR_INTENTION_EVAL_CASES.map((c) => c.id).join(", ")}`,
  );
}

await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseline = values.baseline ? yield* fs.readFileString(values.baseline) : undefined;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pr-intentions-eval-" });
    const generation = yield* CodexTextGeneration.makeCodexTextGeneration(decodeSettings({}));
    const results = [];
    for (const evalCase of selectedCases) {
      for (let sample = 0; sample < sampleCount; sample += 1) {
        const generated = yield* generation.generatePullRequestIntentions({
          cwd,
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model },
          ...evalCase.input,
        });
        const grade = gradePrIntentions(evalCase, generated);
        results.push({
          id: evalCase.id,
          sample,
          groupCount: generated.groups.length,
          passed: grade.passed,
          reasons: grade.reasons,
          groups: generated.groups,
        });
      }
    }
    yield* fs.makeDirectory(outputDirectory, { recursive: true });
    yield* fs.writeFileString(`${outputDirectory}/results.json`, yield* encodeReport(results));
    if (baseline !== undefined) {
      yield* fs.writeFileString(`${outputDirectory}/baseline.json`, baseline);
    }
    yield* Effect.log(
      `${results.filter((row) => row.passed).length}/${results.length} passed; results in ${outputDirectory}`,
    );
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-pr-intentions-eval-state-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
    Effect.scoped,
  ),
);
