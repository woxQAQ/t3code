import { ASSISTANT_CITATION_MAX_COMMENT_LENGTH, type AssistantCitation } from "@t3tools/contracts";
import { use, type Ref, type RefObject } from "react";

import { ComposerContextActionsContext } from "../composerContextActions";
import {
  SelectionCommentEditor,
  type SelectionCommentEditorHandle,
  type SelectionCommentSpeechTarget,
} from "./SelectionCommentEditor";

/** Lets the popover settle the editor's draft when the popover itself is dismissed. */
export type AssistantCitationCommentEditorHandle = SelectionCommentEditorHandle;

export type AssistantCitationSpeechTarget = SelectionCommentSpeechTarget;

export function AssistantCitationCommentEditor({
  citation,
  inputRef,
  speechTarget,
  onSubmit,
  onSubmitAndSend,
  onCancel,
  onDraftChange,
  onVoiceSetupOpenChange,
  editorRef,
}: {
  citation: AssistantCitation;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  speechTarget?: AssistantCitationSpeechTarget | undefined;
  onSubmit: (comment: string) => boolean;
  onSubmitAndSend?: (comment: string) => boolean;
  onCancel: () => void;
  onDraftChange?: (comment: string) => void;
  onVoiceSetupOpenChange?: (open: boolean) => void;
  editorRef?: Ref<AssistantCitationCommentEditorHandle>;
}) {
  const { environmentId, projectId } = use(ComposerContextActionsContext);
  const resolvedSpeechTarget: AssistantCitationSpeechTarget = speechTarget ?? {
    ownerKey: JSON.stringify([
      "citation",
      environmentId,
      citation.threadId,
      citation.messageId,
      citation.start,
      citation.end,
    ]),
  };

  return (
    <SelectionCommentEditor
      environmentId={environmentId ?? citation.environmentId}
      projectId={projectId}
      initialComment={citation.comment ?? ""}
      maxLength={ASSISTANT_CITATION_MAX_COMMENT_LENGTH}
      dataAttribute="citation"
      {...(inputRef ? { inputRef } : {})}
      speechTarget={resolvedSpeechTarget}
      onSubmit={onSubmit}
      onSubmitAndSend={onSubmitAndSend}
      onCancel={onCancel}
      onDraftChange={onDraftChange}
      onVoiceSetupOpenChange={onVoiceSetupOpenChange}
      {...(editorRef ? { editorRef } : {})}
    />
  );
}
