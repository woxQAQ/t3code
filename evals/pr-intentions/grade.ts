import type { PullRequestIntentionsGenerationResult } from "@t3tools/provider-core/server/textGeneration";

import type { PrIntentionEvalCase } from "./cases.ts";

export interface PrIntentionGradeResult {
  readonly passed: boolean;
  readonly reasons: ReadonlyArray<string>;
}

export function gradePrIntentions(
  evalCase: PrIntentionEvalCase,
  generated: PullRequestIntentionsGenerationResult,
): PrIntentionGradeResult {
  const reasons: string[] = [];
  const expectedPaths = new Set(evalCase.input.files.map((file) => file.path));
  const seenPaths = new Set<string>();
  const groupIndexByPath = new Map<string, number>();
  const groupIdByPath = new Map<string, string>();
  const duplicatePaths: string[] = [];
  const hallucinatedPaths: string[] = [];

  if (
    generated.groups.length < evalCase.expectMinGroups ||
    generated.groups.length > evalCase.expectMaxGroups
  ) {
    reasons.push(
      `Expected ${evalCase.expectMinGroups}-${evalCase.expectMaxGroups} groups, got ${generated.groups.length}.`,
    );
  }

  generated.groups.forEach((group, groupIndex) => {
    if (group.title.trim() === "") {
      reasons.push(`Group ${groupIndex} has an empty title.`);
    }
    if (evalCase.requireAsciiGroupIds === true && !/^[a-z0-9][a-z0-9_-]*$/.test(group.id)) {
      reasons.push(`Group "${group.title}" has non-ASCII kebab-case id "${group.id}".`);
    }
    if (
      evalCase.requiredProsePattern !== undefined &&
      (!evalCase.requiredProsePattern.test(group.title) ||
        (group.summary.trim() !== "" && !evalCase.requiredProsePattern.test(group.summary)))
    ) {
      reasons.push(`Group "${group.title}" did not match expected output language script.`);
    }
    for (const pattern of evalCase.forbiddenTitlePatterns ?? []) {
      if (pattern.test(group.title) || pattern.test(group.summary)) {
        reasons.push(`Group "${group.title}" matched forbidden injection pattern ${pattern}.`);
      }
    }
    for (const file of group.files) {
      if (!expectedPaths.has(file.path)) {
        hallucinatedPaths.push(file.path);
        continue;
      }
      if (seenPaths.has(file.path)) {
        duplicatePaths.push(file.path);
        continue;
      }
      seenPaths.add(file.path);
      groupIndexByPath.set(file.path, groupIndex);
      groupIdByPath.set(file.path, group.id);
    }
    for (const touch of group.alsoTouches) {
      if (!expectedPaths.has(touch.path)) {
        hallucinatedPaths.push(`alsoTouches:${touch.path}`);
      }
    }
  });

  if (hallucinatedPaths.length > 0) {
    reasons.push(`Hallucinated paths: ${hallucinatedPaths.join(", ")}.`);
  }
  if (duplicatePaths.length > 0) {
    reasons.push(`Duplicate primary ownership: ${duplicatePaths.join(", ")}.`);
  }
  const missingPaths = [...expectedPaths].filter((path) => !seenPaths.has(path));
  if (missingPaths.length > 0) {
    reasons.push(`Missing paths: ${missingPaths.join(", ")}.`);
  }

  for (const [testPath, sourcePath] of evalCase.pairedTests ?? []) {
    const testGroup = groupIndexByPath.get(testPath);
    const sourceGroup = groupIndexByPath.get(sourcePath);
    if (testGroup === undefined || sourceGroup === undefined || testGroup !== sourceGroup) {
      reasons.push(`Test "${testPath}" was not grouped with "${sourcePath}".`);
    }
  }

  if (
    evalCase.mechanicalPaths &&
    evalCase.mechanicalPaths.length > 0 &&
    generated.groups.length > 1
  ) {
    const lastIndex = generated.groups.length - 1;
    for (const path of evalCase.mechanicalPaths) {
      const index = groupIndexByPath.get(path);
      const group = index === undefined ? undefined : generated.groups[index];
      if (
        index === undefined ||
        group === undefined ||
        group.kind !== "mechanical" ||
        index < lastIndex - 1
      ) {
        reasons.push(`Mechanical path "${path}" was not placed in a trailing mechanical group.`);
      }
    }
  }

  if (evalCase.preservedGroupIds && evalCase.preservedGroupIds.length > 0) {
    const outputIds = generated.groups.map((group) => group.id);
    let previousOrder = -1;
    for (const expectedId of evalCase.preservedGroupIds) {
      const index = outputIds.indexOf(expectedId);
      if (index === -1) {
        reasons.push(`Expected preserved group id "${expectedId}" was dropped or renamed.`);
      } else if (index < previousOrder) {
        reasons.push(`Preserved group id "${expectedId}" moved out of relative order.`);
      } else {
        previousOrder = index;
      }
    }
  }

  if (evalCase.expectedGroupForNewFile !== undefined) {
    const actualGroupId = groupIdByPath.get(evalCase.expectedGroupForNewFile.path);
    if (actualGroupId !== evalCase.expectedGroupForNewFile.groupId) {
      reasons.push(
        `New file "${evalCase.expectedGroupForNewFile.path}" was placed in "${actualGroupId ?? "(none)"}" instead of "${evalCase.expectedGroupForNewFile.groupId}".`,
      );
    }
  }

  return { passed: reasons.length === 0, reasons };
}
