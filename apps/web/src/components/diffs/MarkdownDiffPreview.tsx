import type { FileDiffMetadata } from "@pierre/diffs";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { T, part, plural, useGT } from "gt-react";
import type { Element, Root, RootContent } from "hast";
import {
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  Code2Icon,
  EyeIcon,
  MessageSquareIcon,
  RotateCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import ChatMarkdown, { parseChatMarkdownHast } from "~/components/ChatMarkdown";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { useClientSettings } from "~/hooks/useSettings";
import type { DiffFileContentsPair, DiffFileContentsReader } from "~/lib/diffFileContents";
import {
  computeMarkdownDiff,
  type FrontmatterDiff,
  type MarkdownDiffBlock,
  type MarkdownDiffDocument,
} from "~/lib/markdownDiff";
import { cn } from "~/lib/utils";
import type { MarkdownExtensions } from "~/markdown/wordsHast";

export interface MarkdownDiffPullRequestMedia {
  readonly repository?: string | undefined;
  readonly repositoryUrl?: string | undefined;
  readonly rawFileUrl?:
    | ((input: {
        readonly repositoryUrl: string;
        readonly sha: string;
        readonly path: string;
      }) => string | null)
    | undefined;
  readonly baseSha?: string | undefined;
  readonly headSha?: string | undefined;
}

export interface MarkdownDiffPreviewProps {
  readonly fileDiff: FileDiffMetadata;
  readonly filePath: string;
  readonly loadContents: DiffFileContentsReader;
  readonly diffLayout: "stacked" | "split";
  readonly cwd?: string | undefined;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly workspaceMutationId?: string | null | undefined;
  readonly commentCount?: number | undefined;
  readonly onSwitchToSource: () => void;
  readonly pullRequestMedia?: MarkdownDiffPullRequestMedia | undefined;
  readonly extensions?: MarkdownExtensions | undefined;
}

const MAX_DIFF_DOC_CACHE = 40;
const diffDocCache = new Map<string, MarkdownDiffDocument>();

function joinRelativeRepoPath(baseFilePath: string, relativeTarget: string): string | null {
  const trimmed = relativeTarget.trim();
  if (
    trimmed.length === 0 ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("data:") ||
    /^[a-z][a-z\d+.-]*:/i.test(trimmed) ||
    trimmed.startsWith("//")
  ) {
    return null;
  }
  const [withoutQuery] = trimmed.split(/[?#]/, 1);
  if (!withoutQuery) return null;
  const baseSegments = withoutQuery.startsWith("/")
    ? []
    : baseFilePath.replace(/\\/g, "/").split("/").slice(0, -1);
  const parts = [...baseSegments, ...withoutQuery.replace(/^\/+/, "").split("/")];
  const resolved: string[] = [];
  for (const segment of parts) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (resolved.length === 0) return null;
      resolved.pop();
    } else {
      resolved.push(segment);
    }
  }
  return resolved.length > 0 ? resolved.join("/") : null;
}

function rewriteRelativeImagesToRawUrls(
  node: Root | RootContent,
  filePath: string,
  sha: string,
  repositoryUrl: string,
  rawFileUrl: NonNullable<MarkdownDiffPullRequestMedia["rawFileUrl"]>,
): void {
  if (node.type === "element" && node.tagName === "img") {
    const src = typeof node.properties.src === "string" ? node.properties.src : null;
    if (src !== null) {
      const repoPath = joinRelativeRepoPath(filePath, src);
      if (repoPath !== null) {
        const resolvedUrl = rawFileUrl({ repositoryUrl, sha, path: repoPath });
        if (resolvedUrl !== null) {
          node.properties.src = resolvedUrl;
        }
      }
    }
    return;
  }
  if ("children" in node) {
    for (const child of node.children) {
      rewriteRelativeImagesToRawUrls(child, filePath, sha, repositoryUrl, rawFileUrl);
    }
  }
}

function getCachedMarkdownDiff(input: {
  readonly cacheKey: string;
  readonly oldContents: string;
  readonly newContents: string;
  readonly changeType: FileDiffMetadata["type"];
  readonly filePath: string;
  readonly previousFilePath: string;
  readonly mathEnabled: boolean;
  readonly extensions: MarkdownExtensions | undefined;
  readonly pullRequestMedia: MarkdownDiffPullRequestMedia | undefined;
}): MarkdownDiffDocument {
  const existing = diffDocCache.get(input.cacheKey);
  if (existing !== undefined) {
    diffDocCache.delete(input.cacheKey);
    diffDocCache.set(input.cacheKey, existing);
    return existing;
  }

  let side: "old" | "new" = "new";
  const parseForSide = (source: string): Root => {
    const tree = parseChatMarkdownHast(source, {
      math: input.mathEnabled,
      ...(input.extensions ? { extensions: input.extensions } : {}),
    });
    const media = input.pullRequestMedia;
    if (media?.repositoryUrl && media.rawFileUrl) {
      const sha = side === "old" ? media.baseSha : media.headSha;
      const targetPath = side === "old" ? input.previousFilePath : input.filePath;
      if (sha) {
        // Clone shallowly before mutating image srcs so the shared markdownRenderer cache stays clean.
        const cloned = structuredClone(tree);
        rewriteRelativeImagesToRawUrls(
          cloned,
          targetPath,
          sha,
          media.repositoryUrl,
          media.rawFileUrl,
        );
        return cloned;
      }
    }
    return tree;
  };

  let parseCount = 0;
  const parseMarkdown = (source: string): Root => {
    // computeMarkdownDiff parses oldBody first, then newBody (except new/rename-pure which only parse new).
    if (input.changeType === "new" || input.changeType === "rename-pure") {
      side = "new";
    } else if (input.changeType === "deleted") {
      side = "old";
    } else {
      side = parseCount === 0 ? "old" : "new";
      parseCount += 1;
    }
    return parseForSide(source);
  };

  const doc = computeMarkdownDiff({
    oldContents: input.oldContents,
    newContents: input.newContents,
    changeType: input.changeType,
    parseMarkdown,
  });

  diffDocCache.set(input.cacheKey, doc);
  if (diffDocCache.size > MAX_DIFF_DOC_CACHE) {
    const oldest = diffDocCache.keys().next().value;
    if (oldest !== undefined) diffDocCache.delete(oldest);
  }
  return doc;
}

function FrontmatterDiffCard({ frontmatter }: { readonly frontmatter: FrontmatterDiff }) {
  const gt = useGT();
  return (
    <div className="mb-3 overflow-hidden rounded-md border border-border/70 bg-muted/20">
      <div className="border-b border-border/50 px-3 py-1 font-mono text-2xs font-medium text-muted-foreground">
        {frontmatter.kind === "added"
          ? gt`Frontmatter added`
          : frontmatter.kind === "deleted"
            ? gt`Frontmatter removed`
            : gt`Frontmatter changed`}
      </div>
      <pre className="overflow-x-auto py-1.5 font-mono text-2xs leading-relaxed">
        {frontmatter.lines.map((line, index) => (
          <div
            // oxlint-disable-next-line react/no-array-index-key -- diff lines are immutable for a given document
            key={index}
            className={cn(
              "px-3 whitespace-pre",
              line.kind === "added" && "bg-diff-addition/12 text-diff-addition-foreground",
              line.kind === "deleted" && "bg-diff-deletion/12 text-diff-deletion-foreground",
              line.kind === "unchanged" && "text-muted-foreground",
            )}
          >
            <span className="mr-2 inline-block w-3 select-none opacity-65">
              {line.kind === "added" ? "+" : line.kind === "deleted" ? "-" : " "}
            </span>
            {line.text}
          </div>
        ))}
      </pre>
    </div>
  );
}

function RenderedHastBlock({
  node,
  sourceText,
  cwd,
  imageBaseDir,
  threadRef,
  environmentId,
  workspaceMutationId,
  sourceControlMedia,
  sourceControlMediaRepository,
  extensions,
}: {
  readonly node: Element;
  readonly sourceText: string;
  readonly cwd: string | undefined;
  readonly imageBaseDir: string | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly environmentId: EnvironmentId | undefined;
  readonly workspaceMutationId: string | null | undefined;
  readonly sourceControlMedia: boolean;
  readonly sourceControlMediaRepository: string | undefined;
  readonly extensions: MarkdownExtensions | undefined;
}) {
  const hastTree: Root = { type: "root", children: [node] };
  return (
    <ChatMarkdown
      text={sourceText}
      hastTree={hastTree}
      cwd={cwd}
      imageBaseDir={imageBaseDir}
      threadRef={threadRef}
      environmentId={environmentId}
      workspaceMutationId={workspaceMutationId}
      sourceControlMedia={sourceControlMedia}
      sourceControlMediaRepository={sourceControlMediaRepository}
      {...(extensions ? { extensions } : {})}
    />
  );
}

function MarkdownDiffBlockView({
  block,
  wholeFileStatus,
  diffLayout,
  sourceText,
  cwd,
  imageBaseDir,
  threadRef,
  environmentId,
  workspaceMutationId,
  sourceControlMedia,
  sourceControlMediaRepository,
  extensions,
}: {
  readonly block: MarkdownDiffBlock;
  readonly wholeFileStatus: "new" | "deleted" | null;
  readonly diffLayout: "stacked" | "split";
  readonly sourceText: string;
  readonly cwd: string | undefined;
  readonly imageBaseDir: string | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly environmentId: EnvironmentId | undefined;
  readonly workspaceMutationId: string | null | undefined;
  readonly sourceControlMedia: boolean;
  readonly sourceControlMediaRepository: string | undefined;
  readonly extensions: MarkdownExtensions | undefined;
}) {
  const gt = useGT();
  const sharedProps = {
    sourceText,
    cwd,
    imageBaseDir,
    threadRef,
    environmentId,
    workspaceMutationId,
    sourceControlMedia,
    sourceControlMediaRepository,
    extensions,
  };

  if (wholeFileStatus !== null && (block.kind === "added" || block.kind === "deleted")) {
    return (
      <div className="py-0.5">
        <RenderedHastBlock node={block.node} {...sharedProps} />
      </div>
    );
  }

  if (block.kind === "unchanged") {
    return (
      <div className="py-0.5 pl-3">
        <RenderedHastBlock node={block.node} {...sharedProps} />
      </div>
    );
  }

  if (block.kind === "added") {
    return (
      <div
        data-md-diff-block="add"
        className="my-1.5 rounded-r-md border-l-2 border-diff-addition bg-diff-addition/[0.08] py-1.5 pr-3 pl-3"
      >
        <RenderedHastBlock node={block.node} {...sharedProps} />
      </div>
    );
  }

  if (block.kind === "deleted") {
    return (
      <div
        data-md-diff-block="del"
        className="my-1.5 rounded-r-md border-l-2 border-diff-deletion bg-diff-deletion/[0.08] py-1.5 pr-3 pl-3 opacity-85"
      >
        <RenderedHastBlock node={block.node} {...sharedProps} />
      </div>
    );
  }

  if (block.kind === "modified-inline") {
    return (
      <div
        data-md-diff-block="modified"
        className="my-1.5 rounded-r-md border-l-2 border-primary/50 bg-muted/15 py-1.5 pr-3 pl-3"
      >
        <RenderedHastBlock node={block.node} {...sharedProps} />
      </div>
    );
  }

  return (
    <div
      data-md-diff-block="compare"
      className={cn(
        "my-2 grid gap-2",
        diffLayout === "split" ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1",
      )}
    >
      <div className="min-w-0 overflow-hidden rounded-md border border-diff-deletion/30 bg-diff-deletion/[0.05]">
        <div className="border-b border-diff-deletion/20 px-3 py-1 font-sans text-2xs font-medium text-diff-deletion-foreground">
          {gt({ context: "markdown diff comparison label" })`Before`}
        </div>
        <div className="p-3 opacity-90">
          <RenderedHastBlock node={block.oldNode} {...sharedProps} />
        </div>
      </div>
      <div className="min-w-0 overflow-hidden rounded-md border border-diff-addition/30 bg-diff-addition/[0.05]">
        <div className="border-b border-diff-addition/20 px-3 py-1 font-sans text-2xs font-medium text-diff-addition-foreground">
          {gt({ context: "markdown diff comparison label" })`After`}
        </div>
        <div className="p-3">
          <RenderedHastBlock node={block.newNode} {...sharedProps} />
        </div>
      </div>
    </div>
  );
}

export function MarkdownPreviewToggleButton({
  previewing,
  onToggle,
}: {
  readonly previewing: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const label = previewing ? gt`Show source diff` : gt`Preview rendered Markdown`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-micro"
          variant={previewing ? "secondary" : "ghost"}
          aria-label={label}
          aria-pressed={previewing}
          data-md-diff-toggle
          onClick={(event) => {
            event.stopPropagation();
            onToggle();
          }}
        />
      }
      label={label}
    >
      {previewing ? (
        <Code2Icon className="size-3.5 text-foreground" />
      ) : (
        <EyeIcon className="size-3.5 text-muted-foreground" />
      )}
    </SharedTooltipTrigger>
  );
}

type LoadState =
  | { readonly status: "loading"; readonly key: string }
  | { readonly status: "loaded"; readonly key: string; readonly contents: DiffFileContentsPair }
  | { readonly status: "error"; readonly key: string; readonly message: string };

export function MarkdownDiffPreview({
  fileDiff,
  filePath,
  loadContents,
  diffLayout,
  cwd,
  threadRef,
  environmentId,
  workspaceMutationId,
  commentCount = 0,
  onSwitchToSource,
  pullRequestMedia,
  extensions,
}: MarkdownDiffPreviewProps) {
  const gt = useGT();
  const mathEnabled = useClientSettings((settings) => settings.mathRenderingEnabled);
  const [reloadNonce, setReloadNonce] = useState(0);
  const requestKey = `${fileDiff.cacheKey ?? filePath}:${fileDiff.type}:${reloadNonce}`;
  const [loadState, setLoadState] = useState<LoadState | null>(null);
  const [expansionState, setExpansionState] = useState<{
    readonly key: string;
    readonly ids: ReadonlySet<string>;
    readonly all: boolean;
  }>({ key: "", ids: new Set(), all: false });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches full before/after file contents asynchronously from the diff contents RPC when preview mounts or refreshes
  useEffect(() => {
    let cancelled = false;
    void loadContents(fileDiff).then(
      (contents) => {
        if (!cancelled) {
          setLoadState({ status: "loaded", key: requestKey, contents });
        }
      },
      (error) => {
        if (!cancelled) {
          setLoadState({
            status: "error",
            key: requestKey,
            message: thrownErrorMessage(error) ?? gt`Failed to load Markdown preview.`,
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [requestKey, fileDiff, loadContents, gt]);

  const effectiveState =
    loadState !== null && loadState.key === requestKey
      ? loadState
      : { status: "loading" as const, key: requestKey };
  const expandedSectionIds = expansionState.key === requestKey ? expansionState.ids : undefined;
  const allExpanded = expansionState.key === requestKey ? expansionState.all : false;

  if (effectiveState.status === "loading") {
    return (
      <div
        data-md-diff-preview="loading"
        className="flex items-center gap-2 px-5 py-6 font-sans text-xs text-muted-foreground"
      >
        <Spinner className="size-3.5" />
        <span>
          <T>Loading Markdown preview…</T>
        </span>
      </div>
    );
  }

  if (effectiveState.status === "error") {
    return (
      <div
        data-md-diff-preview="error"
        className="flex flex-wrap items-center justify-between gap-3 border-y border-border/50 bg-muted/20 px-4 py-3 font-sans text-xs text-muted-foreground"
      >
        <div className="flex min-w-0 items-center gap-2">
          <TriangleAlertIcon className="size-3.5 shrink-0 text-warning-foreground" />
          <span className="truncate">{effectiveState.message}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            size="xs"
            variant="outline"
            onClick={() => setReloadNonce((current) => current + 1)}
          >
            <RotateCwIcon className="size-3" />
            <T>Retry</T>
          </Button>
          <Button size="xs" variant="ghost" onClick={onSwitchToSource}>
            <Code2Icon className="size-3" />
            <T>Show source diff</T>
          </Button>
        </div>
      </div>
    );
  }

  const { oldContents, newContents } = effectiveState.contents;
  const previousFilePath = fileDiff.prevName ?? filePath;
  const docCacheKey = [
    requestKey,
    String(mathEnabled),
    pullRequestMedia?.baseSha ?? "",
    pullRequestMedia?.headSha ?? "",
    String(oldContents.length),
    String(newContents.length),
    oldContents.slice(0, 64),
    newContents.slice(0, 64),
  ].join("\u0000");

  const doc = getCachedMarkdownDiff({
    cacheKey: docCacheKey,
    oldContents,
    newContents,
    changeType: fileDiff.type,
    filePath,
    previousFilePath,
    mathEnabled,
    extensions,
    pullRequestMedia,
  });

  const lastSeparator = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  const imageBaseDir =
    cwd !== undefined
      ? lastSeparator >= 0
        ? resolvePathLinkTarget(filePath.slice(0, lastSeparator + 1), cwd)
        : cwd
      : undefined;
  const sourceControlMedia = pullRequestMedia !== undefined;
  const sourceText = fileDiff.type === "deleted" ? oldContents : newContents;

  const wholeFileStatus =
    fileDiff.type === "new" ? "new" : fileDiff.type === "deleted" ? "deleted" : null;

  const statusBannerLabel =
    fileDiff.type === "deleted"
      ? gt`Deleted file`
      : fileDiff.type === "rename-pure"
        ? gt`Renamed without content changes`
        : fileDiff.type === "new"
          ? gt`New file`
          : null;

  const showTopBar =
    statusBannerLabel !== null || commentCount > 0 || doc.collapsedSectionCount > 0;

  return (
    <div
      data-md-diff-preview="ready"
      className="border-t border-border/40 bg-background font-sans text-foreground"
    >
      {showTopBar ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 bg-muted/20 px-4 py-1.5 text-2xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2.5">
            {statusBannerLabel !== null ? (
              <span
                className={cn(
                  "font-medium",
                  fileDiff.type === "deleted" && "text-diff-deletion-foreground",
                  fileDiff.type === "new" && "text-diff-addition-foreground",
                )}
              >
                {statusBannerLabel}
              </span>
            ) : null}
            {commentCount > 0 ? (
              <span className="inline-flex items-center gap-1.5">
                <MessageSquareIcon className="size-3" />
                <span>
                  {gt`${plural({ count: commentCount }, { one: part`${{ count: commentCount }} review comment`, other: part`${{ count: commentCount }} review comments` })}`}
                </span>
                <Button size="xs" variant="ghost" onClick={onSwitchToSource}>
                  <T>View in source diff</T>
                </Button>
              </span>
            ) : null}
          </div>
          {doc.collapsedSectionCount > 0 ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setExpansionState({
                  key: requestKey,
                  ids: new Set(),
                  all: !allExpanded,
                });
              }}
            >
              {allExpanded ? (
                <>
                  <ChevronsDownUpIcon className="size-3" />
                  <T>Collapse unchanged</T>
                </>
              ) : (
                <>
                  <ChevronsUpDownIcon className="size-3" />
                  <T>Expand all unchanged</T>
                </>
              )}
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="mx-auto max-w-4xl px-5 py-4">
        {doc.frontmatter !== null ? <FrontmatterDiffCard frontmatter={doc.frontmatter} /> : null}
        {doc.sections.length === 0 && doc.frontmatter === null ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            <T>This Markdown file is empty.</T>
          </p>
        ) : (
          <div
            className={cn(
              wholeFileStatus === "new" &&
                "rounded-r-md border-l-2 border-diff-addition/70 bg-diff-addition/[0.04] py-1 pr-3 pl-4",
              wholeFileStatus === "deleted" &&
                "rounded-r-md border-l-2 border-diff-deletion/70 bg-diff-deletion/[0.05] py-1 pr-3 pl-4 opacity-85",
            )}
          >
            {doc.sections.map((section) => {
              if (section.kind === "collapsed") {
                const isExpanded = allExpanded || (expandedSectionIds?.has(section.id) ?? false);
                if (!isExpanded) {
                  const count = section.blocks.length;
                  return (
                    <button
                      key={section.id}
                      type="button"
                      data-md-diff-collapsed
                      onClick={() =>
                        setExpansionState((prev) => {
                          const next = new Set(prev.key === requestKey ? prev.ids : undefined);
                          next.add(section.id);
                          return { key: requestKey, ids: next, all: false };
                        })
                      }
                      className="my-2 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-border/50 bg-muted/25 px-3 py-1.5 font-sans text-2xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                    >
                      <ChevronsUpDownIcon className="size-3 shrink-0" />
                      <span>
                        {gt`Expand ${plural({ count }, { one: part`${{ count }} unchanged section`, other: part`${{ count }} unchanged sections` })}`}
                      </span>
                    </button>
                  );
                }
                return (
                  <div key={section.id}>
                    {section.blocks.map((block) => (
                      <MarkdownDiffBlockView
                        key={block.id}
                        block={block}
                        wholeFileStatus={wholeFileStatus}
                        diffLayout={diffLayout}
                        sourceText={sourceText}
                        cwd={cwd}
                        imageBaseDir={imageBaseDir}
                        threadRef={threadRef}
                        environmentId={environmentId}
                        workspaceMutationId={workspaceMutationId}
                        sourceControlMedia={sourceControlMedia}
                        sourceControlMediaRepository={pullRequestMedia?.repository}
                        extensions={extensions}
                      />
                    ))}
                  </div>
                );
              }

              return (
                <MarkdownDiffBlockView
                  key={section.block.id}
                  block={section.block}
                  wholeFileStatus={wholeFileStatus}
                  diffLayout={diffLayout}
                  sourceText={sourceText}
                  cwd={cwd}
                  imageBaseDir={imageBaseDir}
                  threadRef={threadRef}
                  environmentId={environmentId}
                  workspaceMutationId={workspaceMutationId}
                  sourceControlMedia={sourceControlMedia}
                  sourceControlMediaRepository={pullRequestMedia?.repository}
                  extensions={extensions}
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
