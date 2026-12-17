import {
  repositoryGroupingKeyOf,
  type GlobalPromptRule,
  type RepositoryIdentity,
} from "@t3tools/contracts";

import { normalizeProjectPathForComparison } from "./path.ts";

export const SCRATCH_GLOBAL_PROMPT_PROJECT_KEY = "scratch";
export const LOCAL_GLOBAL_PROMPT_PROJECT_KEY_PREFIX = "local:";
export const DEFAULT_GLOBAL_PROMPT_TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export interface GlobalPromptProjectDescriptor {
  readonly isScratch?: boolean | undefined;
  readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
  readonly workspaceRoot: string;
}

/**
 * Stable cross-machine logical key for a project: Git repositories share their canonical
 * grouping key across machines, scratch projects share `"scratch"`, and non-Git folders fall
 * back to a normalized local path key.
 */
export function resolveGlobalPromptProjectKey(project: GlobalPromptProjectDescriptor): string {
  if (project.isScratch === true) return SCRATCH_GLOBAL_PROMPT_PROJECT_KEY;
  const repoKey = project.repositoryIdentity
    ? repositoryGroupingKeyOf(project.repositoryIdentity).trim()
    : "";
  if (repoKey.length > 0 && !repoKey.includes("\0")) return repoKey;
  return `${LOCAL_GLOBAL_PROMPT_PROJECT_KEY_PREFIX}${normalizeProjectPathForComparison(project.workspaceRoot)}`;
}

export function isLocalGlobalPromptProjectKey(key: string): boolean {
  return key.startsWith(LOCAL_GLOBAL_PROMPT_PROJECT_KEY_PREFIX);
}

function normalizeProjectKeys(keys: readonly string[]): readonly string[] {
  const unique = new Set<string>();
  for (const key of keys) {
    const trimmed = key.trim();
    if (trimmed.length > 0) unique.add(trimmed);
  }
  return [...unique].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function normalizeRule(rule: GlobalPromptRule): GlobalPromptRule {
  return {
    id: rule.id,
    name: rule.name.trim(),
    content: rule.content,
    enabled: rule.enabled,
    scope: rule.scope,
    projectKeys: rule.scope === "all" ? [] : normalizeProjectKeys(rule.projectKeys),
    ...(rule.createdAt !== undefined ? { createdAt: rule.createdAt } : {}),
    updatedAt: rule.updatedAt,
    ...(rule.deletedAt !== undefined ? { deletedAt: rule.deletedAt } : {}),
  };
}

function parseTimestampMs(value: string | undefined): number {
  if (value === undefined) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function effectiveTimestampMs(rule: GlobalPromptRule): number {
  return Math.max(parseTimestampMs(rule.updatedAt), parseTimestampMs(rule.deletedAt));
}

function effectiveTimestampIso(rule: GlobalPromptRule): string {
  if (rule.deletedAt === undefined) return rule.updatedAt;
  return parseTimestampMs(rule.deletedAt) >= parseTimestampMs(rule.updatedAt)
    ? rule.deletedAt
    : rule.updatedAt;
}

function pickWinningRule(left: GlobalPromptRule, right: GlobalPromptRule): GlobalPromptRule {
  const leftMs = effectiveTimestampMs(left);
  const rightMs = effectiveTimestampMs(right);
  if (leftMs !== rightMs) return rightMs > leftMs ? right : left;

  const leftIso = effectiveTimestampIso(left);
  const rightIso = effectiveTimestampIso(right);
  if (leftIso !== rightIso) return rightIso > leftIso ? right : left;

  const leftDeleted = left.deletedAt !== undefined;
  const rightDeleted = right.deletedAt !== undefined;
  if (leftDeleted !== rightDeleted) return rightDeleted ? right : left;

  // Preserve deterministic tie-breaking across all devices when timestamps match exactly.
  return JSON.stringify(right) > JSON.stringify(left) ? right : left;
}

function compareRuleOrder(left: GlobalPromptRule, right: GlobalPromptRule): number {
  const leftCreated = left.createdAt ?? left.updatedAt;
  const rightCreated = right.createdAt ?? right.updatedAt;
  const leftMs = parseTimestampMs(leftCreated);
  const rightMs = parseTimestampMs(rightCreated);
  if (leftMs !== rightMs) return leftMs < rightMs ? -1 : 1;
  if (leftCreated !== rightCreated) return leftCreated < rightCreated ? -1 : 1;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export interface MergeGlobalPromptRulesOptions {
  readonly nowMs?: number | undefined;
  readonly tombstoneRetentionMs?: number | undefined;
}

/**
 * Deterministic per-rule LWW merge with tombstones so peer environments converge cleanly
 * regardless of merge order or offline reconnect timing.
 */
export function mergeGlobalPromptRules(
  ruleLists: readonly (readonly GlobalPromptRule[])[],
  options?: MergeGlobalPromptRulesOptions,
): readonly GlobalPromptRule[] {
  const merged = new Map<string, GlobalPromptRule>();
  for (const list of ruleLists) {
    for (const rawRule of list) {
      const rule = normalizeRule(rawRule);
      const existing = merged.get(rule.id);
      merged.set(rule.id, existing === undefined ? rule : pickWinningRule(existing, rule));
    }
  }

  const nowMs = options?.nowMs;
  const retentionMs = options?.tombstoneRetentionMs ?? DEFAULT_GLOBAL_PROMPT_TOMBSTONE_RETENTION_MS;
  const result: GlobalPromptRule[] = [];
  for (const rule of merged.values()) {
    if (rule.deletedAt !== undefined && nowMs !== undefined) {
      const deletedMs = parseTimestampMs(rule.deletedAt);
      if (Number.isFinite(deletedMs) && nowMs - deletedMs > retentionMs) {
        continue;
      }
    }
    result.push(rule);
  }
  result.sort(compareRuleOrder);
  return result;
}

export function areGlobalPromptRuleListsEqual(
  left: readonly GlobalPromptRule[],
  right: readonly GlobalPromptRule[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.content !== b.content ||
      a.enabled !== b.enabled ||
      a.scope !== b.scope ||
      a.createdAt !== b.createdAt ||
      a.updatedAt !== b.updatedAt ||
      a.deletedAt !== b.deletedAt ||
      a.projectKeys.length !== b.projectKeys.length
    ) {
      return false;
    }
    for (let keyIndex = 0; keyIndex < a.projectKeys.length; keyIndex += 1) {
      if (a.projectKeys[keyIndex] !== b.projectKeys[keyIndex]) return false;
    }
  }
  return true;
}

export function visibleGlobalPromptRules(
  rules: readonly GlobalPromptRule[],
): readonly GlobalPromptRule[] {
  return rules.filter((rule) => rule.deletedAt === undefined);
}

export function isGlobalPromptRuleActiveForProject(
  rule: GlobalPromptRule,
  projectKey: string | null,
): boolean {
  if (rule.deletedAt !== undefined || !rule.enabled) return false;
  if (rule.content.trim().length === 0) return false;
  switch (rule.scope) {
    case "all":
      return true;
    case "include":
      return projectKey !== null && rule.projectKeys.includes(projectKey);
    case "exclude":
      return projectKey === null || !rule.projectKeys.includes(projectKey);
  }
}

export function resolveEffectiveGlobalPromptRules(
  rules: readonly GlobalPromptRule[],
  projectKey: string | null,
): readonly GlobalPromptRule[] {
  return rules.filter((rule) => isGlobalPromptRuleActiveForProject(rule, projectKey));
}

export function formatGlobalPromptsInstructions(
  rules: readonly GlobalPromptRule[],
): string | undefined {
  const active = rules.filter(
    (rule) => rule.deletedAt === undefined && rule.enabled && rule.content.trim().length > 0,
  );
  if (active.length === 0) return undefined;

  const sections = active.map((rule) => {
    const heading = rule.name.trim();
    const body = rule.content.trim();
    return heading.length > 0 ? `### ${heading}\n${body}` : body;
  });

  return `<t3_user_global_instructions>
The user configured the following global instructions across projects. Follow them unless the user's request or repository-specific instructions explicitly override them.

${sections.join("\n\n")}
</t3_user_global_instructions>`;
}

export function upsertGlobalPromptRule(
  rules: readonly GlobalPromptRule[],
  nextRule: GlobalPromptRule,
  nowMs?: number,
): readonly GlobalPromptRule[] {
  return mergeGlobalPromptRules([rules, [nextRule]], { nowMs });
}

export function deleteGlobalPromptRule(
  rules: readonly GlobalPromptRule[],
  ruleId: GlobalPromptRule["id"],
  deletedAt: string,
  nowMs?: number,
): readonly GlobalPromptRule[] {
  const existing = rules.find((rule) => rule.id === ruleId);
  if (existing === undefined) return rules;
  const tombstone: GlobalPromptRule = {
    ...existing,
    enabled: false,
    updatedAt: deletedAt,
    deletedAt,
  };
  return mergeGlobalPromptRules([rules, [tombstone]], { nowMs });
}

const utf8Encoder = new TextEncoder();

/** Splits UTF-8 text into chunks within `maxBytes`, preferring line boundaries and preserving code points. */
export function splitTextIntoUtf8Chunks(text: string, maxBytes: number): readonly string[] {
  if (text.length === 0) return [];
  if (utf8Encoder.encode(text).byteLength <= maxBytes) return [text];

  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;

  const flush = () => {
    if (current.length > 0) {
      chunks.push(current);
      current = "";
      currentBytes = 0;
    }
  };

  const pushCodePoints = (segment: string) => {
    for (const char of segment) {
      const charBytes = utf8Encoder.encode(char).byteLength;
      if (currentBytes + charBytes > maxBytes && current.length > 0) {
        flush();
      }
      current += char;
      currentBytes += charBytes;
    }
  };

  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const withNewline = index === lines.length - 1 ? line : `${line}\n`;
    const lineBytes = utf8Encoder.encode(withNewline).byteLength;
    if (lineBytes > maxBytes) {
      flush();
      pushCodePoints(withNewline);
      continue;
    }
    if (currentBytes + lineBytes > maxBytes && current.length > 0) {
      flush();
    }
    current += withNewline;
    currentBytes += lineBytes;
  }
  flush();
  return chunks;
}
