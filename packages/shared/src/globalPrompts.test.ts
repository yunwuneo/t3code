import {
  DEFAULT_SERVER_SETTINGS,
  GlobalPromptRuleId,
  type GlobalPromptRule,
  type RepositoryIdentity,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  areGlobalPromptRuleListsEqual,
  deleteGlobalPromptRule,
  formatGlobalPromptsInstructions,
  mergeGlobalPromptRules,
  resolveEffectiveGlobalPromptRules,
  resolveGlobalPromptProjectKey,
  SCRATCH_GLOBAL_PROMPT_PROJECT_KEY,
  splitTextIntoUtf8Chunks,
  upsertGlobalPromptRule,
  visibleGlobalPromptRules,
} from "./globalPrompts.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

function makeRule(overrides: Partial<GlobalPromptRule> = {}): GlobalPromptRule {
  return {
    id: GlobalPromptRuleId.make("rule-1"),
    name: "Code style",
    content: "Always reply in Chinese.",
    enabled: true,
    scope: "all",
    projectKeys: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeRepoIdentity(canonicalKey: string, originKey?: string): RepositoryIdentity {
  return {
    canonicalKey,
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: `https://github.com/${canonicalKey}.git`,
    },
    ...(originKey === undefined ? {} : { origin: { canonicalKey: originKey } }),
  };
}

describe("globalPrompts", () => {
  it("resolves identical logical project keys across platforms for the same Git repo", () => {
    const identity = makeRepoIdentity("github.com/t3/t3code");
    const macKey = resolveGlobalPromptProjectKey({
      repositoryIdentity: identity,
      workspaceRoot: "/Users/alice/repos/t3code",
    });
    const winKey = resolveGlobalPromptProjectKey({
      repositoryIdentity: identity,
      workspaceRoot: "C:\\Users\\alice\\repos\\t3code",
    });
    expect(macKey).toBe("github.com/t3/t3code");
    expect(winKey).toBe(macKey);

    expect(
      resolveGlobalPromptProjectKey({
        isScratch: true,
        repositoryIdentity: null,
        workspaceRoot: "/tmp/scratch",
      }),
    ).toBe(SCRATCH_GLOBAL_PROMPT_PROJECT_KEY);

    expect(
      resolveGlobalPromptProjectKey({
        repositoryIdentity: null,
        workspaceRoot: "/Users/alice/notes",
      }),
    ).toBe("local:/Users/alice/notes");
  });

  it("filters effective rules by scope, enabled state, and tombstones", () => {
    const repoA = "github.com/acme/alpha";
    const repoB = "github.com/acme/beta";
    const rules: readonly GlobalPromptRule[] = [
      makeRule({ id: GlobalPromptRuleId.make("all"), name: "All", scope: "all" }),
      makeRule({
        id: GlobalPromptRuleId.make("inc"),
        name: "Include A",
        scope: "include",
        projectKeys: [repoA],
      }),
      makeRule({
        id: GlobalPromptRuleId.make("exc"),
        name: "Exclude A",
        scope: "exclude",
        projectKeys: [repoA],
      }),
      makeRule({ id: GlobalPromptRuleId.make("off"), name: "Disabled", enabled: false }),
      makeRule({
        id: GlobalPromptRuleId.make("del"),
        name: "Deleted",
        deletedAt: "2026-01-02T00:00:00.000Z",
      }),
    ];

    expect(resolveEffectiveGlobalPromptRules(rules, repoA).map((r) => r.id)).toEqual([
      "all",
      "inc",
    ]);
    expect(resolveEffectiveGlobalPromptRules(rules, repoB).map((r) => r.id)).toEqual([
      "all",
      "exc",
    ]);

    const formatted = formatGlobalPromptsInstructions(
      resolveEffectiveGlobalPromptRules(rules, repoA),
    );
    expect(formatted).toContain("<t3_user_global_instructions>");
    expect(formatted).toContain("### All");
    expect(formatted).toContain("### Include A");
    expect(formatted).not.toContain("### Exclude A");
  });

  it("merges peer-to-peer edits commutatively and keeps deletions from resurrecting", () => {
    const baseA = makeRule({
      id: GlobalPromptRuleId.make("a"),
      name: "Rule A",
      content: "v1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const baseB = makeRule({
      id: GlobalPromptRuleId.make("b"),
      name: "Rule B",
      content: "b1",
      createdAt: "2026-01-01T00:01:00.000Z",
      updatedAt: "2026-01-01T00:01:00.000Z",
    });

    // Device 1 edits A and deletes B while Device 2 is offline and creates C.
    let device1: readonly GlobalPromptRule[] = [baseA, baseB];
    device1 = upsertGlobalPromptRule(
      device1,
      { ...baseA, content: "v2", updatedAt: "2026-01-02T00:00:00.000Z" },
      Date.parse("2026-01-03T00:00:00.000Z"),
    );
    device1 = deleteGlobalPromptRule(
      device1,
      baseB.id,
      "2026-01-02T01:00:00.000Z",
      Date.parse("2026-01-03T00:00:00.000Z"),
    );

    const ruleC = makeRule({
      id: GlobalPromptRuleId.make("c"),
      name: "Rule C",
      content: "c1",
      createdAt: "2026-01-02T02:00:00.000Z",
      updatedAt: "2026-01-02T02:00:00.000Z",
    });
    const device2: readonly GlobalPromptRule[] = [baseA, baseB, ruleC];

    const nowMs = Date.parse("2026-01-03T00:00:00.000Z");
    const merged12 = mergeGlobalPromptRules([device1, device2], { nowMs });
    const merged21 = mergeGlobalPromptRules([device2, device1], { nowMs });

    expect(areGlobalPromptRuleListsEqual(merged12, merged21)).toBe(true);
    expect(visibleGlobalPromptRules(merged12).map((r) => [r.id, r.content])).toEqual([
      ["a", "v2"],
      ["c", "c1"],
    ]);
    // Tombstone for B is retained until retention expires.
    expect(merged12.find((r) => r.id === "b")?.deletedAt).toBe("2026-01-02T01:00:00.000Z");

    // Expired tombstones are pruned cleanly.
    const afterRetention = mergeGlobalPromptRules([merged12], {
      nowMs: Date.parse("2026-06-01T00:00:00.000Z"),
    });
    expect(afterRetention.find((r) => r.id === "b")).toBeUndefined();
  });

  it("merges globalPrompts patches in applyServerSettingsPatch without losing concurrent rules", () => {
    const rule1 = makeRule({
      id: GlobalPromptRuleId.make("r1"),
      name: "One",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    const rule2 = makeRule({
      id: GlobalPromptRuleId.make("r2"),
      name: "Two",
      createdAt: "2026-01-02T00:01:00.000Z",
      updatedAt: "2026-01-02T00:01:00.000Z",
    });

    const withOne = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      globalPrompts: [rule1],
    });
    const withTwo = applyServerSettingsPatch(withOne, {
      globalPrompts: [rule2],
    });
    expect(withTwo.globalPrompts.map((r) => r.id)).toEqual(["r1", "r2"]);
  });

  it("splits multi-byte UTF-8 text within byte caps without breaking characters", () => {
    const text = `${"中文规则测试内容。".repeat(300)}\n${"🚀emoji".repeat(100)}`;
    const chunks = splitTextIntoUtf8Chunks(text, 4000);
    expect(chunks.length).toBeGreaterThan(1);
    const encoder = new TextEncoder();
    for (const chunk of chunks) {
      expect(encoder.encode(chunk).byteLength).toBeLessThanOrEqual(4000);
    }
    expect(chunks.join("")).toBe(text);
  });
});
