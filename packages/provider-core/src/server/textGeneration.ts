import type {
  BranchNamingOptions,
  ChatAttachment,
  ModelSelection,
  ProjectId,
  PullRequestDiffAnnotationKind,
  PullRequestDiffAnnotationSide,
  PullRequestIntentionGroupKind,
  PullRequestReviewGuide,
  PullRequestReviewGuideAttention,
  TextGenerationError,
} from "@t3tools/contracts";
import type * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";

import type { TextGenerationPolicy } from "./textGenerationPolicy.ts";
import type { ChangeProducer, ThreadTitleForkSource } from "./textGenerationPrompts.ts";

export interface CommitMessageGenerationInput {
  cwd: string;
  branch: string | null;
  stagedSummary: string;
  stagedPatch: string;
  includeBranch?: boolean;
  policy?: TextGenerationPolicy | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface CommitMessageGenerationResult {
  subject: string;
  body: string;
  branch?: string | undefined;
}

export interface PrContentGenerationInput {
  cwd: string;
  baseBranch: string;
  headBranch: string;
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
  changeRequestTemplate?: string | undefined;
  threadContext?: string | undefined;
  producedBy?: ReadonlyArray<ChangeProducer> | undefined;
  policy?: TextGenerationPolicy | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface PrContentGenerationResult {
  title: string;
  body: string;
}

export interface BranchNameGenerationInput {
  naming?: BranchNamingOptions | undefined;
  cwd: string;
  message: string;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
  /** How long to wait for the model's answer once the provider is ready, not for it to start. */
  responseTimeout?: `${number} ${Duration.Unit}` | undefined;
}

export interface BranchNameGenerationResult {
  branch: string;
}

export interface ThreadTitleGenerationInput {
  linkedContext?: string | undefined;
  cwd: string;
  message: string;
  projectTitle?: string | undefined;
  previousTitle?: string | undefined;
  forkSource?: ThreadTitleForkSource | undefined;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  instructions?: string | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface ThreadTitleGenerationResult {
  title: string;
  needsRefinement?: boolean | undefined;
}

export interface ReviewGuideStackLayer {
  readonly number: number;
  readonly title: string | null;
  readonly headSha: string | null;
  readonly state: "open" | "closed" | "merged";
}

export interface ReviewGuideGenerationInput {
  /** A scratch checkout of the pull request's head. */
  cwd: string;
  /** The project folder the checkout was made from; the user's own relative paths resolve here. */
  projectCwd: string;
  number: number;
  title: string;
  description: string;
  baseBranch: string;
  baseCommit: string;
  settledReview: string;
  instructions?: string | undefined;
  stack?: ReadonlyArray<ReviewGuideStackLayer> | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export type ReviewGuideGenerationResult = Omit<
  PullRequestReviewGuide,
  "headSha" | "generatedAt" | "modelSelection"
>;

export interface PullRequestIntentionFileInput {
  readonly path: string;
  readonly previousPath?: string | null | undefined;
  readonly status: "added" | "modified" | "deleted" | "renamed";
  readonly additions: number;
  readonly deletions: number;
  readonly changedSincePreviousPlan?: boolean | undefined;
}

export interface PullRequestIntentionPreviousGroup {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly kind: PullRequestIntentionGroupKind;
  readonly files: ReadonlyArray<string>;
}

export interface TextGenerationProgress {
  readonly stage: "thinking" | "writing";
  readonly chars: number;
}

export interface PullRequestIntentionsGenerationInput {
  cwd: string;
  number: number;
  title: string;
  description: string;
  baseBranch: string;
  headBranch: string;
  commits: ReadonlyArray<{ readonly oid: string; readonly messageHeadline: string }>;
  files: ReadonlyArray<PullRequestIntentionFileInput>;
  diffPatch: string;
  stack?: ReadonlyArray<ReviewGuideStackLayer> | undefined;
  previousPlan?:
    | {
        readonly headSha: string;
        readonly groups: ReadonlyArray<PullRequestIntentionPreviousGroup>;
      }
    | undefined;
  instructions?: string | undefined;
  locale?: string | undefined;
  onProgress?: ((progress: TextGenerationProgress) => void) | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface PullRequestIntentionsGenerationGroup {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly kind: PullRequestIntentionGroupKind;
  readonly attention: PullRequestReviewGuideAttention | null;
  readonly files: ReadonlyArray<{ readonly path: string; readonly note: string }>;
  readonly alsoTouches: ReadonlyArray<{
    readonly path: string;
    readonly line: number | null;
    readonly note: string;
  }>;
}

export interface PullRequestIntentionsGenerationResult {
  readonly groups: ReadonlyArray<PullRequestIntentionsGenerationGroup>;
}

export interface PullRequestFileAnnotationsGenerationInput {
  cwd: string;
  /** Present when cwd is a verified read-only checkout of the PR head commit; enables read-only codebase tools. */
  projectCwd?: string | undefined;
  number: number;
  title: string;
  description: string;
  path: string;
  previousPath?: string | null | undefined;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  numberedDiff: string;
  relatedPrFiles?: ReadonlyArray<string> | undefined;
  groupContext?:
    | {
        readonly title: string;
        readonly summary: string;
        readonly fileNote?: string | undefined;
      }
    | undefined;
  instructions?: string | undefined;
  locale?: string | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface PullRequestFileAnnotationsGenerationItem {
  readonly side: PullRequestDiffAnnotationSide;
  readonly line: number;
  readonly kind: PullRequestDiffAnnotationKind;
  readonly title: string;
  readonly body: string;
}

export interface PullRequestFileAnnotationsGenerationResult {
  readonly annotations: ReadonlyArray<PullRequestFileAnnotationsGenerationItem>;
  readonly mode?: "investigated" | "diff-only" | undefined;
}

export interface TranscriptionPostProcessingInput {
  cwd: string;
  prompt: string;
  modelSelection: ModelSelection;
}

export interface TranscriptionPostProcessingResult {
  transcription: string;
}

export interface ProviderTextGeneration {
  readonly generateTranscriptionPostProcessing: (
    input: TranscriptionPostProcessingInput,
  ) => Effect.Effect<TranscriptionPostProcessingResult, TextGenerationError>;

  readonly generateCommitMessage: (
    input: CommitMessageGenerationInput,
  ) => Effect.Effect<CommitMessageGenerationResult, TextGenerationError>;

  readonly generatePrContent: (
    input: PrContentGenerationInput,
  ) => Effect.Effect<PrContentGenerationResult, TextGenerationError>;

  readonly generateBranchName: (
    input: BranchNameGenerationInput,
  ) => Effect.Effect<BranchNameGenerationResult, TextGenerationError>;

  readonly generateThreadTitle: (
    input: ThreadTitleGenerationInput,
  ) => Effect.Effect<ThreadTitleGenerationResult, TextGenerationError>;

  readonly generateReviewGuide: (
    input: ReviewGuideGenerationInput,
  ) => Effect.Effect<ReviewGuideGenerationResult, TextGenerationError>;

  readonly generatePullRequestIntentions: (
    input: PullRequestIntentionsGenerationInput,
  ) => Effect.Effect<PullRequestIntentionsGenerationResult, TextGenerationError>;

  readonly generatePullRequestFileAnnotations: (
    input: PullRequestFileAnnotationsGenerationInput,
  ) => Effect.Effect<PullRequestFileAnnotationsGenerationResult, TextGenerationError>;
}
