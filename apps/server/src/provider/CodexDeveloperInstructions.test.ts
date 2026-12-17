import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  buildCodexGlobalPromptAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexGlobalPromptAdditionalContext", () => {
  it("splits long multi-byte global instructions into Codex-safe additionalContext entries", () => {
    const longPrompt = `<t3_user_global_instructions>\n${"全局规则：请始终使用中文回复并保持简洁。\n".repeat(120)}</t3_user_global_instructions>`;
    const context = buildCodexGlobalPromptAdditionalContext(longPrompt);
    NodeAssert.ok(context !== undefined);
    const entries = Object.entries(context);
    NodeAssert.ok(entries.length > 1);
    for (const [key, entry] of entries) {
      NodeAssert.match(key, /^t3_code_global_prompt_\d{2}$/);
      NodeAssert.equal(entry.kind, "application");
      NodeAssert.ok(
        Buffer.byteLength(entry.value, "utf8") <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
      );
    }
    NodeAssert.equal(entries.map(([, entry]) => entry.value).join(""), longPrompt);
  });
});

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});
