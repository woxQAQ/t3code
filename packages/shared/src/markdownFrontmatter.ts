const LEADING_FRONTMATTER =
  /^\uFEFF?---[ \t]*(?:\r\n|\r|\n)(?:[\s\S]*?(?:\r\n|\r|\n))??(?:---|\.\.\.)[ \t]*(?=\r\n|\r|\n|$)/;

/**
 * Blanks a leading YAML frontmatter block so rendered previews skip it instead
 * of showing a rule and a setext heading. Masked characters become spaces and
 * line breaks stay, so source offsets (task checkbox edits) stay valid.
 */
export function maskMarkdownFrontmatter(markdown: string): string {
  return markdown.replace(LEADING_FRONTMATTER, (block) =>
    block.replace(/[^\r\n]+/g, (run) => " ".repeat(run.length)),
  );
}

/** Splits a leading YAML frontmatter block from the document body, if present. */
export function splitMarkdownFrontmatter(markdown: string): {
  readonly frontmatter: string | null;
  readonly body: string;
} {
  const match = LEADING_FRONTMATTER.exec(markdown);
  if (!match) return { frontmatter: null, body: markdown };
  const frontmatter = match[0].replace(/^\uFEFF/, "");
  const body = markdown.slice(match[0].length);
  return { frontmatter, body };
}
