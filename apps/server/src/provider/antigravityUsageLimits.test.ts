import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type * as AntigravityInstallation from "./AntigravityInstallation.ts";
import {
  makeAntigravityUsageProbe,
  parseAntigravityCliUsageOutput,
} from "./antigravityUsageLimits.ts";

const sampleCliJson = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response:
    "Gemini Models\tWeekly Limit Remaining\t97%\t2026-12-07T13:04:00Z\nGemini Models\tFive Hour Limit Remaining\t88%\t2026-11-30T18:04:00Z\n",
  duration_seconds: 0,
  num_turns: 0,
  usage: {
    input_tokens: 0,
    output_tokens: 0,
    thinking_tokens: 0,
    cache_read_tokens: 0,
    total_tokens: 0,
  },
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              description: "You have used some of your weekly limit.",
              window: "weekly",
              remaining_fraction: 0.96,
              reset_time: "2026-12-07T13:04:00Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              description: "You have used some of your 5-hour limit.",
              window: "5h",
              remaining_fraction: 0.88,
              reset_time: "2026-11-30T18:04:00Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
});

describe("parseAntigravityCliUsageOutput", () => {
  it.effect("maps Gemini and 3p buckets and omits epoch-0 untouched reset times", () =>
    Effect.gen(function* () {
      const requestedAt = Date.parse("2026-11-30T16:56:00.000Z");
      const windows = yield* parseAntigravityCliUsageOutput(sampleCliJson, requestedAt);
      expect(windows).toHaveLength(4);
      expect(windows[0]).toMatchObject({
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        kind: "weekly",
        resetsAt: "2026-12-07T13:04:00.000Z",
        windowDurationMins: 7 * 24 * 60,
      });
      expect(windows[0]?.usedPercent).toBeCloseTo(4, 5);
      expect(windows[1]).toMatchObject({
        id: "gemini-5h",
        label: "Gemini · 5-hour",
        kind: "session",
        resetsAt: "2026-11-30T18:04:00.000Z",
        windowDurationMins: 5 * 60,
      });
      expect(windows[1]?.usedPercent).toBeCloseTo(12, 5);
      expect(windows[2]).toEqual({
        id: "3p-weekly",
        label: "Claude & GPT (shared) · Weekly",
        kind: "weekly",
        usedPercent: 0,
        windowDurationMins: 7 * 24 * 60,
      });
      expect(windows[3]).toEqual({
        id: "3p-5h",
        label: "Claude & GPT (shared) · 5-hour",
        kind: "session",
        usedPercent: 0,
        windowDurationMins: 5 * 60,
      });
    }),
  );

  it.effect(
    "drops rolling full-window reset times for untouched buckets and skips disabled ones",
    () =>
      Effect.gen(function* () {
        const requestedAt = Date.parse("2026-11-30T12:00:00.000Z");
        const payload = JSON.stringify({
          status: "SUCCESS",
          command: {
            name: "usage",
            data: {
              groups: [
                {
                  name: "Gemini Argon",
                  buckets: [
                    {
                      id: "gemini-argon-5h",
                      window: "5h",
                      remaining_fraction: 1,
                      reset_time: "2026-11-30T17:00:00Z",
                    },
                    {
                      id: "gemini-disabled-5h",
                      window: "5h",
                      remaining_fraction: 0.5,
                      disabled: true,
                    },
                  ],
                },
              ],
            },
          },
        });
        const windows = yield* parseAntigravityCliUsageOutput(
          `notice line\n${payload}\n`,
          requestedAt,
        );
        expect(windows).toEqual([
          {
            id: "gemini-argon-5h",
            label: "Gemini Argon · 5-hour",
            kind: "session",
            usedPercent: 0,
            windowDurationMins: 300,
          },
        ]);
      }),
  );
});

it.layer(NodeServices.layer)("makeAntigravityUsageProbe", (it) => {
  const makeMockInstallation = (
    executablePath: string,
    onAcquire?: () => void,
  ): AntigravityInstallation.AntigravityInstallation["Service"] =>
    ({
      managedDirectory: "/tmp",
      resolve: () => Effect.die("unused"),
      acquire: () =>
        Effect.sync(() => {
          onAcquire?.();
          return {
            executablePath,
            source: "managed",
            version: "1.5.12",
            managedVersionDirectory: null,
          } satisfies AntigravityInstallation.AntigravityExecutable;
        }),
      compatibility: () => Effect.undefined,
      start: Effect.die("unused"),
      cancel: () => Effect.die("unused"),
      state: Effect.die("unused"),
      changes: Effect.die("unused") as never,
      checkForUpdate: Effect.void,
      remove: () => Effect.void,
    }) satisfies AntigravityInstallation.AntigravityInstallation["Service"];

  it.effect("returns unsupported without spawning when no sign-in marker exists", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-test-" });
      let acquired = 0;
      const probe = yield* makeAntigravityUsageProbe({
        profileDirectory: path.join(root, "profile"),
        runtimeTempDirectory: path.join(root, "tmp"),
        authMethod: "oauth-personal",
        processEnvironment: process.env,
        installation: makeMockInstallation("/nonexistent/agy", () => {
          acquired += 1;
        }),
      });
      const result = yield* probe.probe;
      expect(acquired).toBe(0);
      expect(result.unavailable?.reason).toBe("unsupported");
      expect(result.windows).toEqual([]);
    }),
  );

  it.effect("reads quota windows from the official CLI binary when signed in", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-test-" });
      const profileDirectory = path.join(root, "profile");
      yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp", "cache"), {
        recursive: true,
      });
      yield* fs.writeFileString(
        path.join(profileDirectory, "antigravity-acp", "cache", "acp-auth-state.json"),
        JSON.stringify({ methodId: "oauth-personal" }),
      );
      const fakeCli = path.join(root, "agy");
      const jsonFile = path.join(root, "usage.json");
      yield* fs.writeFileString(jsonFile, sampleCliJson);
      yield* fs.writeFileString(fakeCli, `#!/bin/sh\ncat ${JSON.stringify(jsonFile)}\n`);
      yield* fs.chmod(fakeCli, 0o755);

      const probe = yield* makeAntigravityUsageProbe({
        profileDirectory,
        runtimeTempDirectory: path.join(root, "tmp"),
        authMethod: "oauth-personal",
        processEnvironment: process.env,
        installation: makeMockInstallation(fakeCli),
      });
      const result = yield* probe.probe;
      expect(result.unavailable).toBeUndefined();
      expect(result.windows.map((window) => window.id)).toEqual([
        "3p-5h",
        "gemini-5h",
        "3p-weekly",
        "gemini-weekly",
      ]);
    }),
  );

  it.effect("fails fast as unsupported when the CLI prompts for authentication", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-test-" });
      const profileDirectory = path.join(root, "profile");
      yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp", "cache"), {
        recursive: true,
      });
      yield* fs.writeFileString(
        path.join(profileDirectory, "antigravity-acp", "cache", "acp-auth-state.json"),
        JSON.stringify({ methodId: "oauth-personal" }),
      );
      const fakeCli = path.join(root, "agy-auth");
      yield* fs.writeFileString(
        fakeCli,
        "#!/bin/sh\necho 'Authentication required. Please visit the URL to log in:'\nsleep 30\n",
      );
      yield* fs.chmod(fakeCli, 0o755);

      const probe = yield* makeAntigravityUsageProbe({
        profileDirectory,
        runtimeTempDirectory: path.join(root, "tmp"),
        authMethod: "oauth-personal",
        processEnvironment: process.env,
        installation: makeMockInstallation(fakeCli),
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          yield* ChildProcessSpawner.ChildProcessSpawner,
        ),
      );
      const result = yield* probe.probe;
      expect(result.unavailable?.reason).toBe("unsupported");
      expect(result.windows).toEqual([]);
    }),
  );
});
