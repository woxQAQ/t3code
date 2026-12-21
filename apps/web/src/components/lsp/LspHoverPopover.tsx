import { getFiletypeFromFileName } from "@pierre/diffs";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, ListTreeIcon } from "lucide-react";
import { Suspense, use, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useOpenInSystemBrowser } from "~/browser/useOpenInSystemBrowser";
import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { Button } from "~/components/ui/button";
import { usePortalContainer } from "~/components/ui/portal-container";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { useDiffThemeName, type DiffThemeName } from "~/lib/diffRendering";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { parseHoverMarkdown, type HoverBlockNode, type HoverInlineNode } from "./lspHoverMarkdown";

const MAX_POPOVER_WIDTH = 620;
const ESTIMATED_POPOVER_HEIGHT = 240;
const VIEWPORT_PADDING = 12;

interface HighlightedToken {
  readonly content: string;
  readonly offset: number;
  readonly color?: string;
  readonly fontStyle?: number;
}

interface TokenizedLine {
  readonly key: string;
  readonly tokens: ReadonlyArray<HighlightedToken>;
}

function tokenizeCodeBlock(
  highlighter: Awaited<ReturnType<typeof getSyntaxHighlighterPromise>>,
  code: string,
  language: string,
  theme: DiffThemeName,
): ReadonlyArray<TokenizedLine> | null {
  try {
    const rawLines = highlighter.codeToTokens(code, { lang: language, theme }).tokens;
    let offset = 0;
    return rawLines.map((tokens) => {
      const key = `${offset}:${tokens.length}`;
      offset += tokens.reduce((acc, token) => acc + token.content.length, 0) + 1;
      return { key, tokens };
    });
  } catch {
    return null;
  }
}

function PlainHoverCode({ content }: { readonly content: string }) {
  return (
    <pre className="overflow-x-auto whitespace-pre font-mono text-xs leading-relaxed text-foreground [tab-size:4]">
      {content}
    </pre>
  );
}

function HighlightedHoverCodeInner({
  content,
  language,
  theme,
}: {
  readonly content: string;
  readonly language: string;
  readonly theme: DiffThemeName;
}) {
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const lines = tokenizeCodeBlock(highlighter, content, language, theme);
  if (!lines) {
    return <PlainHoverCode content={content} />;
  }

  return (
    <pre className="overflow-x-auto whitespace-pre font-mono text-xs leading-relaxed text-foreground [tab-size:4]">
      {lines.map((line, lineIdx) => (
        <span key={line.key} className="block min-h-[1lh]">
          {line.tokens.length === 0
            ? "\n"
            : line.tokens.map((token) => {
                const fontStyle = token.fontStyle ?? 0;
                const italic = (fontStyle & 1) === 1;
                const bold = (fontStyle & 2) === 2;
                const underline = (fontStyle & 4) === 4;
                return (
                  <span
                    key={`${token.offset}:${token.content.length}`}
                    style={
                      token.color || italic || bold || underline
                        ? {
                            color: token.color,
                            fontStyle: italic ? "italic" : undefined,
                            fontWeight: bold ? 600 : undefined,
                            textDecoration: underline ? "underline" : undefined,
                          }
                        : undefined
                    }
                  >
                    {token.content}
                  </span>
                );
              })}
          {lineIdx < lines.length - 1 ? "\n" : null}
        </span>
      ))}
    </pre>
  );
}

function HoverCodeBlock({
  content,
  language,
  fallbackLanguage,
}: {
  readonly content: string;
  readonly language: string | null;
  readonly fallbackLanguage: string;
}) {
  const resolvedAppearance = useRenderedAppearance();
  const theme = useDiffThemeName(resolvedAppearance);
  const resolvedLang = language ?? fallbackLanguage;
  const fallback = <PlainHoverCode content={content} />;

  if (resolvedLang === "text") {
    return fallback;
  }

  return (
    <RenderErrorBoundary fallback={fallback}>
      <Suspense fallback={fallback}>
        <HighlightedHoverCodeInner content={content} language={resolvedLang} theme={theme} />
      </Suspense>
    </RenderErrorBoundary>
  );
}

function renderInlineNodes(
  nodes: ReadonlyArray<HoverInlineNode>,
  onOpenHref: (href: string) => void,
): ReactNode {
  return nodes.map((node) => {
    switch (node.kind) {
      case "text":
        return <span key={node.id}>{node.value}</span>;
      case "code":
        return (
          <code
            key={node.id}
            className="rounded-xs bg-muted px-1 py-0.5 font-mono text-2xs text-foreground"
          >
            {node.value}
          </code>
        );
      case "strong":
        return (
          <strong key={node.id} className="font-semibold text-foreground">
            {renderInlineNodes(node.children, onOpenHref)}
          </strong>
        );
      case "em":
        return (
          <em key={node.id} className="italic">
            {renderInlineNodes(node.children, onOpenHref)}
          </em>
        );
      case "del":
        return (
          <del key={node.id} className="line-through opacity-75">
            {renderInlineNodes(node.children, onOpenHref)}
          </del>
        );
      case "link":
        return (
          <a
            key={node.id}
            href={node.href}
            rel="noreferrer noopener"
            onClick={(event) => {
              event.preventDefault();
              onOpenHref(node.href);
            }}
            className="cursor-pointer text-foreground underline decoration-muted-foreground/60 underline-offset-3 transition-colors hover:decoration-foreground"
          >
            {renderInlineNodes(node.children, onOpenHref)}
          </a>
        );
    }
  });
}

function renderHoverBlock(
  block: HoverBlockNode,
  fallbackLanguage: string,
  onOpenHref: (href: string) => void,
): ReactNode {
  switch (block.kind) {
    case "divider":
      return <hr key={block.id} className="my-2 border-border/60" />;
    case "code":
      return (
        <div key={block.id} className="py-0.5">
          <HoverCodeBlock
            content={block.content}
            language={block.language}
            fallbackLanguage={fallbackLanguage}
          />
        </div>
      );
    case "heading":
      return (
        <div key={block.id} className="text-xs font-semibold leading-relaxed text-foreground">
          {renderInlineNodes(block.children, onOpenHref)}
        </div>
      );
    case "list":
      return block.ordered ? (
        <ol
          key={block.id}
          className="list-decimal space-y-1 pl-4 text-xs leading-relaxed text-foreground/90"
        >
          {block.items.map((item) => (
            <li key={item.id}>{renderInlineNodes(item.children, onOpenHref)}</li>
          ))}
        </ol>
      ) : (
        <ul
          key={block.id}
          className="list-disc space-y-1 pl-4 text-xs leading-relaxed text-foreground/90"
        >
          {block.items.map((item) => (
            <li key={item.id}>{renderInlineNodes(item.children, onOpenHref)}</li>
          ))}
        </ul>
      );
    case "paragraph":
      return (
        <p key={block.id} className="break-words text-xs leading-relaxed text-foreground/90">
          {renderInlineNodes(block.children, onOpenHref)}
        </p>
      );
  }
}

export interface LspHoverPopoverProps {
  readonly environmentId: EnvironmentId;
  readonly relativePath: string;
  readonly markdown: string;
  readonly truncated?: boolean;
  readonly anchorRect: DOMRect;
  readonly canNavigate: boolean;
  readonly onGoToDefinition: () => void;
  readonly onFindReferences: () => void;
  readonly onMouseEnter: () => void;
  readonly onMouseLeave: () => void;
}

export function LspHoverPopover(props: LspHoverPopoverProps) {
  const gt = useGT();
  const portalContainer = usePortalContainer();
  const ownerWindow = useOwnerWindow();
  const openInSystemBrowser = useOpenInSystemBrowser(props.environmentId);
  const viewportWidth = ownerWindow.innerWidth;
  const viewportHeight = ownerWindow.innerHeight;

  const left = Math.max(
    VIEWPORT_PADDING,
    Math.min(props.anchorRect.left, viewportWidth - MAX_POPOVER_WIDTH - VIEWPORT_PADDING),
  );
  const placeAbove =
    props.anchorRect.bottom + ESTIMATED_POPOVER_HEIGHT + VIEWPORT_PADDING > viewportHeight &&
    props.anchorRect.top > ESTIMATED_POPOVER_HEIGHT / 2;
  const top = placeAbove
    ? Math.max(VIEWPORT_PADDING, props.anchorRect.top - 8)
    : Math.min(viewportHeight - VIEWPORT_PADDING, props.anchorRect.bottom + 6);

  const blocks = parseHoverMarkdown(props.markdown);
  const fallbackLanguage = getFiletypeFromFileName(props.relativePath) || "text";
  const target = portalContainer ?? ownerWindow.document.body;

  const handleOpenHref = (href: string) => {
    void openInSystemBrowser(href).catch((error) => {
      console.error("Failed to open LSP hover link", error);
    });
  };

  return createPortal(
    <div
      role="tooltip"
      data-lsp-hover-popover
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
      style={{
        left,
        top,
        transform: placeAbove ? "translateY(-100%)" : undefined,
      }}
      className="group fixed z-50 w-max max-w-[min(620px,calc(100vw-24px))] rounded-lg border border-border/80 bg-popover text-popover-foreground shadow-lg"
    >
      {props.canNavigate ? (
        <div className="pointer-events-none absolute top-1.5 right-1.5 z-10 flex items-center gap-0.5 rounded-md border border-border/70 bg-popover/95 p-0.5 opacity-0 shadow-xs transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Definition`}
                onClick={props.onGoToDefinition}
              />
            }
            label={gt`Definition`}
          >
            <ArrowUpRightIcon className="size-3.5" />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={gt`References`}
                onClick={props.onFindReferences}
              />
            }
            label={gt`References`}
          >
            <ListTreeIcon className="size-3.5" />
          </SharedTooltipTrigger>
        </div>
      ) : null}
      <div className="max-h-80 space-y-1.5 overflow-auto px-3.5 py-2.5">
        {blocks.map((block) => renderHoverBlock(block, fallbackLanguage, handleOpenHref))}
        {props.truncated ? (
          <p className="pt-1 text-2xs text-muted-foreground">
            <T>Hover content truncated.</T>
          </p>
        ) : null}
      </div>
    </div>,
    target,
  );
}
