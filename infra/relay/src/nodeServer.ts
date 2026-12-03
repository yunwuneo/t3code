// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off globalConsole:off
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeHttp2 from "node:http2";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import * as CloudflareCredentials from "@distilled.cloud/cloudflare/Credentials";
import * as CloudflareDns from "@distilled.cloud/cloudflare/dns";
import * as CloudflareRetry from "@distilled.cloud/cloudflare/Retry";
import * as CloudflareZeroTrust from "@distilled.cloud/cloudflare/zero-trust";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as PgClient from "@effect/sql-pg/PgClient";
import { RelayApi, T3CHAT_PLAN_TUNNEL_LIMITS } from "@t3tools/contracts/relay";
import { count, eq, ne, sql } from "drizzle-orm";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Base64 from "effect/encoding/Base64";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiScalar from "effect/http-api/HttpApiScalar";
import * as Etag from "effect/http/Etag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as SqlError from "effect/sql/SqlError";

import * as RelayConfiguration from "./Config.ts";
import * as WebCrypto from "./WebCrypto.ts";
import * as AccountDeletion from "./accounts/AccountDeletion.ts";
import * as AccountEmails from "./accounts/AccountEmails.ts";
import * as AgentActivityPublisher from "./agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "./agentActivity/AgentActivityRows.ts";
import * as ApnsClient from "./agentActivity/ApnsClient.ts";
import * as ApnsDeliveries from "./agentActivity/ApnsDeliveries.ts";
import * as ApnsDeliveryQueue from "./agentActivity/ApnsDeliveryQueue.ts";
import type { SignedApnsDeliveryJob } from "./agentActivity/apnsDeliveryJobs.ts";
import * as ApnsProviderTokens from "./agentActivity/ApnsProviderTokens.ts";
import * as DeliveryAttempts from "./agentActivity/DeliveryAttempts.ts";
import * as Devices from "./agentActivity/Devices.ts";
import * as FcmAssertionSigner from "./agentActivity/FcmAssertionSigner.ts";
import * as FcmClient from "./agentActivity/FcmClient.ts";
import * as FcmDeliveries from "./agentActivity/FcmDeliveries.ts";
import * as FcmDeliveryQueueSender from "./agentActivity/FcmDeliveryQueueSender.ts";
import * as LiveActivities from "./agentActivity/LiveActivities.ts";
import * as MobileRegistrations from "./agentActivity/MobileRegistrations.ts";
import * as CloudMintSigner from "./auth/CloudMintSigner.ts";
import * as DpopProofs from "./auth/DpopProofs.ts";
import * as RelayTokens from "./auth/RelayTokens.ts";
import * as RelayDb from "./db.ts";
import * as CloudflareApiPause from "./environments/CloudflareApiPause.ts";
import * as EnvironmentConnector from "./environments/EnvironmentConnector.ts";
import * as EnvironmentCredentials from "./environments/EnvironmentCredentials.ts";
import * as EnvironmentLinker from "./environments/EnvironmentLinker.ts";
import * as EnvironmentLinks from "./environments/EnvironmentLinks.ts";
import * as EnvironmentPublishSignatures from "./environments/EnvironmentPublishSignatures.ts";
import * as ManagedEndpointAllocations from "./environments/ManagedEndpointAllocations.ts";
import * as ManagedEndpointProvider from "./environments/ManagedEndpointProvider.ts";
import * as ManagedEndpointReaper from "./environments/ManagedEndpointReaper.ts";
import * as ManagedTunnelLimits from "./environments/ManagedTunnelLimits.ts";
import * as HeldHooks from "./hooks/HeldHooks.ts";
import * as HookForwarder from "./hooks/HookForwarder.ts";
import * as HookInbox from "./hooks/HookInbox.ts";
import type { HeldHook } from "./hooks/HookInboxStore.ts";
import { sendUpstream, TUNNEL_OFFLINE_STATUS } from "./hooks/upstream.ts";
import * as RelayHttpApi from "./http/Api.ts";
import {
  RELAY_HTTP_ROUTER_CONFIG,
  traceRelayHttpRequestWith,
  withoutCapturedParentSpan,
} from "./http/Api.ts";
import * as MobileTelemetry from "./mobileTelemetry/MobileTelemetry.ts";
import * as Observability from "./observability.ts";
import { relayManagedEndpointAllocations, relayManagedTunnelLimits } from "./persistence/schema.ts";
import * as T3ChatAccounts from "./t3chat/T3ChatAccounts.ts";

const layerWebcrypto = Layer.mergeAll(
  Digest.layerWebCrypto,
  Mac.layerWebCrypto,
  Signature.layerWebCrypto,
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

const layerHttpPlatformNotSupported = Layer.succeed(HttpPlatform.HttpPlatform, {
  platform: "web",
  compression: {
    algorithms: new Set<HttpPlatform.CompressionAlgorithm>(),
    compressResponse: (response) => Effect.succeed(response),
  },
  fileResponse: Effect.fn("HttpPlatform.fileResponse")(function () {
    return Effect.die("Relay API does not serve filesystem responses");
  }),
  fileWebResponse: Effect.fn("HttpPlatform.fileWebResponse")(function () {
    return Effect.die("Relay API does not serve file responses");
  }),
});

const layerRelayApi = Layer.mergeAll(
  RelayHttpApi.layerHealthApi,
  RelayHttpApi.layerMetadataApi,
  RelayHttpApi.layerMobileApi,
  RelayHttpApi.layerClientApi,
  RelayHttpApi.layerTokenApi,
  RelayHttpApi.layerDpopClientApi,
  RelayHttpApi.layerServerApi,
);

function normalizeHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/\.$/u, "")
    .replace(/^\[(.*)\]$/u, "$1");
}

function readOptionalEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value && value.length > 0 ? value : undefined;
}

function requireEnv(name: string): string {
  const value = readOptionalEnv(name);
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const CLOUDFLARE_PAUSE_REFRESH_MILLIS = 5_000;
const CLOUDFLARE_DEFAULT_RATE_LIMIT_PAUSE_MS = 30_000;
const CLOUDFLARE_MAX_RATE_LIMIT_PAUSE_MS = 120_000;

const withoutRateLimitRetries: CloudflareRetry.Factory = (lastError) => {
  const defaults = CloudflareRetry.makeDefault(lastError);
  return {
    ...defaults,
    while: (error) =>
      !ManagedEndpointProvider.isCloudflareRateLimited(error) && (defaults.while?.(error) ?? false),
  };
};

function makeSelfHostedCloudflareProviderLayer(input: {
  readonly apiToken: Redacted.Redacted<string>;
  readonly accountId: string;
  readonly zoneId: string;
}) {
  const credentialsLayer = CloudflareCredentials.fromApiToken({ apiToken: input.apiToken });
  let pausedUntilMillis = 0;
  let checkedAtMillis = Number.NEGATIVE_INFINITY;

  return ManagedEndpointProvider.layer.pipe(
    Layer.provideMerge(
      Layer.unwrap(
        Effect.gen(function* () {
          const pause = yield* CloudflareApiPause.CloudflareApiPause;
          const random = yield* SecureRandom.SecureRandom;

          const recordRateLimit = Effect.fn("relay.cloudflare_api_pause.rate_limited")(function* (
            cause: unknown,
          ) {
            const retryMs =
              ManagedEndpointProvider.cloudflareRetryAfterMillis(cause) ??
              CLOUDFLARE_DEFAULT_RATE_LIMIT_PAUSE_MS;
            const pauseMillis = Math.min(retryMs, CLOUDFLARE_MAX_RATE_LIMIT_PAUSE_MS);
            const until = (yield* Clock.currentTimeMillis) + pauseMillis;
            pausedUntilMillis = Math.max(pausedUntilMillis, until);
            yield* pause.pauseUntil(until);
          });

          const gate = Effect.fn("relay.cloudflare_api_pause.gate")(function* <A, E>(
            call: Effect.Effect<A, E, CloudflareCredentials.Credentials | HttpClient.HttpClient>,
            timeout: Duration.Input = "8 seconds",
          ) {
            const now = yield* Clock.currentTimeMillis;
            if (
              now >= pausedUntilMillis &&
              now - checkedAtMillis >= CLOUDFLARE_PAUSE_REFRESH_MILLIS
            ) {
              checkedAtMillis = now;
              const shared = yield* pause.pausedUntilMillis;
              pausedUntilMillis = Math.max(pausedUntilMillis, shared);
            }
            if (now < pausedUntilMillis) {
              return yield* new ManagedEndpointProvider.CloudflareApiPaused({
                retryAfterMillis: pausedUntilMillis - now,
              });
            }
            return yield* call.pipe(
              Effect.provideService(CloudflareRetry.Retry, withoutRateLimitRetries),
              Effect.provide(Layer.merge(credentialsLayer, FetchHttpClient.layer)),
              Effect.timeout(timeout),
              Effect.tapError((cause) =>
                ManagedEndpointProvider.isCloudflareRateLimited(cause)
                  ? recordRateLimit(cause)
                  : Effect.void,
              ),
            );
          });

          return Layer.mergeAll(
            ManagedEndpointProvider.layerTunnelClient({
              get: (tunnelId) =>
                gate(
                  CloudflareZeroTrust.getTunnelCloudflared({
                    accountId: input.accountId,
                    tunnelId,
                  }),
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "get",
                        tunnelId,
                        cause,
                      }),
                  ),
                ),
              list: (request, options) =>
                gate(
                  CloudflareZeroTrust.listTunnelCloudflareds({
                    accountId: input.accountId,
                    ...request,
                  }),
                  options?.timeout,
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "list",
                        ...(request.name === undefined ? {} : { tunnelName: request.name }),
                        cause,
                      }),
                  ),
                ),
              create: (request) =>
                gate(
                  CloudflareZeroTrust.createTunnelCloudflared({
                    accountId: input.accountId,
                    ...request,
                  }),
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "create",
                        tunnelName: request.name,
                        cause,
                      }),
                  ),
                ),
              putConfiguration: (tunnelId, config) =>
                gate(
                  CloudflareZeroTrust.putTunnelCloudflaredConfiguration({
                    accountId: input.accountId,
                    tunnelId,
                    config,
                  }),
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "put-configuration",
                        tunnelId,
                        cause,
                      }),
                  ),
                ),
              getConfiguration: (tunnelId) =>
                gate(
                  CloudflareZeroTrust.getTunnelCloudflaredConfiguration({
                    accountId: input.accountId,
                    tunnelId,
                  }),
                ).pipe(
                  Effect.map(({ config }) => ({ ingress: config?.ingress ?? [] })),
                  Effect.catchTags({
                    TunnelConfigurationNotFound: () => Effect.succeed({ ingress: [] }),
                  }),
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "get-configuration",
                        tunnelId,
                        cause,
                      }),
                  ),
                ),
              getToken: (tunnelId) =>
                gate(
                  CloudflareZeroTrust.getTunnelCloudflaredToken({
                    accountId: input.accountId,
                    tunnelId,
                  }),
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "get-token",
                        tunnelId,
                        cause,
                      }),
                  ),
                ),
              delete: (tunnelId) =>
                gate(
                  CloudflareZeroTrust.deleteTunnelCloudflared({
                    accountId: input.accountId,
                    tunnelId,
                  }),
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "delete",
                        tunnelId,
                        cause,
                      }),
                  ),
                ),
              disconnect: (tunnelId) =>
                random.randomBytes(32).pipe(
                  Effect.flatMap((secret) =>
                    gate(
                      CloudflareZeroTrust.patchTunnelCloudflared({
                        accountId: input.accountId,
                        tunnelId,
                        tunnelSecret: Base64.encode(secret),
                      }).pipe(
                        Effect.andThen(
                          CloudflareZeroTrust.deleteTunnelCloudflaredConnection({
                            accountId: input.accountId,
                            tunnelId,
                          }),
                        ),
                      ),
                    ),
                  ),
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "disconnect",
                        tunnelId,
                        cause,
                      }),
                  ),
                ),
            }),
            ManagedEndpointProvider.layerDnsClient({
              listRecords: (hostname) =>
                gate(
                  CloudflareDns.listRecords({
                    zoneId: input.zoneId,
                    search: hostname,
                  }),
                ).pipe(
                  Effect.map((response) =>
                    response.result.filter(
                      (record): record is typeof record & { readonly id: string } =>
                        typeof record.id === "string" &&
                        normalizeHostname(record.name) === normalizeHostname(hostname),
                    ),
                  ),
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointDnsClientError({
                        operation: "list-records",
                        hostname,
                        cause,
                      }),
                  ),
                ),
              createRecord: (request) =>
                gate(
                  CloudflareDns.createRecord({
                    zoneId: input.zoneId,
                    ...request,
                  }),
                ).pipe(
                  Effect.map((response) => ({ id: response.id })),
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointDnsClientError({
                        operation: "create-record",
                        hostname: request.name,
                        cause,
                      }),
                  ),
                ),
              updateRecord: (dnsRecordId, request) =>
                gate(
                  CloudflareDns.updateRecord({
                    zoneId: input.zoneId,
                    dnsRecordId,
                    ...request,
                  }),
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointDnsClientError({
                        operation: "update-record",
                        hostname: request.name,
                        dnsRecordId,
                        cause,
                      }),
                  ),
                ),
              deleteRecord: (dnsRecordId) =>
                gate(
                  CloudflareDns.deleteRecord({
                    zoneId: input.zoneId,
                    dnsRecordId,
                  }),
                ).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ManagedEndpointProvider.ManagedEndpointDnsClientError({
                        operation: "delete-record",
                        dnsRecordId,
                        cause,
                      }),
                  ),
                ),
            }),
          );
        }),
      ),
    ),
  );
}

const MANAGED_TUNNEL_PENDING_WINDOW_MINUTES = 15;

function makeSelfHostedTunnelLimitsLayer(defaultMaxTunnels: number) {
  return Layer.effect(
    ManagedTunnelLimits.ManagedTunnelLimits,
    Effect.gen(function* () {
      const db = yield* RelayDb.RelayDb;
      const t3Chat = yield* T3ChatAccounts.T3ChatAccounts;

      const t3ChatTunnelLimit = (userId: string) =>
        t3Chat.getLink({ userId }).pipe(
          Effect.map((link) =>
            link && link.plan !== "free" ? T3CHAT_PLAN_TUNNEL_LIMITS[link.plan] : 0,
          ),
          Effect.orElseSucceed(() => 0),
        );

      const loadOverride = (userId: string) =>
        db
          .select({ maxTunnels: relayManagedTunnelLimits.maxTunnels })
          .from(relayManagedTunnelLimits)
          .where(eq(relayManagedTunnelLimits.userId, userId))
          .limit(1)
          .pipe(
            Effect.map((rows) => rows[0]?.maxTunnels ?? null),
            Effect.mapError(
              (cause) =>
                new ManagedTunnelLimits.ManagedTunnelLimitPersistenceError({
                  operation: "load-limit",
                  userId,
                  cause,
                }),
            ),
          );

      return ManagedTunnelLimits.ManagedTunnelLimits.of({
        getOverride: Effect.fn("relay.managed_tunnel_limits.get_override")(function* (input) {
          const override = yield* loadOverride(input.userId);
          return override ?? defaultMaxTunnels;
        }),
        withCapacity: Effect.fn("relay.managed_tunnel_limits.with_capacity")(function* <A, E, R>(
          input: { readonly userId: string; readonly environmentId: string },
          reserve: Effect.Effect<A, E, R>,
        ): Effect.fn.Return<
          A,
          | E
          | ManagedTunnelLimits.ManagedTunnelLimitExceeded
          | ManagedTunnelLimits.ManagedTunnelLimitPersistenceError,
          R
        > {
          const checkAndReserve = Effect.gen(function* () {
            yield* db
              .execute(
                sql`select pg_advisory_xact_lock(hashtextextended(${`managed-tunnel-limit:${input.userId}`}, 0))`,
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new ManagedTunnelLimits.ManagedTunnelLimitPersistenceError({
                      operation: "lock-user",
                      userId: input.userId,
                      cause,
                    }),
                ),
              );

            const override = yield* loadOverride(input.userId);
            const baseMaxTunnels = override ?? defaultMaxTunnels;

            const pendingCutoff = DateTime.formatIso(
              DateTime.subtract(yield* DateTime.now, {
                minutes: MANAGED_TUNNEL_PENDING_WINDOW_MINUTES,
              }),
            );
            const countSlots = (environment: typeof eq) =>
              db
                .select({ slots: count() })
                .from(relayManagedEndpointAllocations)
                .where(
                  ManagedTunnelLimits.countedAllocations({
                    ...input,
                    pendingCutoff,
                    environment,
                  }),
                )
                .pipe(
                  Effect.map((rows) => rows[0]?.slots ?? 0),
                  Effect.mapError(
                    (cause) =>
                      new ManagedTunnelLimits.ManagedTunnelLimitPersistenceError({
                        operation: "count-tunnels",
                        userId: input.userId,
                        cause,
                      }),
                  ),
                );

            const activeTunnels = yield* countSlots(ne);
            if (activeTunnels < baseMaxTunnels) return yield* reserve;
            if ((yield* countSlots(eq)) > 0) return yield* reserve;

            const maxTunnels =
              t3Chat.available && override === null
                ? Math.max(baseMaxTunnels, yield* t3ChatTunnelLimit(input.userId))
                : baseMaxTunnels;
            if (activeTunnels >= maxTunnels) {
              return yield* new ManagedTunnelLimits.ManagedTunnelLimitExceeded({
                userId: input.userId,
                environmentId: input.environmentId,
                maxTunnels,
                activeTunnels,
              });
            }
            return yield* reserve;
          });

          return yield* db.$client.withTransaction(checkAndReserve).pipe(
            Effect.mapError((cause) =>
              SqlError.isSqlError(cause)
                ? new ManagedTunnelLimits.ManagedTunnelLimitPersistenceError({
                    operation: "transaction",
                    userId: input.userId,
                    cause,
                  })
                : cause,
            ),
          );
        }),
      });
    }),
  );
}

interface InMemoryHookInboxState {
  baseUrl: string;
  failures: number;
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  items: Array<HeldHook>;
  totalBytes: number;
}

const HOOK_INBOX_TTL_MS = 24 * 60 * 60 * 1000;
const HOOK_INBOX_MAX_REQUESTS = 1_000;
const HOOK_INBOX_MAX_PER_HOOK = 100;
const HOOK_INBOX_MAX_BYTES = 50 * 1_048_576;
const UNREACHABLE_STATUSES = new Set([502, 503, 504, TUNNEL_OFFLINE_STATUS]);
const BUSY_STATUSES = new Set([429, 500]);

function makeInMemoryHookInboxLayer() {
  const states = new Map<string, InMemoryHookInboxState>();

  const retryDelayMs = (failures: number): number => {
    if (failures <= 18) return 10_000;
    return Math.min(30_000 * 2 ** Math.min(failures - 19, 6), 10 * 60_000);
  };

  const schedule = (endpointKey: string, state: InMemoryHookInboxState, delayMs: number) => {
    if (state.timer !== null) {
      clearTimeout(state.timer);
    }
    state.timer = setTimeout(() => {
      state.timer = null;
      void drain(endpointKey);
    }, delayMs);
    state.timer.unref?.();
  };

  const drain = async (endpointKey: string) => {
    const state = states.get(endpointKey);
    if (!state || state.running) return;
    state.running = true;
    try {
      const cutoff = Date.now() - HOOK_INBOX_TTL_MS;
      state.items = state.items.filter((item) => {
        const ts = Date.parse(item.receivedAt);
        if (Number.isFinite(ts) && ts < cutoff) {
          state.totalBytes = Math.max(0, state.totalBytes - item.body.byteLength);
          return false;
        }
        return true;
      });
      if (state.items.length === 0) {
        state.failures = 0;
        return;
      }

      const busyHooks = new Set<string>();
      let delivered = 0;
      let index = 0;
      while (index < state.items.length && delivered < 20) {
        const hook = state.items[index]!;
        if (busyHooks.has(hook.hookKey)) {
          index += 1;
          continue;
        }
        const result = await Effect.runPromise(
          sendUpstream(state.baseUrl, hook).pipe(
            Effect.provide(FetchHttpClient.layer),
            Effect.result,
          ),
        );
        if (!states.has(endpointKey)) return;
        if (Result.isFailure(result) || Option.isNone(result.success)) {
          state.failures += 1;
          schedule(endpointKey, state, retryDelayMs(state.failures));
          return;
        }
        const status = result.success.value.status;
        if (UNREACHABLE_STATUSES.has(status)) {
          state.failures += 1;
          schedule(endpointKey, state, retryDelayMs(state.failures));
          return;
        }
        state.failures = 0;
        if (BUSY_STATUSES.has(status)) {
          busyHooks.add(hook.hookKey);
          index += 1;
          continue;
        }
        state.items.splice(index, 1);
        state.totalBytes = Math.max(0, state.totalBytes - hook.body.byteLength);
        delivered += 1;
      }
      if (state.items.length > 0) {
        schedule(endpointKey, state, delivered === 0 ? 30_000 : 1_000);
      }
    } finally {
      state.running = false;
    }
  };

  return Layer.succeed(HookInbox.HookInbox, {
    hold: Effect.fn("HookInbox.hold")(function* ({ endpointKey, baseUrl, hook }) {
      let state = states.get(endpointKey);
      if (!state) {
        state = { baseUrl, failures: 0, timer: null, running: false, items: [], totalBytes: 0 };
        states.set(endpointKey, state);
      }
      if (state.items.some((item) => item.id === hook.id)) return false;
      if (state.items.length >= HOOK_INBOX_MAX_REQUESTS) return false;
      if (state.totalBytes + hook.body.byteLength > HOOK_INBOX_MAX_BYTES) return false;
      const sameHookCount = state.items.filter((item) => item.hookKey === hook.hookKey).length;
      if (sameHookCount >= HOOK_INBOX_MAX_PER_HOOK) return false;

      state.baseUrl = baseUrl;
      state.items.push(hook);
      state.totalBytes += hook.body.byteLength;
      if (state.timer === null && !state.running) {
        schedule(endpointKey, state, retryDelayMs(state.failures));
      }
      return true;
    }),
    wake: Effect.fn("HookInbox.wake")(function* ({ endpointKey, baseUrl }) {
      const state = states.get(endpointKey);
      if (!state || state.items.length === 0) return false;
      state.baseUrl = baseUrl;
      state.failures = 0;
      schedule(endpointKey, state, 100);
      return true;
    }),
    clear: Effect.fn("HookInbox.clear")(function* ({ endpointKey }) {
      const state = states.get(endpointKey);
      if (state?.timer !== null && state?.timer !== undefined) {
        clearTimeout(state.timer);
      }
      states.delete(endpointKey);
    }),
  });
}

function makeInMemoryRateLimiter(limit: number, periodSeconds: number) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  const periodMs = periodSeconds * 1_000;
  return (key: string): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (buckets.size > 10_000) {
        for (const [k, v] of buckets) {
          if (v.resetAt <= now) buckets.delete(k);
        }
      }
      const existing = buckets.get(key);
      if (!existing || existing.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + periodMs });
        return true;
      }
      if (existing.count >= limit) {
        return false;
      }
      existing.count += 1;
      return true;
    });
}

const layerNoopMobileTelemetry = Layer.succeed(MobileTelemetry.MobileTelemetry, {
  handle: Effect.fn("MobileTelemetry.noop.handle")(function* () {
    return HttpServerResponse.empty({ status: 204 });
  }),
});

const HTTP2_FORBIDDEN_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "host",
]);

const HTTP2_SESSION_IDLE_TIMEOUT_MS = 60_000;

// Apple APNs strictly requires HTTP/2 (ALPN h2); Node 20-24 global fetch defaults to HTTP/1.1 only.
function makeNodeHttp2ClientLayer() {
  return Layer.effect(
    HttpClient.HttpClient,
    Effect.acquireRelease(
      Effect.sync(() => new Map<string, NodeHttp2.ClientHttp2Session>()),
      (sessions) =>
        Effect.sync(() => {
          for (const session of sessions.values()) {
            if (!session.destroyed) {
              session.close();
            }
          }
          sessions.clear();
        }),
    ).pipe(
      Effect.map((sessions) => {
        const evictSession = (origin: string, session: NodeHttp2.ClientHttp2Session) => {
          if (sessions.get(origin) === session) {
            sessions.delete(origin);
          }
        };

        const dropSession = (origin: string, session: NodeHttp2.ClientHttp2Session) => {
          evictSession(origin, session);
          if (!session.destroyed) {
            session.destroy();
          }
        };

        const getSession = (origin: string): NodeHttp2.ClientHttp2Session => {
          const existing = sessions.get(origin);
          if (existing && !existing.closed && !existing.destroyed) {
            return existing;
          }
          const session = NodeHttp2.connect(origin);
          // Close idle sessions before NAT/APNs drops them half-open without FIN/GOAWAY.
          session.setTimeout(HTTP2_SESSION_IDLE_TIMEOUT_MS, () => {
            evictSession(origin, session);
            if (!session.destroyed) {
              session.close();
            }
          });
          session.on("close", () => evictSession(origin, session));
          session.on("goaway", () => {
            evictSession(origin, session);
            if (!session.destroyed) {
              session.close();
            }
          });
          session.on("error", () => {
            evictSession(origin, session);
          });
          sessions.set(origin, session);
          return session;
        };

        return HttpClient.make((request, url, signal) =>
          Effect.tryPromise({
            try: () =>
              new Promise<Response>((resolve, reject) => {
                if (signal.aborted) {
                  reject(signal.reason ?? new Error("HTTP/2 request aborted"));
                  return;
                }

                let bodyBytes: Uint8Array | undefined;
                if (request.body._tag === "Uint8Array") {
                  bodyBytes = request.body.body;
                } else if (request.body._tag === "Raw") {
                  if (typeof request.body.body === "string") {
                    bodyBytes = Buffer.from(request.body.body, "utf8");
                  } else if (request.body.body instanceof Uint8Array) {
                    bodyBytes = request.body.body;
                  }
                }

                const outgoingHeaders: NodeHttp2.OutgoingHttpHeaders = {
                  ":method": request.method,
                  ":path": `${url.pathname}${url.search}`,
                };
                for (const [key, value] of Object.entries(request.headers)) {
                  const lower = key.toLowerCase();
                  if (HTTP2_FORBIDDEN_HEADERS.has(lower)) continue;
                  outgoingHeaders[lower] = value;
                }
                if (
                  request.body._tag === "Uint8Array" &&
                  request.body.contentType &&
                  outgoingHeaders["content-type"] === undefined
                ) {
                  outgoingHeaders["content-type"] = request.body.contentType;
                }

                let session = getSession(url.origin);
                let stream: NodeHttp2.ClientHttp2Stream;
                try {
                  stream = session.request(outgoingHeaders, {
                    endStream: bodyBytes === undefined,
                  });
                } catch {
                  dropSession(url.origin, session);
                  session = getSession(url.origin);
                  stream = session.request(outgoingHeaders, {
                    endStream: bodyBytes === undefined,
                  });
                }

                let settled = false;
                let status = 500;
                const responseHeaders = new Headers();
                const chunks: Array<Buffer> = [];

                const cleanup = () => {
                  signal.removeEventListener("abort", onAbort);
                  session.off("error", onSessionError);
                  session.off("close", onSessionClose);
                };
                const fail = (cause: unknown) => {
                  if (settled) return;
                  settled = true;
                  cleanup();
                  dropSession(url.origin, session);
                  reject(cause);
                };
                const onAbort = () => {
                  if (!stream.closed && !stream.destroyed) {
                    stream.close(NodeHttp2.constants.NGHTTP2_CANCEL);
                  }
                  fail(signal.reason ?? new Error("HTTP/2 request aborted"));
                };
                const onSessionError = (cause: Error) => {
                  fail(cause);
                };
                const onSessionClose = () => {
                  fail(new Error("HTTP/2 session closed before response completed"));
                };

                signal.addEventListener("abort", onAbort, { once: true });
                session.once("error", onSessionError);
                session.once("close", onSessionClose);

                stream.on("response", (headers) => {
                  const rawStatus = headers[":status"];
                  const parsed = typeof rawStatus === "number" ? rawStatus : Number(rawStatus);
                  if (Number.isInteger(parsed) && parsed >= 100 && parsed <= 599) {
                    status = parsed;
                  }
                  for (const [key, value] of Object.entries(headers)) {
                    if (key.startsWith(":") || value === undefined) continue;
                    if (Array.isArray(value)) {
                      for (const entry of value) {
                        responseHeaders.append(key, entry);
                      }
                    } else {
                      responseHeaders.set(key, String(value));
                    }
                  }
                });

                stream.on("data", (chunk: Buffer | string) => {
                  chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
                });

                stream.on("end", () => {
                  if (settled) return;
                  settled = true;
                  cleanup();
                  const body = status === 204 || status === 304 ? null : Buffer.concat(chunks);
                  resolve(new Response(body, { status, headers: responseHeaders }));
                });

                stream.on("error", (cause) => fail(cause));
                stream.on("aborted", () => fail(new Error("HTTP/2 stream aborted")));
                stream.on("frameError", (type, code) =>
                  fail(new Error(`HTTP/2 frame error (type=${type}, code=${code})`)),
                );

                if (bodyBytes !== undefined) {
                  stream.end(bodyBytes);
                }
              }),
            catch: (cause) =>
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  cause,
                }),
              }),
          }).pipe(Effect.map((webResponse) => HttpClientResponse.fromWeb(request, webResponse))),
        );
      }),
    ),
  );
}

class RelayBootstrapError extends Schema.TaggedError<RelayBootstrapError>()("RelayBootstrapError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const runMigrations = Effect.fn("relay.migrations.run")(function* (migrationsDir: string) {
  const pg = yield* PgClient.PgClient;
  yield* pg.unsafe(`
    CREATE TABLE IF NOT EXISTS "relay_migrations" (
      "id" text PRIMARY KEY,
      "applied_at" timestamptz NOT NULL DEFAULT now()
    )
  `);
  const appliedRows = yield* pg<{ readonly id: string }>`SELECT id FROM relay_migrations`;
  const applied = new Set(appliedRows.map((row) => row.id));

  const entries = yield* Effect.tryPromise({
    try: () => NodeFSP.readdir(migrationsDir, { withFileTypes: true }),
    catch: (cause) =>
      new RelayBootstrapError({ message: "Failed to read migrations directory", cause }),
  });
  const folders = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();

  let appliedCount = 0;
  for (const folder of folders) {
    if (applied.has(folder)) continue;
    const sqlPath = NodePath.join(migrationsDir, folder, "migration.sql");
    const rawSql = yield* Effect.tryPromise({
      try: () => NodeFSP.readFile(sqlPath, "utf8"),
      catch: (cause) =>
        new RelayBootstrapError({ message: `Failed to read migration ${folder}`, cause }),
    });
    const statements = rawSql
      .split("--> statement-breakpoint")
      .map((part) => part.trim())
      .filter((part) => {
        const withoutComments = part
          .split("\n")
          .filter((line) => !line.trim().startsWith("--"))
          .join("\n")
          .trim();
        return withoutComments.length > 0;
      });

    yield* pg.withTransaction(
      Effect.gen(function* () {
        for (const statement of statements) {
          yield* pg.unsafe(statement);
        }
        yield* pg`INSERT INTO relay_migrations (id) VALUES (${folder})`;
      }),
    );
    appliedCount += 1;
    yield* Effect.logInfo("Applied relay Postgres migration", { migration: folder });
  }
  yield* Effect.logInfo("Relay Postgres migrations ready", {
    total: folders.length,
    newlyApplied: appliedCount,
  });
});

function nodeRequestToWebRequest(req: NodeHttp.IncomingMessage, defaultPort: number): Request {
  const forwardedProto = req.headers["x-forwarded-proto"];
  const protoRaw = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  const proto = protoRaw?.split(",")[0]?.trim() || "http";

  const forwardedHost = req.headers["x-forwarded-host"];
  const hostRaw = Array.isArray(forwardedHost)
    ? forwardedHost[0]
    : (forwardedHost ?? req.headers.host);
  const host = hostRaw?.split(",")[0]?.trim() || `127.0.0.1:${defaultPort}`;

  const url = `${proto}://${host}${req.url ?? "/"}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const entry of value) {
        headers.append(key, entry);
      }
    } else {
      headers.set(key, value);
    }
  }

  const method = (req.method ?? "GET").toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers,
    ...(hasBody
      ? {
          body: NodeStream.Readable.toWeb(req) as unknown as BodyInit,
          duplex: "half",
        }
      : {}),
  };
  return new Request(url, init);
}

async function writeWebResponseToNode(res: NodeHttp.ServerResponse, response: Response) {
  const setCookies = response.headers.getSetCookie?.() ?? [];
  const headerMap: Record<string, string | string[]> = {};
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") return;
    headerMap[key] = value;
  });
  if (setCookies.length > 0) {
    headerMap["set-cookie"] = setCookies;
  }
  res.writeHead(response.status, response.statusText, headerMap);
  if (!response.body) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(value)) {
        await new Promise<void>((resolve) => res.once("drain", resolve));
      }
    }
  } finally {
    reader.releaseLock();
    res.end();
  }
}

const main = Effect.scoped(
  Effect.gen(function* () {
    const port = Number(readOptionalEnv("PORT") ?? "8787");
    const host = readOptionalEnv("HOST") ?? "0.0.0.0";
    const databaseUrl = requireEnv("DATABASE_URL");
    const migrationsDir = NodePath.resolve(
      readOptionalEnv("MIGRATIONS_DIR") ?? "./migrations/postgres",
    );
    const relayIssuer = requireEnv("RELAY_ISSUER");
    const clerkSecretKey = Redacted.make(requireEnv("CLERK_SECRET_KEY"));
    const clerkPublishableKey = requireEnv("CLERK_PUBLISHABLE_KEY");
    const clerkJwtAudience = readOptionalEnv("CLERK_JWT_AUDIENCE") ?? "t3-code-relay";
    const clerkWebhookSigningSecretRaw = readOptionalEnv("CLERK_WEBHOOK_SIGNING_SECRET");
    const cloudMintPrivateKey = Redacted.make(requireEnv("CLOUD_MINT_PRIVATE_KEY"));
    const cloudMintPublicKey = requireEnv("CLOUD_MINT_PUBLIC_KEY");
    const apnsEnabledRaw = readOptionalEnv("APNS_ENABLED");
    const apnsExplicitlyDisabled =
      apnsEnabledRaw !== undefined &&
      ["false", "0", "no", "off"].includes(apnsEnabledRaw.toLowerCase());
    const apnsTeamId = readOptionalEnv("APNS_TEAM_ID");
    const apnsKeyId = readOptionalEnv("APNS_KEY_ID");
    const apnsBundleId = readOptionalEnv("APNS_BUNDLE_ID");
    const apnsPrivateKeyRaw = readOptionalEnv("APNS_PRIVATE_KEY");
    const apnsEnvironmentRaw = readOptionalEnv("APNS_ENVIRONMENT") ?? "production";
    const apnsEnvironment: RelayConfiguration.ApnsEnvironment =
      apnsEnvironmentRaw === "sandbox" ? "sandbox" : "production";
    const apnsCredentials: RelayConfiguration.ApnsCredentials | null =
      !apnsExplicitlyDisabled && apnsTeamId && apnsKeyId && apnsBundleId && apnsPrivateKeyRaw
        ? {
            teamId: apnsTeamId,
            keyId: apnsKeyId,
            bundleId: apnsBundleId,
            privateKey: Redacted.make(apnsPrivateKeyRaw),
            environment: apnsEnvironment,
          }
        : null;
    const apnsDeliveryJobSigningSecret = Redacted.make(
      readOptionalEnv("APNS_DELIVERY_JOB_SIGNING_SECRET") ??
        NodeCrypto.randomBytes(32).toString("hex"),
    );
    const managedEndpointBaseDomain = readOptionalEnv("MANAGED_ENDPOINT_BASE_DOMAIN");
    const managedEndpointNamespace = readOptionalEnv("MANAGED_ENDPOINT_NAMESPACE") ?? "t3-relay";
    const cloudflareApiToken = readOptionalEnv("CLOUDFLARE_API_TOKEN");
    const cloudflareAccountId = readOptionalEnv("CLOUDFLARE_ACCOUNT_ID");
    const cloudflareZoneId = readOptionalEnv("CLOUDFLARE_ZONE_ID");
    const maxManagedTunnels = Number(readOptionalEnv("RELAY_MAX_MANAGED_TUNNELS") ?? "50");
    const cronIntervalSeconds = Number(readOptionalEnv("RELAY_CRON_INTERVAL_SECONDS") ?? "300");
    const managedEndpointCleanupMode = yield* RelayConfiguration.managedEndpointCleanupModeConfig;
    const legacyManagedEndpointCleanupMode =
      yield* RelayConfiguration.legacyManagedEndpointCleanupModeConfig;
    const legacyTunnelGraceMinutes = Option.getOrUndefined(
      yield* RelayConfiguration.legacyTunnelGraceMinutesConfig,
    );

    const layerPg = PgClient.layer({
      url: Redacted.make(databaseUrl),
      prepare: false,
      maxConnections: 20,
      idleTimeout: "30 seconds",
      connectTimeout: "10 seconds",
    });

    // Build PgClient in the outer server scope so the connection pool stays alive until shutdown.
    const pgContext = yield* Layer.build(layerPg);
    const db = yield* Effect.gen(function* () {
      yield* runMigrations(migrationsDir);
      return yield* PgDrizzle.makeWithDefaults();
    }).pipe(Effect.provideContext(pgContext));

    const relayConfig = RelayConfiguration.RelayConfiguration.of({
      relayIssuer,
      apns: apnsCredentials,
      apnsDeliveryJobSigningSecret,
      clerkSecretKey,
      clerkPublishableKey,
      clerkJwtAudience,
      ...(clerkWebhookSigningSecretRaw
        ? { clerkWebhookSigningSecret: Redacted.make(clerkWebhookSigningSecretRaw) }
        : {}),
      cloudMintPrivateKey,
      cloudMintPublicKey,
      managedEndpointBaseDomain,
      managedEndpointNamespace,
      managedEndpointCleanupMode,
      legacyManagedEndpointCleanupMode,
      ...(legacyTunnelGraceMinutes === undefined ? {} : { legacyTunnelGraceMinutes }),
    });

    const layerCloudflareManagedEndpoints =
      cloudflareApiToken && cloudflareAccountId && cloudflareZoneId
        ? makeSelfHostedCloudflareProviderLayer({
            apiToken: Redacted.make(cloudflareApiToken),
            accountId: cloudflareAccountId,
            zoneId: cloudflareZoneId,
          })
        : ManagedEndpointProvider.layer.pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                ManagedEndpointProvider.layerTunnelClient({
                  get: (tunnelId) =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "get",
                        tunnelId,
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                  list: () =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "list",
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                  create: (request) =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "create",
                        tunnelName: request.name,
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                  putConfiguration: (tunnelId) =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "put-configuration",
                        tunnelId,
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                  getConfiguration: (tunnelId) =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "get-configuration",
                        tunnelId,
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                  getToken: (tunnelId) =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "get-token",
                        tunnelId,
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                  delete: (tunnelId) =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "delete",
                        tunnelId,
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                  disconnect: (tunnelId) =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
                        operation: "disconnect",
                        tunnelId,
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                }),
                ManagedEndpointProvider.layerDnsClient({
                  listRecords: (hostname) =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointDnsClientError({
                        operation: "list-records",
                        hostname,
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                  createRecord: (request) =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointDnsClientError({
                        operation: "create-record",
                        hostname: request.name,
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                  updateRecord: (dnsRecordId, request) =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointDnsClientError({
                        operation: "update-record",
                        hostname: request.name,
                        dnsRecordId,
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                  deleteRecord: (dnsRecordId) =>
                    Effect.fail(
                      new ManagedEndpointProvider.ManagedEndpointDnsClientError({
                        operation: "delete-record",
                        dnsRecordId,
                        cause: new Error("Cloudflare credentials not configured"),
                      }),
                    ),
                }),
              ),
            ),
          );

    const layerHookInbox = makeInMemoryHookInboxLayer();
    const layerHookRateLimiter = Layer.succeed(HookForwarder.HookRateLimiter, {
      allowHook: makeInMemoryRateLimiter(
        HookForwarder.RELAY_HOOK_RATE_LIMIT.limit,
        HookForwarder.RELAY_HOOK_RATE_LIMIT.periodSeconds,
      ),
      allowEndpoint: makeInMemoryRateLimiter(
        HookForwarder.RELAY_HOOK_ENDPOINT_RATE_LIMIT.limit,
        HookForwarder.RELAY_HOOK_ENDPOINT_RATE_LIMIT.periodSeconds,
      ),
    });

    const layerBaseRuntime = Layer.empty.pipe(
      Layer.provideMerge(Layer.mergeAll(LiveActivities.layer, T3ChatAccounts.layer)),
      Layer.provideMerge(DeliveryAttempts.layer),
      Layer.provideMerge(RelayTokens.layer.pipe(Layer.provideMerge(CloudMintSigner.layer))),
      Layer.provideMerge(
        RelayDb.RelayTransactions.layer.pipe(
          Layer.provideMerge(Layer.succeed(RelayDb.RelayDb, db)),
        ),
      ),
      Layer.provideMerge(Layer.succeed(RelayConfiguration.RelayConfiguration, relayConfig)),
      Layer.provideMerge(layerWebcrypto),
      Layer.provideMerge(FetchHttpClient.layer),
    );

    // In-process per-device FIFO dispatcher replacing Cloudflare Queues for APNs jobs.
    const apnsDeviceChains = new Map<string, Promise<void>>();
    let dispatchSignedApnsJob: ((body: SignedApnsDeliveryJob) => Promise<boolean>) | null = null;
    const enqueueInProcessApnsJob = (body: SignedApnsDeliveryJob) => {
      const deviceKey = JSON.stringify([body.payload.target.userId, body.payload.target.deviceId]);
      const previous = apnsDeviceChains.get(deviceKey) ?? Promise.resolve();
      const next = previous
        .catch(() => {})
        .then(async () => {
          if (!dispatchSignedApnsJob) return;
          for (let attempt = 1; attempt <= 3; attempt += 1) {
            const done = await dispatchSignedApnsJob(body);
            if (done || attempt >= 3) break;
            await new Promise<void>((resolve) => setTimeout(resolve, attempt * 2_000));
          }
        })
        .finally(() => {
          if (apnsDeviceChains.get(deviceKey) === next) {
            apnsDeviceChains.delete(deviceKey);
          }
        });
      apnsDeviceChains.set(deviceKey, next);
    };

    const layerRuntime = Layer.empty.pipe(
      Layer.provideMerge(MobileRegistrations.layer),
      Layer.provideMerge(AgentActivityPublisher.layer),
      Layer.provideMerge(EnvironmentConnector.layer),
      Layer.provideMerge(EnvironmentLinker.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          EnvironmentPublishSignatures.layer,
          ManagedEndpointReaper.layer,
          HeldHooks.layer,
          AccountDeletion.layer.pipe(
            Layer.provide(
              AccountEmails.layer({
                from: `noreply@${new URL(relayIssuer).hostname}`,
                send: (message) =>
                  Effect.logInfo("Account deletion notice skipped in self-hosted mode", {
                    to: message.to,
                    subject: message.subject,
                  }),
              }),
            ),
          ),
        ),
      ),
      Layer.provideMerge(layerCloudflareManagedEndpoints),
      Layer.provideMerge(DpopProofs.layer),
      Layer.provideMerge(ApnsDeliveries.layer),
      Layer.provideMerge(
        FcmDeliveries.layer.pipe(
          Layer.provide(
            Layer.succeed(FcmDeliveryQueueSender.FcmDeliveryQueueSender, {
              send: Effect.fn("FcmDeliveryQueueSender.noop.send")(function* () {}),
            }),
          ),
          Layer.provideMerge(
            FcmClient.layer.pipe(
              Layer.provide(FcmAssertionSigner.layer),
              Layer.provide(
                Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle }),
              ),
            ),
          ),
        ),
      ),
      Layer.provideMerge(
        ApnsClient.layer.pipe(
          Layer.provide(makeNodeHttp2ClientLayer()),
          Layer.provideMerge(ApnsProviderTokens.layer),
        ),
      ),
      Layer.provideMerge(
        ApnsDeliveryQueue.layer.pipe(
          Layer.provide(
            Layer.succeed(ApnsDeliveryQueue.ApnsDeliveryQueueSender, {
              send: Effect.fn("ApnsDeliveryQueueSender.in_process.send")(function* (body) {
                enqueueInProcessApnsJob(body);
              }),
            }),
          ),
        ),
      ),
      Layer.provideMerge(Layer.mergeAll(AgentActivityRows.layer, Devices.layer, layerHookInbox)),
      Layer.provideMerge(EnvironmentCredentials.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          CloudflareApiPause.layer,
          EnvironmentLinks.layer,
          ManagedEndpointAllocations.layer,
          makeSelfHostedTunnelLimitsLayer(
            Number.isFinite(maxManagedTunnels) && maxManagedTunnels > 0 ? maxManagedTunnels : 50,
          ),
        ),
      ),
      Layer.provideMerge(layerBaseRuntime),
    );

    // Build the runtime layer once in the outer scope so all requests and cron share one state/pool.
    const runtimeContext = yield* Layer.build(layerRuntime);

    const runWithRuntime = Effect.runPromiseWith(runtimeContext);
    dispatchSignedApnsJob = (body) =>
      runWithRuntime(
        ApnsDeliveries.ApnsDeliveries.pipe(
          Effect.flatMap((deliveries) => deliveries.processSignedJob(body)),
          Effect.tap((result) =>
            result.ok
              ? Effect.void
              : Effect.logWarning("APNs delivery returned non-OK result", {
                  deviceId: result.deviceId,
                  kind: result.kind,
                  apnsStatus: result.apnsStatus,
                  apnsReason: result.apnsReason,
                  apnsId: result.apnsId,
                }),
          ),
          Effect.as(true),
          Effect.catchCause((cause) =>
            Effect.logError("Failed to process in-process APNs delivery job", {
              jobId: body.payload.jobId,
              deviceId: body.payload.target.deviceId,
              kind: body.payload.kind,
              cause,
            }).pipe(Effect.as(false)),
          ),
        ),
      );

    const layerApp = Layer.mergeAll(
      layerRelayApi,
      HookForwarder.layerApi.pipe(
        Layer.provide(HookForwarder.layer),
        Layer.provide(layerHookRateLimiter),
      ),
      MobileTelemetry.layerApi.pipe(Layer.provide(layerNoopMobileTelemetry)),
      AccountDeletion.layerApi,
    ).pipe(
      Layer.provideMerge(RelayHttpApi.layerClientAuth),
      Layer.provideMerge(RelayHttpApi.layerDpopClientAuth),
      Layer.provideMerge(RelayHttpApi.layerEnvironmentAuth),
      Layer.provide(Layer.succeedContext(runtimeContext)),
    );

    const httpEffect = yield* Layer.merge(
      Layer.mergeAll(
        HttpApiBuilder.layer(RelayApi, { openapiPath: "/openapi.json" }).pipe(
          Layer.provide(layerApp),
        ),
        HttpApiScalar.layer(RelayApi, { path: "/docs" }),
        RelayHttpApi.layerDocsRedirectRoute,
      ).pipe(
        Layer.provide([Etag.layerWeak, layerHttpPlatformNotSupported, RelayHttpApi.layerCors]),
      ),
      RelayHttpApi.layerNotFoundRoute,
    ).pipe(
      HttpRouter.toHttpEffect,
      Effect.provideService(HttpRouter.RouterConfig, RELAY_HTTP_ROUTER_CONFIG),
      withoutCapturedParentSpan,
      Effect.map((effect) =>
        traceRelayHttpRequestWith(effect, Layer.empty).pipe(
          Observability.withSchemaErrorSpanAttributes,
        ),
      ),
    );

    const webHandler = HttpEffect.toWebHandler(
      httpEffect.pipe(Effect.provideContext(runtimeContext)),
    );

    const cronSweep = Effect.all(
      [
        DpopProofs.DpopProofReplay.pipe(
          Effect.flatMap((dpopProofs) => dpopProofs.pruneExpired),
          Effect.andThen(
            Effect.all([AgentActivityRows.AgentActivityRows, DateTime.now]).pipe(
              Effect.flatMap(([activityRows, now]) =>
                activityRows.pruneTerminal({
                  updatedBefore: DateTime.formatIso(DateTime.subtract(now, { minutes: 30 })),
                }),
              ),
            ),
          ),
          Effect.andThen(
            DeliveryAttempts.DeliveryAttempts.pipe(
              Effect.flatMap((attempts) => attempts.pruneExpired),
            ),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.logWarning("Failed to prune expired relay state", { cause }),
          ),
        ),
        AccountDeletion.AccountDeletion.pipe(
          Effect.flatMap((accounts) => accounts.processPending.pipe(Effect.timeout("2 minutes"))),
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.logError("Failed to process account deletions", { cause }),
          ),
        ),
        ManagedEndpointReaper.ManagedEndpointReaper.pipe(
          Effect.flatMap((reaper) => reaper.sweep.pipe(Effect.timeout("2 minutes"))),
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.logWarning("Failed to clean up inactive managed tunnels", { cause }),
          ),
        ),
        AgentActivityPublisher.AgentActivityPublisher.pipe(
          Effect.flatMap((publisher) => publisher.endIdleLiveActivities),
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.logWarning("Failed to end idle Live Activities", { cause }),
          ),
        ),
      ],
      { concurrency: 4, discard: true },
    ).pipe(
      Effect.withSpan("relay.cron.prune_expired_state"),
      Observability.withSchemaErrorSpanAttributes,
      Effect.provideContext(runtimeContext),
    );

    const cronFiber = yield* Effect.forkScoped(
      cronSweep.pipe(
        Effect.repeat(
          Schedule.spaced(
            Duration.seconds(
              Number.isFinite(cronIntervalSeconds) && cronIntervalSeconds >= 30
                ? cronIntervalSeconds
                : 300,
            ),
          ),
        ),
      ),
    );

    const server = NodeHttp.createServer((req, res) => {
      const request = nodeRequestToWebRequest(req, port);
      void webHandler(request)
        .then((response) => writeWebResponseToNode(res, response))
        .catch((error) => {
          console.error("Unhandled error serving relay request:", error);
          if (!res.headersSent) {
            res.writeHead(500, { "content-type": "application/json" });
          }
          res.end(JSON.stringify({ error: "internal_server_error" }));
        });
    });

    yield* Effect.tryPromise({
      try: () =>
        new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, host, () => resolve());
        }),
      catch: (cause) =>
        new RelayBootstrapError({ message: `Failed to listen on ${host}:${port}`, cause }),
    });

    yield* Effect.logInfo("Self-hosted T3 Code Relay started", {
      host,
      port,
      relayIssuer,
      managedEndpointBaseDomain: managedEndpointBaseDomain ?? null,
      managedEndpointNamespace,
      cloudflareEnabled: Boolean(cloudflareApiToken && cloudflareAccountId && cloudflareZoneId),
      apnsEnabled: apnsCredentials !== null,
      apnsBundleId: apnsCredentials?.bundleId ?? null,
      apnsEnvironment: apnsCredentials?.environment ?? null,
      maxManagedTunnels,
    });

    yield* Effect.callback<void>((resume) => {
      const shutdown = () => {
        server.close(() => resume(Effect.void));
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    });

    yield* Effect.tryPromise({
      try: () =>
        Promise.race([
          Promise.allSettled(apnsDeviceChains.values()),
          new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
        ]),
      catch: () => undefined,
    }).pipe(Effect.ignore);

    yield* Fiber.interrupt(cronFiber);
  }),
).pipe(Effect.provide(NodeServices.layer));

void Effect.runPromise(main).catch((error) => {
  console.error("Fatal error in self-hosted T3 Code Relay:", error);
  process.exit(1);
});
