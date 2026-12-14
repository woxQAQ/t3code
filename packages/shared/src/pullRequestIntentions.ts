import type {
  PullRequestIntentionFile,
  PullRequestIntentionGroup,
  PullRequestIntentionGroupKind,
  PullRequestIntentionPlan,
  PullRequestIntentionTouch,
  PullRequestReviewGuide,
  PullRequestReviewGuideStop,
} from "@t3tools/contracts";

import { classifyChangedFile } from "./changedFileKind.ts";

export function guideStopGroupId(index: number): string {
  return `guide-stop-${index + 1}`;
}

const BCP47_INTENTION_LOCALE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;

export function normalizeIntentionLocale(locale: string | null | undefined): string | null {
  const trimmed = locale?.trim().replaceAll("_", "-");
  if (!trimmed || trimmed.length > 35 || !BCP47_INTENTION_LOCALE.test(trimmed)) return null;
  try {
    return Intl.getCanonicalLocales(trimmed)[0] ?? trimmed;
  } catch {
    return trimmed;
  }
}

export function intentionPlanMatchesLocale(
  plan: Pick<PullRequestIntentionPlan, "locale">,
  requestedLocale: string | null | undefined,
): boolean {
  const requested = normalizeIntentionLocale(requestedLocale);
  if (requested === null) return true;
  // Plans stored before locale tracking (and projected review guides) were generated in English.
  const planLocale = normalizeIntentionLocale(plan.locale) ?? "en";
  return planLocale.toLowerCase() === requested.toLowerCase();
}

export type IntentionRuleKey =
  | "code"
  | "tests"
  | "config"
  | "deps"
  | "docs"
  | "i18n"
  | "generated"
  | "other";

export interface IntentionRuleSpec {
  readonly key: IntentionRuleKey;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly kind: PullRequestIntentionGroupKind;
}

/** Display order for rule-based fallback groups (core source first, mechanical noise last). */
export const INTENTION_RULE_ORDER: ReadonlyArray<IntentionRuleKey> = [
  "code",
  "tests",
  "config",
  "deps",
  "docs",
  "i18n",
  "generated",
  "other",
];

export const INTENTION_RULE_SPECS: Readonly<Record<IntentionRuleKey, IntentionRuleSpec>> = {
  code: {
    key: "code",
    id: "code",
    title: "Code",
    summary: "Source code changes.",
    kind: "core",
  },
  tests: {
    key: "tests",
    id: "tests",
    title: "Tests",
    summary: "Tests, fixtures, mocks, and snapshots.",
    kind: "supporting",
  },
  config: {
    key: "config",
    id: "config",
    title: "Config",
    summary: "Build, CI, and tooling configuration.",
    kind: "supporting",
  },
  deps: {
    key: "deps",
    id: "deps",
    title: "Dependencies",
    summary: "Dependency manifests and workspace setup.",
    kind: "supporting",
  },
  docs: {
    key: "docs",
    id: "docs",
    title: "Docs",
    summary: "Documentation updates.",
    kind: "supporting",
  },
  i18n: {
    key: "i18n",
    id: "i18n",
    title: "Translations",
    summary: "Localization and translation catalog updates.",
    kind: "mechanical",
  },
  generated: {
    key: "generated",
    id: "generated",
    title: "Generated",
    summary: "Lockfiles and generated output.",
    kind: "mechanical",
  },
  other: {
    key: "other",
    id: "other",
    title: "Other",
    summary: "Binary assets and other non-source files.",
    kind: "mechanical",
  },
};

const BINARY_EXT =
  /\.(?:png|jpe?g|gif|webp|avif|ico|icns|bmp|tiff?|psd|pdf|woff2?|ttf|otf|eot|mp4|mov|webm|mkv|mp3|wav|ogg|flac|zip|tar|gz|tgz|7z|rar|wasm|sqlite3?|db|dmg|exe|dll|so|dylib|node|bin|jar|aar|apk|ipa)$/i;
const DOC_BASENAME =
  /^(?:readme|changelog|history|license|copying|contributing|security|code_of_conduct)(?:\.|$)/i;
const GENERATED_META_DIR = /(?:^|\/)drizzle\/meta\//i;
const I18N_CATALOG_PATH =
  /(?:^|\/)(?:i18n\/translations|locales|translations)\/[^/]+\.(?:json|ya?ml|po|pot|ftl|xlf|xliff|strings)$/i;
const DEPS_FILES = new Set([
  "package.json",
  "pnpm-workspace.yaml",
  "cargo.toml",
  "go.mod",
  "pyproject.toml",
  "pipfile",
  "setup.py",
  "setup.cfg",
  "gemfile",
  "composer.json",
  "package.swift",
  "podfile",
  "pubspec.yaml",
  "mix.exs",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "libs.versions.toml",
  "pom.xml",
  "vcpkg.json",
]);
const DEPS_TEXT_PATTERN = /^(?:requirements|constraints).*\.txt$/i;
const CONFIG_DIRS = new Set([".github", ".circleci", ".buildkite", ".vscode", ".husky"]);
const CONFIG_BASENAME =
  /(?:\.config\.[^/]+$|^\..*rc(?:\.[^/]+)?$|^\.git|^\.(?:editorconfig|dockerignore|env(?:\..+)?|node-version|tool-versions|mise\.toml|oxlintrc(?:\..+)?)$|^(?:tsconfig|jsconfig)(?:\.[^/]+)?\.json$|^(?:biome|oxlint|knip|turbo|nx|vercel)\.jsonc?$|^(?:netlify\.toml|wrangler\.(?:toml|jsonc?)|dockerfile(?:\.[^/]+)?|(?:docker-)?compose(?:\.[^/]+)?\.ya?ml|makefile|justfile|procfile|cmakelists\.txt|(?:flake|shell|default)\.nix|action\.ya?ml|mise\.toml)$)/i;

/**
 * Classifies a changed file into a deterministic rule group (first match wins).
 * Specific rules (binary, docs, generated, tests, i18n, deps) precede catch-alls (config, code).
 */
export function classifyIntentionRule(
  path: string,
  options?: { readonly isBinary?: boolean | undefined },
): IntentionRuleKey {
  const normalized = path.replace(/^\/+/, "");
  const segments = normalized.split("/");
  const name = segments.pop() ?? "";
  const lowerName = name.toLowerCase();
  const lowerDirs = segments.map((segment) => segment.toLowerCase());

  if (options?.isBinary === true || BINARY_EXT.test(lowerName)) {
    return "other";
  }

  const changedKind = classifyChangedFile(normalized);
  if (
    changedKind === "docs" ||
    lowerName.endsWith(".mdc") ||
    lowerDirs.includes("docs") ||
    DOC_BASENAME.test(name)
  ) {
    return "docs";
  }

  if (
    changedKind === "generated" ||
    lowerName.endsWith(".lock") ||
    lowerDirs.includes("dist") ||
    GENERATED_META_DIR.test(normalized)
  ) {
    return "generated";
  }

  if (changedKind === "tests" || changedKind === "mocks") {
    return "tests";
  }

  if (I18N_CATALOG_PATH.test(normalized)) {
    return "i18n";
  }

  if (DEPS_FILES.has(lowerName) || DEPS_TEXT_PATTERN.test(name)) {
    return "deps";
  }

  if (lowerDirs.some((dir) => CONFIG_DIRS.has(dir)) || CONFIG_BASENAME.test(name)) {
    return "config";
  }

  return "code";
}

export interface FallbackIntentionBucket {
  readonly ruleKey: IntentionRuleKey;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly kind: PullRequestIntentionGroupKind;
  readonly paths: ReadonlyArray<string>;
}

const FALLBACK_BUCKET_OVERRIDES: Partial<
  Record<
    IntentionRuleKey,
    {
      readonly id: string;
      readonly title: string;
      readonly summary: string;
      readonly kind: PullRequestIntentionGroupKind;
    }
  >
> = {
  code: {
    id: "other-changes",
    title: "Other changes",
    summary: "Additional source changes not placed in an earlier group.",
    kind: "supporting",
  },
};

export function bucketFallbackPaths(
  paths: ReadonlyArray<string>,
): ReadonlyArray<FallbackIntentionBucket> {
  if (paths.length === 0) return [];
  const byRule = new Map<IntentionRuleKey, string[]>();
  for (const path of paths) {
    const rule = classifyIntentionRule(path);
    const list = byRule.get(rule);
    if (list === undefined) byRule.set(rule, [path]);
    else list.push(path);
  }
  const buckets: FallbackIntentionBucket[] = [];
  for (const key of INTENTION_RULE_ORDER) {
    const grouped = byRule.get(key);
    if (grouped === undefined || grouped.length === 0) continue;
    const spec = INTENTION_RULE_SPECS[key];
    const override = FALLBACK_BUCKET_OVERRIDES[key];
    buckets.push({
      ruleKey: key,
      id: override?.id ?? spec.id,
      title: override?.title ?? spec.title,
      summary: override?.summary ?? spec.summary,
      kind: override?.kind ?? spec.kind,
      paths: grouped,
    });
  }
  return buckets;
}

function inferGuideStopKind(
  stop: PullRequestReviewGuideStop,
  ownedPaths: ReadonlyArray<string>,
): PullRequestIntentionGroupKind {
  if (ownedPaths.length > 0) {
    const kinds = ownedPaths.map(classifyChangedFile);
    if (kinds.every((kind) => kind === "generated" || kind === "mocks")) {
      return "mechanical";
    }
    if (
      stop.excerpts.length === 0 &&
      kinds.every((kind) => kind === "generated" || kind === "mocks" || kind === "docs")
    ) {
      return "mechanical";
    }
    if (stop.attention === null && stop.excerpts.length === 0 && stop.title === "Other files") {
      return "mechanical";
    }
    if (kinds.every((kind) => kind === "docs" || kind === "tests" || kind === "mocks")) {
      return "supporting";
    }
  }
  return stop.attention !== null || stop.excerpts.length > 0 ? "core" : "supporting";
}

function trimmedOrUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Projects a persisted `PullRequestReviewGuide` into a `PullRequestIntentionPlan` (0ms, 0 tokens).
 * Primary ownership goes to the first stop that excerpts or lists a file; later stops referencing
 * the same file record it in `alsoTouches`.
 */
export function projectIntentionGroupsFromGuide(
  guide: PullRequestReviewGuide,
  changedPaths?: ReadonlyArray<string>,
): PullRequestIntentionPlan {
  const validSet = changedPaths === undefined ? null : new Set(changedPaths);
  const owned = new Set<string>();
  const groups: PullRequestIntentionGroup[] = [];

  guide.stops.forEach((stop, index) => {
    const files: PullRequestIntentionFile[] = [];
    const seenInGroup = new Set<string>();
    const alsoTouches: PullRequestIntentionTouch[] = [];
    const seenTouches = new Set<string>();

    const noteByPath = new Map<string, string>();
    for (const file of stop.files) {
      const note = trimmedOrUndefined(file.note);
      if (note !== undefined && !noteByPath.has(file.path)) noteByPath.set(file.path, note);
    }

    const addReference = (
      path: string,
      options: { readonly line?: number; readonly note?: string },
    ) => {
      if (validSet !== null && !validSet.has(path)) return;
      if (seenInGroup.has(path)) return;
      if (!owned.has(path)) {
        owned.add(path);
        seenInGroup.add(path);
        const note = trimmedOrUndefined(options.note ?? noteByPath.get(path));
        files.push(note === undefined ? { path } : { path, note });
        return;
      }
      if (seenTouches.has(path)) return;
      seenTouches.add(path);
      const note = trimmedOrUndefined(options.note ?? noteByPath.get(path));
      alsoTouches.push({
        path,
        ...(options.line !== undefined && options.line > 0 ? { line: options.line } : {}),
        ...(note === undefined ? {} : { note }),
      });
    };

    for (const excerpt of stop.excerpts) {
      addReference(excerpt.path, {
        ...(excerpt.side === "new" ? { line: excerpt.start } : {}),
        ...(excerpt.caption.trim() !== "" ? { note: excerpt.caption } : {}),
      });
    }
    for (const file of stop.files) {
      addReference(file.path, file.note === undefined ? {} : { note: file.note });
    }

    if (files.length === 0) return;
    groups.push({
      id: guideStopGroupId(index),
      title: stop.title,
      summary: stop.summary,
      kind: inferGuideStopKind(
        stop,
        files.map((file) => file.path),
      ),
      attention: stop.attention,
      files,
      alsoTouches,
    });
  });

  if (changedPaths !== undefined) {
    const missing = changedPaths.filter((path) => !owned.has(path));
    const existingIds = new Set(groups.map((group) => group.id));
    for (const bucket of bucketFallbackPaths(missing)) {
      let id = bucket.id;
      let suffix = 2;
      while (existingIds.has(id)) {
        id = `${bucket.id}-${suffix}`;
        suffix += 1;
      }
      existingIds.add(id);
      groups.push({
        id,
        title: bucket.title,
        summary: bucket.summary,
        kind: bucket.kind,
        attention: null,
        files: bucket.paths.map((path) => ({ path })),
        alsoTouches: [],
      });
    }
  }

  return {
    headSha: guide.headSha,
    generatedAt: guide.generatedAt,
    source: "guide",
    modelSelection: guide.modelSelection,
    groups,
  };
}

/**
 * Freshness-first priority across Guide and Fast plans:
 * `guide@current > fast@current > newer(guide@old, fast@old) > null`.
 */
export function selectBestIntentionPlan(input: {
  readonly guide: PullRequestReviewGuide | null;
  readonly storedPlan: PullRequestIntentionPlan | null;
  readonly currentHeadSha: string | null;
  readonly changedPaths?: ReadonlyArray<string>;
  readonly preferredLocale?: string | null | undefined;
}): PullRequestIntentionPlan | null {
  const { guide, storedPlan, currentHeadSha, changedPaths, preferredLocale } = input;
  const projectedGuide =
    guide === null ? null : projectIntentionGroupsFromGuide(guide, changedPaths);

  if (currentHeadSha !== null) {
    const freshGuide =
      projectedGuide !== null && projectedGuide.headSha === currentHeadSha ? projectedGuide : null;
    const freshStored =
      storedPlan !== null && storedPlan.headSha === currentHeadSha ? storedPlan : null;
    if (freshGuide !== null && freshStored !== null) {
      if (preferredLocale !== undefined && preferredLocale !== null) {
        if (
          intentionPlanMatchesLocale(freshStored, preferredLocale) &&
          !intentionPlanMatchesLocale(freshGuide, preferredLocale)
        ) {
          return freshStored;
        }
      } else {
        // Keep a newer non-English fast plan visible instead of snapping back to an English guide.
        const storedLocale = normalizeIntentionLocale(freshStored.locale);
        const guideTime = Date.parse(freshGuide.generatedAt);
        const storedTime = Date.parse(freshStored.generatedAt);
        if (
          storedLocale !== null &&
          storedLocale.toLowerCase() !== "en" &&
          Number.isFinite(guideTime) &&
          Number.isFinite(storedTime) &&
          storedTime >= guideTime
        ) {
          return freshStored;
        }
      }
      return freshGuide;
    }
    if (freshGuide !== null) return freshGuide;
    if (freshStored !== null) return freshStored;
  }

  if (projectedGuide === null) return storedPlan;
  if (storedPlan === null) return projectedGuide;

  const guideTime = Date.parse(projectedGuide.generatedAt);
  const storedTime = Date.parse(storedPlan.generatedAt);
  if (Number.isFinite(guideTime) && Number.isFinite(storedTime)) {
    return storedTime > guideTime ? storedPlan : projectedGuide;
  }
  return projectedGuide;
}
