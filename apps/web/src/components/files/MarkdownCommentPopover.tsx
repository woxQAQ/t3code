import { COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  SelectionCommentEditor,
  type SelectionCommentEditorHandle,
} from "~/components/chat/SelectionCommentEditor";
import { Popover, PopoverPopup } from "~/components/ui/popover";
import { registerCommentHighlightRange } from "~/lib/commentHighlight";
import { useOwnerWindow } from "~/lib/ownerWindow";

import type {
  MarkdownCommentingTarget,
  MarkdownCommentSourceAnchor,
} from "./MarkdownSelectionCommentLayer";

function observeMarkdownCommentSource({
  anchor,
  onUnavailable,
}: {
  anchor: MarkdownCommentSourceAnchor;
  onUnavailable: () => void;
}): () => void {
  const { source, range, viewport } = anchor;
  const isRangeValid = () =>
    source.isConnected &&
    viewport.contains(source) &&
    !range.collapsed &&
    source.contains(range.startContainer) &&
    source.contains(range.endContainer);
  const isRangeInView = () => {
    const rects = range.getClientRects();
    const rect = rects.item(rects.length - 1) ?? range.getBoundingClientRect();
    const bounds = viewport.getBoundingClientRect();
    return bounds.height <= 0 || (rect.bottom > bounds.top && rect.top < bounds.bottom);
  };
  let stopped = false;
  let releaseHighlight: (() => void) | null = null;
  const check = () => {
    if (stopped || (isRangeValid() && isRangeInView())) return;
    dispose();
    onUnavailable();
  };
  const observer = new MutationObserver(check);
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    viewport.removeEventListener("scroll", check, { capture: true });
    observer.disconnect();
    releaseHighlight?.();
    releaseHighlight = null;
  };
  if (!isRangeValid() || !isRangeInView()) {
    onUnavailable();
    return dispose;
  }
  releaseHighlight = registerCommentHighlightRange(source.ownerDocument, range);
  observer.observe(viewport, { childList: true, subtree: true, characterData: true });
  viewport.addEventListener("scroll", check, { capture: true, passive: true });
  return dispose;
}

export function MarkdownCommentPopover({
  commenting,
  relativePath,
  draftId,
  sourceAnchor,
  onSave,
  onSaveAndSend,
  onClose,
}: {
  readonly commenting: MarkdownCommentingTarget;
  readonly relativePath: string;
  readonly draftId: string;
  readonly sourceAnchor?: MarkdownCommentSourceAnchor | undefined;
  readonly onSave: (comment: string) => boolean;
  readonly onSaveAndSend?: ((comment: string) => boolean) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const draftCommentRef = useRef<string | null>(null);
  const editorRef = useRef<SelectionCommentEditorHandle>(null);
  const [voiceSetupOpen, setVoiceSetupOpen] = useState(false);
  const [unavailableSourceAnchor, setUnavailableSourceAnchor] =
    useState<MarkdownCommentSourceAnchor | null>(null);
  const activeSourceAnchor = sourceAnchor === unavailableSourceAnchor ? undefined : sourceAnchor;

  const markSourceUnavailable = useEffectEvent(() => {
    if (sourceAnchor) setUnavailableSourceAnchor(sourceAnchor);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- highlights the selected Markdown text and falls back if the source unmounts or scrolls out of view
  useEffect(() => {
    if (!sourceAnchor || sourceAnchor === unavailableSourceAnchor) return;
    return observeMarkdownCommentSource({
      anchor: sourceAnchor,
      onUnavailable: markSourceUnavailable,
    });
  }, [sourceAnchor, unavailableSourceAnchor]);

  const settleDraft = (): boolean => {
    const draft = draftCommentRef.current;
    if (draft === null || draft.trim().length === 0) return true;
    if (draft.length > COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS) return false;
    return onSave(draft);
  };

  const settleDraftOnClose = (reason: string): boolean => {
    if (reason === "escape-key") {
      if (editorRef.current?.confirmDiscard()) return false;
      editorRef.current?.cancelDictation();
      return true;
    }
    const finishing = editorRef.current?.finish((comment) => {
      draftCommentRef.current = comment;
      if (settleDraft()) onClose();
    });
    return !finishing && settleDraft();
  };

  const popupAnchor = activeSourceAnchor
    ? {
        contextElement: activeSourceAnchor.source,
        getBoundingClientRect: () => {
          const rects = activeSourceAnchor.range.getClientRects();
          const rect =
            rects.item(rects.length - 1) ?? activeSourceAnchor.range.getBoundingClientRect();
          const bounds = activeSourceAnchor.viewport.getBoundingClientRect();
          const left = Math.min(Math.max(rect.left, bounds.left), bounds.right);
          const right = Math.max(Math.min(rect.right, bounds.right), left);
          return new DOMRect(left, rect.top, right - left, rect.height);
        },
      }
    : sourceAnchor?.viewport
      ? {
          contextElement: sourceAnchor.viewport,
          getBoundingClientRect: () => {
            const bounds = sourceAnchor.viewport.getBoundingClientRect();
            return new DOMRect(bounds.right - 16, bounds.bottom - 16, 0, 0);
          },
        }
      : undefined;

  return (
    <Popover
      open={!voiceSetupOpen}
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        if (!settleDraftOnClose(eventDetails.reason)) {
          eventDetails.cancel();
          return;
        }
        onClose();
      }}
    >
      <PopoverPopup
        keepMounted
        ref={popupRef}
        side={activeSourceAnchor ? "bottom" : "top"}
        align={activeSourceAnchor ? "start" : "end"}
        anchor={popupAnchor}
        width="md"
        padding="compact"
        data-markdown-comment-draft=""
        aria-label={gt`Comment on selection`}
        initialFocus={() => {
          const input = commentInputRef.current;
          if (input) {
            input.focus({ preventScroll: true });
            input.setSelectionRange(input.value.length, input.value.length);
            input.scrollTop = input.scrollHeight;
          }
          return false;
        }}
        finalFocus={
          sourceAnchor?.viewport
            ? () => {
                const activeElement = view.document.activeElement;
                if (
                  activeElement === view.document.body ||
                  (activeElement !== null && popupRef.current?.contains(activeElement))
                ) {
                  sourceAnchor.viewport.focus({ preventScroll: true });
                }
                return false;
              }
            : undefined
        }
        onPointerDown={(event) => event.stopPropagation()}
      >
        <SelectionCommentEditor
          environmentId={commenting.environmentId}
          projectId={commenting.projectId}
          maxLength={COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS}
          dataAttribute="markdown"
          inputRef={commentInputRef}
          editorRef={editorRef}
          speechTarget={{
            ownerKey: JSON.stringify([
              "markdown-comment",
              commenting.environmentId,
              commenting.composerDraftTarget,
              relativePath,
              draftId,
            ]),
          }}
          onVoiceSetupOpenChange={setVoiceSetupOpen}
          onDraftChange={(comment) => {
            draftCommentRef.current = comment;
          }}
          onSubmit={(comment) => {
            if (!onSave(comment)) return false;
            onClose();
            return true;
          }}
          {...(onSaveAndSend
            ? {
                onSubmitAndSend: (comment: string) => {
                  if (!onSaveAndSend(comment)) return false;
                  onClose();
                  return true;
                },
              }
            : {})}
          onCancel={onClose}
        />
      </PopoverPopup>
    </Popover>
  );
}
