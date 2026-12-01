import type { AntigravitySettings, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type * as AntigravityInstallation from "./AntigravityInstallation.ts";

const USAGE_CLI_ARGS = [
  "-p",
  "/usage",
  "--output-format",
  "json",
  "--print-timeout",
  "25s",
] as const;
const USAGE_PROBE_TIMEOUT = "30 seconds";
const MAX_OUTPUT_BYTES = 1024 * 1024;

const SUMMARY_WINDOW_MINS = new Map<string, number>([
  ["5h", 5 * 60],
  ["weekly", 7 * 24 * 60],
]);

const AUTH_REQUIRED_MARKERS = ["Authentication required", "https://accounts.google.com/"] as const;

const REMOVED_ENV_KEYS = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "BROWSER",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
  "CHROME_CRASHPAD_PIPE_NAME",
]);

const CliUsageBucket = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.optional(Schema.Number),
  reset_time: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
});

const CliUsageGroup = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  buckets: Schema.optional(Schema.Array(CliUsageBucket)),
});

const CliUsageResponse = Schema.Struct({
  status: Schema.optional(Schema.String),
  command: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      data: Schema.optional(
        Schema.Struct({
          groups: Schema.optional(Schema.Array(CliUsageGroup)),
          buckets: Schema.optional(Schema.Array(CliUsageBucket)),
        }),
      ),
    }),
  ),
});

const decodeCliUsageResponse = Schema.decodeEffect(Schema.fromJsonString(CliUsageResponse));

class AntigravityUsageSignInRequired extends Schema.TaggedError<AntigravityUsageSignInRequired>()(
  "AntigravityUsageSignInRequired",
  {},
) {}

class AntigravityUsageOutputError extends Schema.TaggedError<AntigravityUsageOutputError>()(
  "AntigravityUsageOutputError",
  { detail: Schema.String },
) {}

function formatResetIso(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = DateTime.make(value);
  if (Option.isNone(parsed)) return undefined;
  // Untouched buckets can return Unix epoch (1970-01-01T00:00:00Z) as a sentinel.
  if (DateTime.toEpochMillis(parsed.value) <= 0) return undefined;
  return DateTime.formatIso(parsed.value);
}

function summaryResetTime(
  bucket: typeof CliUsageBucket.Type,
  windowDurationMins: number | undefined,
  requestedAt: number,
): string | undefined {
  const formatted = formatResetIso(bucket.reset_time);
  if (formatted === undefined) return undefined;
  // Untouched summary buckets can also report a rolling full-window reset.
  const untouched =
    bucket.remaining_fraction === 1 &&
    bucket.description === undefined &&
    windowDurationMins !== undefined &&
    Math.abs(Date.parse(formatted) - requestedAt - windowDurationMins * 60_000) <= 60_000;
  return untouched ? undefined : formatted;
}

function extractJsonObject(stdout: string): string {
  const trimmed = stdout.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed;
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return trimmed.slice(start, end + 1);
  }
  return trimmed;
}

function cliUsageWindows(
  response: typeof CliUsageResponse.Type,
  requestedAt: number,
): ServerProviderUsageWindow[] {
  if (response.status !== undefined && response.status !== "SUCCESS") {
    return [];
  }
  const data = response.command?.data;
  if (!data) return [];
  const windows = new Map<string, ServerProviderUsageWindow>();
  const groups = data.groups?.some((group) => group.buckets?.length)
    ? data.groups
    : [{ buckets: data.buckets }];
  for (const group of groups ?? []) {
    for (const bucket of group.buckets ?? []) {
      if (bucket.disabled) continue;
      if (bucket.remaining_fraction === undefined || !Number.isFinite(bucket.remaining_fraction)) {
        continue;
      }
      // Argon and Carbon are metered separately from the default Gemini buckets.
      const family = bucket.id.startsWith("gemini-argon-")
        ? group.name?.trim() || "Gemini Argon"
        : bucket.id.startsWith("gemini-carbon-")
          ? group.name?.trim() || "Gemini Carbon"
          : bucket.id.startsWith("gemini-")
            ? "Gemini"
            : bucket.id.startsWith("3p-")
              ? "Claude & GPT (shared)"
              : group.name?.trim() || bucket.id;
      const weekly = bucket.window === "weekly";
      const session = bucket.window === "5h";
      const windowDurationMins = SUMMARY_WINDOW_MINS.get(bucket.window ?? "");
      const resetsAt = summaryResetTime(bucket, windowDurationMins, requestedAt);
      const window: ServerProviderUsageWindow = {
        id: bucket.id,
        label: `${family} · ${weekly ? "Weekly" : session ? "5-hour" : bucket.name?.trim() || "Quota"}`,
        kind: weekly ? "weekly" : session ? "session" : "other",
        usedPercent: (1 - Math.max(0, Math.min(1, bucket.remaining_fraction))) * 100,
        ...(resetsAt ? { resetsAt } : {}),
        ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
      };
      windows.set(window.id, window);
    }
  }
  return [...windows.values()];
}

/** Parse JSON output from `agy -p /usage --output-format json` into T3 usage windows. */
export const parseAntigravityCliUsageOutput = (stdout: string, requestedAt: number) =>
  decodeCliUsageResponse(extractJsonObject(stdout)).pipe(
    Effect.map((response) => cliUsageWindows(response, requestedAt)),
  );

function containsAuthRequiredMarker(text: string): boolean {
  return AUTH_REQUIRED_MARKERS.some((marker) => text.includes(marker));
}

function buildUsageCliEnvironment(input: {
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly profileDirectory: string;
  readonly tempDirectory: string;
  readonly platform: NodeJS.Platform;
}): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(input.baseEnv)) {
    if (!REMOVED_ENV_KEYS.has(key.toUpperCase())) {
      environment[key] = value;
    }
  }
  return {
    ...environment,
    GEMINI_HOME: input.profileDirectory,
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    NO_COLOR: "1",
    PYTHONUNBUFFERED: "1",
    ...(input.platform === "win32"
      ? { TEMP: input.tempDirectory, TMP: input.tempDirectory }
      : { TMPDIR: input.tempDirectory }),
  };
}

export const makeAntigravityUsageProbe = Effect.fn("makeAntigravityUsageProbe")(function* (input: {
  readonly profileDirectory: string;
  readonly runtimeTempDirectory: string;
  readonly authMethod: AntigravitySettings["authMethod"];
  readonly binaryPath?: string | undefined;
  readonly processEnvironment: NodeJS.ProcessEnv;
  readonly installation: AntigravityInstallation.AntigravityInstallation["Service"];
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;

  const signInMarkers = [
    path.join(input.profileDirectory, "antigravity-acp", "cache", "acp-auth-state.json"),
    path.join(input.profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
    path.join(input.profileDirectory, "antigravity-acp", "acp_token.json"),
  ] as const;

  const hasSavedSignIn = Effect.gen(function* () {
    for (const marker of signInMarkers) {
      if (yield* fs.exists(marker)) return true;
    }
    return false;
  });

  const read = Effect.gen(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business") {
      return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    }
    if (!(yield* hasSavedSignIn)) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: "Sign in with Google to see Antigravity limits.",
      });
    }

    const { stdout, exitCode, requestedAt } = yield* Effect.scoped(
      Effect.gen(function* () {
        const executable = yield* input.installation.acquire(
          input.binaryPath,
          input.processEnvironment,
        );
        yield* fs.makeDirectory(input.runtimeTempDirectory, { recursive: true, mode: 0o700 });
        const tempDirectory = yield* fs.makeTempDirectoryScoped({
          directory: input.runtimeTempDirectory,
          prefix: "usage-",
        });
        const cwd = yield* fs.makeTempDirectoryScoped({
          directory: tempDirectory,
          prefix: "cwd-",
        });
        const env = buildUsageCliEnvironment({
          baseEnv: input.processEnvironment,
          profileDirectory: input.profileDirectory,
          tempDirectory,
          platform,
        });
        const startedAt = yield* Clock.currentTimeMillis;
        const child = yield* spawner.spawn(
          ChildProcess.make(executable.executablePath, [...USAGE_CLI_ARGS], {
            cwd,
            env,
            extendEnv: false,
            shell: false,
            stdin: "ignore",
          }),
        );
        yield* Effect.addFinalizer(() =>
          child.kill({ forceKillAfter: "1 second" }).pipe(Effect.ignore),
        );

        const collectStdout = Effect.gen(function* () {
          let bytes = 0;
          let text = "";
          yield* child.stdout.pipe(
            Stream.mapEffect((chunk) =>
              Effect.gen(function* () {
                bytes += chunk.byteLength;
                if (bytes > MAX_OUTPUT_BYTES) {
                  return yield* new AntigravityUsageOutputError({
                    detail: "Antigravity CLI usage output exceeded 1 MiB.",
                  });
                }
                return chunk;
              }),
            ),
            Stream.decodeText(),
            Stream.runForEach((chunk) =>
              Effect.gen(function* () {
                text += chunk;
                if (containsAuthRequiredMarker(text)) {
                  return yield* new AntigravityUsageSignInRequired();
                }
              }),
            ),
          );
          return text;
        });

        const watchStderr = Effect.gen(function* () {
          let tail = "";
          yield* child.stderr.pipe(
            Stream.decodeText(),
            Stream.runForEach((chunk) =>
              Effect.gen(function* () {
                tail = (tail + chunk).slice(-4_096);
                if (containsAuthRequiredMarker(tail)) {
                  return yield* new AntigravityUsageSignInRequired();
                }
              }),
            ),
          );
        });

        const [collectedStdout, , code] = yield* Effect.all(
          [collectStdout, watchStderr, child.exitCode],
          { concurrency: "unbounded" },
        );
        return {
          stdout: collectedStdout,
          exitCode: Number(code),
          requestedAt: startedAt,
        };
      }),
    );

    if (exitCode !== 0) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Could not read Antigravity limits. Refresh provider status to retry.",
      });
    }

    const windows = yield* parseAntigravityCliUsageOutput(stdout, requestedAt);
    if (windows.length === 0) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Antigravity did not return usable quota information.",
      });
    }
    return makeUsageLimits({ checkedAt, windows });
  });

  const probe = read.pipe(
    Effect.timeout(USAGE_PROBE_TIMEOUT),
    Effect.catchTags({
      AntigravityUsageSignInRequired: Effect.fn("AntigravityUsageSignInRequired")(function* () {
        return makeUnavailableUsageLimits({
          checkedAt: DateTime.formatIso(yield* DateTime.now),
          reason: "unsupported",
          message: "Sign in with Google to see Antigravity limits.",
        });
      }),
    }),
    Effect.catch(() =>
      Effect.gen(function* () {
        return makeUnavailableUsageLimits({
          checkedAt: DateTime.formatIso(yield* DateTime.now),
          reason: "probeFailed",
          message: "Could not read Antigravity limits. Refresh provider status to retry.",
        });
      }),
    ),
  );

  return {
    probe,
    clear: Effect.void,
  };
});
