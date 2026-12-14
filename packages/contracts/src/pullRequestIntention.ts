import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { PullRequestRef } from "./pullRequest.ts";
import { PullRequestReviewGuideAttention } from "./pullRequestReviewGuide.ts";

export const PullRequestIntentionGroupKind = Schema.Literals(["core", "supporting", "mechanical"]);
export type PullRequestIntentionGroupKind = typeof PullRequestIntentionGroupKind.Type;

export const PullRequestIntentionRunPhase = Schema.Literals([
  "reading-diff",
  "grouping",
  "finalizing",
]);
export type PullRequestIntentionRunPhase = typeof PullRequestIntentionRunPhase.Type;

export const PullRequestIntentionStreamStage = Schema.Literals(["thinking", "writing"]);
export type PullRequestIntentionStreamStage = typeof PullRequestIntentionStreamStage.Type;

export const PullRequestIntentionRun = Schema.Union([
  Schema.TaggedStruct("Running", {
    headSha: TrimmedNonEmptyString,
    startedAt: IsoDateTime,
    phase: Schema.optionalKey(PullRequestIntentionRunPhase),
    incremental: Schema.optionalKey(Schema.Boolean),
    fileCount: Schema.optionalKey(PositiveInt),
    modelSelection: Schema.optionalKey(ModelSelection),
    streamStage: Schema.optionalKey(PullRequestIntentionStreamStage),
    streamChars: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.TaggedStruct("Failed", {
    headSha: TrimmedNonEmptyString,
    failedAt: IsoDateTime,
    detail: TrimmedNonEmptyString,
    modelSelection: Schema.optionalKey(ModelSelection),
  }),
]);
export type PullRequestIntentionRun = typeof PullRequestIntentionRun.Type;

export const PullRequestIntentionFile = Schema.Struct({
  path: Schema.NonEmptyString,
  note: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PullRequestIntentionFile = typeof PullRequestIntentionFile.Type;

export const PullRequestIntentionTouch = Schema.Struct({
  path: Schema.NonEmptyString,
  line: Schema.optionalKey(PositiveInt),
  note: Schema.optionalKey(TrimmedNonEmptyString),
});
export type PullRequestIntentionTouch = typeof PullRequestIntentionTouch.Type;

export const PullRequestIntentionGroup = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  summary: Schema.String,
  kind: PullRequestIntentionGroupKind,
  attention: Schema.NullOr(PullRequestReviewGuideAttention),
  files: Schema.Array(PullRequestIntentionFile),
  alsoTouches: Schema.Array(PullRequestIntentionTouch),
});
export type PullRequestIntentionGroup = typeof PullRequestIntentionGroup.Type;

export const PullRequestIntentionPlanSource = Schema.Literals(["guide", "fast"]);
export type PullRequestIntentionPlanSource = typeof PullRequestIntentionPlanSource.Type;

export const PullRequestIntentionPlan = Schema.Struct({
  headSha: TrimmedNonEmptyString,
  generatedAt: IsoDateTime,
  source: PullRequestIntentionPlanSource,
  modelSelection: ModelSelection,
  groups: Schema.Array(PullRequestIntentionGroup),
});
export type PullRequestIntentionPlan = typeof PullRequestIntentionPlan.Type;

export const PullRequestIntentionResult = Schema.Struct({
  plan: Schema.NullOr(PullRequestIntentionPlan),
  run: Schema.NullOr(PullRequestIntentionRun),
  currentHeadSha: Schema.NullOr(TrimmedNonEmptyString),
});
export type PullRequestIntentionResult = typeof PullRequestIntentionResult.Type;

export const GeneratePullRequestIntentionsInput = Schema.Struct({
  ...PullRequestRef.fields,
  force: Schema.optionalKey(Schema.Boolean),
});
export type GeneratePullRequestIntentionsInput = typeof GeneratePullRequestIntentionsInput.Type;

export const GeneratePullRequestIntentionsResult = Schema.Struct({
  ...PullRequestIntentionResult.fields,
  started: Schema.Boolean,
});
export type GeneratePullRequestIntentionsResult = typeof GeneratePullRequestIntentionsResult.Type;
