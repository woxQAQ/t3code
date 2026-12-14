import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import { decodeJsonReply, fromRunner } from "./textGenerationOperations.ts";
import { buildPullRequestIntentionsPrompt } from "./textGenerationPrompts.ts";
import { toJsonSchemaObject } from "./textGenerationUtils.ts";

const cleanupPromptSentBy = (options?: { readonly enforcesOutputSchema?: boolean }) => {
  let prompt = "";
  const textGeneration = fromRunner(
    "test",
    (request) => {
      prompt = request.prompt;
      return decodeJsonReply(request, "test", '{"transcription":"Hello world."}');
    },
    options,
  );
  return textGeneration
    .generateTranscriptionPostProcessing({
      cwd: "/",
      prompt: "Clean up the transcript.",
      modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
    })
    .pipe(
      Effect.map(() => prompt),
      Effect.runPromise,
    );
};

describe("generateTranscriptionPostProcessing", () => {
  it("asks prompt-only runners for the JSON reply they decode", async () => {
    expect(await cleanupPromptSentBy()).toContain(
      'Return only a JSON object with a single "transcription"',
    );
  });

  it("does not ask for JSON when the runner enforces the output schema", async () => {
    expect(await cleanupPromptSentBy({ enforcesOutputSchema: true })).toBe(
      "Clean up the transcript.",
    );
  });
});

describe("buildPullRequestIntentionsPrompt", () => {
  it("emits a strict JSON Schema for schema-enforcing runners while decoding lenient replies", () => {
    const { outputSchema } = buildPullRequestIntentionsPrompt({
      number: 12,
      title: "Test PR",
      description: "",
      baseBranch: "main",
      headBranch: "feat/test",
      commits: [],
      files: [{ path: "src/a.ts", status: "modified", additions: 1, deletions: 0 }],
      diffPatch: "",
    });
    const jsonSchema = toJsonSchemaObject(outputSchema) as {
      readonly additionalProperties?: boolean;
      readonly required?: ReadonlyArray<string>;
      readonly properties?: {
        readonly groups?: {
          readonly items?: {
            readonly additionalProperties?: boolean;
            readonly required?: ReadonlyArray<string>;
          };
        };
      };
    };
    expect(jsonSchema.additionalProperties).toBe(false);
    expect(jsonSchema.required).toEqual(["groups"]);
    expect(jsonSchema.properties?.groups?.items?.additionalProperties).toBe(false);
    expect(jsonSchema.properties?.groups?.items?.required).toEqual([
      "id",
      "title",
      "summary",
      "kind",
      "attention",
      "files",
      "alsoTouches",
    ]);
  });
});
