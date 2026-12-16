const COMMENT_HIGHLIGHT_NAME = "t3-assistant-citation-comment";
/** The body belongs to this window. A pop-out mirrors the main window's root attributes. */
const COMMENT_HIGHLIGHT_MARKER = "data-citation-comment-highlights";

/** Registers `range` in `doc`'s CSS highlight registry and returns an idempotent cleanup. */
export function registerCommentHighlightRange(doc: Document, range: Range): () => void {
  const view = doc.defaultView;
  const registry = view?.CSS?.highlights;
  const body = doc.body;
  let highlight: Highlight | null = null;
  let disposed = false;

  if (view?.Highlight && registry) {
    const existing = registry.get(COMMENT_HIGHLIGHT_NAME);
    highlight = existing ?? new view.Highlight();
    highlight.add(range);
    if (!existing) {
      registry.set(COMMENT_HIGHLIGHT_NAME, highlight);
      body.setAttribute(COMMENT_HIGHLIGHT_MARKER, "");
    }
  }

  return () => {
    if (disposed) return;
    disposed = true;
    if (!highlight) return;
    highlight.delete(range);
    if (highlight.size === 0 && registry?.get(COMMENT_HIGHLIGHT_NAME) === highlight) {
      registry.delete(COMMENT_HIGHLIGHT_NAME);
      body.removeAttribute(COMMENT_HIGHLIGHT_MARKER);
    }
  };
}
