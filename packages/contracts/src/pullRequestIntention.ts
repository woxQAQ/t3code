import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { PullRequestRef } from "./pullRequest.ts";
import { PullRequestReviewGuideAttention } from "./pullRequestReviewGuide.ts";

export const PullRequestIntentionGroupKind = Schema.Literals(["core", "supporting", "mechanical"]);
export type PullRequestIntentionGroupKind = typeof PullRequestIntentionGroupKind.Type;

export const PullRequestIntentionLocale = TrimmedNonEmptyString.check(
  Schema.isMaxLength(35),
  Schema.isPattern(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/),
);
export type PullRequestIntentionLocale = typeof PullRequestIntentionLocale.Type;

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
  locale: Schema.optionalKey(PullRequestIntentionLocale),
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
  locale: Schema.optionalKey(PullRequestIntentionLocale),
});
export type GeneratePullRequestIntentionsInput = typeof GeneratePullRequestIntentionsInput.Type;

export const GeneratePullRequestIntentionsResult = Schema.Struct({
  ...PullRequestIntentionResult.fields,
  started: Schema.Boolean,
});
export type GeneratePullRequestIntentionsResult = typeof GeneratePullRequestIntentionsResult.Type;

export const PullRequestDiffAnnotationKind = Schema.Literals(["why", "contract", "risk", "flow"]);
export type PullRequestDiffAnnotationKind = typeof PullRequestDiffAnnotationKind.Type;

export const PullRequestDiffAnnotationSide = Schema.Literals(["new", "old"]);
export type PullRequestDiffAnnotationSide = typeof PullRequestDiffAnnotationSide.Type;

export const PullRequestDiffAnnotation = Schema.Struct({
  side: PullRequestDiffAnnotationSide,
  line: PositiveInt,
  kind: PullRequestDiffAnnotationKind,
  title: TrimmedNonEmptyString,
  body: Schema.String,
});
export type PullRequestDiffAnnotation = typeof PullRequestDiffAnnotation.Type;

export const PullRequestFileAnnotationMode = Schema.Literals(["investigated", "diff-only"]);
export type PullRequestFileAnnotationMode = typeof PullRequestFileAnnotationMode.Type;

export const PullRequestFileAnnotationSet = Schema.Struct({
  path: Schema.NonEmptyString,
  headSha: TrimmedNonEmptyString,
  patchHash: TrimmedNonEmptyString,
  generatedAt: IsoDateTime,
  modelSelection: ModelSelection,
  locale: Schema.optionalKey(PullRequestIntentionLocale),
  mode: Schema.optionalKey(PullRequestFileAnnotationMode),
  annotations: Schema.Array(PullRequestDiffAnnotation),
});
export type PullRequestFileAnnotationSet = typeof PullRequestFileAnnotationSet.Type;

export const PullRequestFileAnnotationsResult = Schema.Struct({
  files: Schema.Array(PullRequestFileAnnotationSet),
  currentHeadSha: Schema.NullOr(TrimmedNonEmptyString),
});
export type PullRequestFileAnnotationsResult = typeof PullRequestFileAnnotationsResult.Type;

export const AnnotatePullRequestFileInput = Schema.Struct({
  ...PullRequestRef.fields,
  path: Schema.NonEmptyString,
  force: Schema.optionalKey(Schema.Boolean),
  locale: Schema.optionalKey(PullRequestIntentionLocale),
});
export type AnnotatePullRequestFileInput = typeof AnnotatePullRequestFileInput.Type;

export const AnnotatePullRequestFileResult = Schema.Struct({
  file: PullRequestFileAnnotationSet,
  cached: Schema.Boolean,
});
export type AnnotatePullRequestFileResult = typeof AnnotatePullRequestFileResult.Type;
