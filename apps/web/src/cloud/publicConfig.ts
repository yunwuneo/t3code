import type { DesktopConnectConfig } from "@t3tools/contracts";
import {
  clerkFrontendApiHostnameFromPublishableKey,
  relayClerkTokenOptions,
} from "@t3tools/shared/relayAuth";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Schema from "effect/Schema";

import { isHostedStaticApp } from "../hostedPairing";

export class CloudPublicConfigMissingError extends Schema.TaggedError<CloudPublicConfigMissingError>()(
  "CloudPublicConfigMissingError",
  {
    key: Schema.Literal("T3CODE_CLERK_JWT_TEMPLATE"),
  },
) {
  override get message(): string {
    return `${this.key} is not configured.`;
  }
}

export interface CloudPublicConfig {
  readonly clerkPublishableKey: string | null;
  readonly clerkJwtTemplate: string | null;
  readonly relayUrl: string | null;
  readonly relayTracing: {
    readonly tracesUrl: string | null;
    readonly tracesDataset: string | null;
    readonly tracesToken: string | null;
  };
}

export function trimNonEmpty(value: string | undefined): string | null {
  return value?.trim() || null;
}

function normalizeSecureUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export type RuntimeConnectConfig = DesktopConnectConfig;

export const RUNTIME_CLOUD_CONFIG_STORAGE_KEY = "t3code.runtimeCloudConfig";

export function readWebRuntimeConnectConfig(): RuntimeConnectConfig | null {
  if (typeof window === "undefined" || window.desktopBridge !== undefined) {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(RUNTIME_CLOUD_CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    const clerkPublishableKey =
      typeof record.clerkPublishableKey === "string" ? record.clerkPublishableKey.trim() : "";
    const clerkJwtTemplate =
      typeof record.clerkJwtTemplate === "string" ? record.clerkJwtTemplate.trim() : "";
    const relayUrl = typeof record.relayUrl === "string" ? record.relayUrl.trim() : "";
    const hostedAppUrl = typeof record.hostedAppUrl === "string" ? record.hostedAppUrl.trim() : "";
    if (!clerkPublishableKey && !clerkJwtTemplate && !relayUrl && !hostedAppUrl) {
      return null;
    }
    return {
      clerkPublishableKey,
      clerkJwtTemplate,
      relayUrl,
      ...(hostedAppUrl ? { hostedAppUrl } : {}),
    };
  } catch {
    return null;
  }
}

export function getStoredRuntimeConnectConfig(): RuntimeConnectConfig | null {
  if (typeof window === "undefined") return null;
  if (window.desktopBridge) {
    return window.desktopBridge.connectConfig ?? null;
  }
  return readWebRuntimeConnectConfig();
}

export async function saveRuntimeConnectConfig(config: RuntimeConnectConfig | null): Promise<void> {
  if (typeof window === "undefined") return;
  if (window.desktopBridge?.setConnectConfig) {
    await window.desktopBridge.setConnectConfig(config);
    return;
  }
  if (config) {
    window.localStorage.setItem(RUNTIME_CLOUD_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } else {
    window.localStorage.removeItem(RUNTIME_CLOUD_CONFIG_STORAGE_KEY);
  }
  window.location.reload();
}

function resolveConnectConfig() {
  if (typeof window !== "undefined") {
    if (window.desktopBridge?.connectConfig) {
      return window.desktopBridge.connectConfig;
    }
    const webRuntime = readWebRuntimeConnectConfig();
    if (webRuntime) {
      return webRuntime;
    }
  }

  const clerkPublishableKey = trimNonEmpty(import.meta.env.VITE_CLERK_PUBLISHABLE_KEY);
  const clerkJwtTemplate = trimNonEmpty(import.meta.env.VITE_CLERK_JWT_TEMPLATE);
  const relayUrl = trimNonEmpty(import.meta.env.VITE_T3CODE_RELAY_URL);

  return { clerkPublishableKey, clerkJwtTemplate, relayUrl };
}

export function resolveCloudPublicConfig(): CloudPublicConfig {
  const { clerkPublishableKey, clerkJwtTemplate, relayUrl } = resolveConnectConfig();
  return {
    clerkPublishableKey,
    clerkJwtTemplate,
    relayUrl: normalizeSecureRelayUrl(relayUrl ?? ""),
    relayTracing: {
      tracesUrl: normalizeSecureUrl(
        (import.meta.env.VITE_RELAY_OTLP_TRACES_URL as string | undefined) ?? "",
      ),
      tracesDataset: trimNonEmpty(
        import.meta.env.VITE_RELAY_OTLP_TRACES_DATASET as string | undefined,
      ),
      tracesToken: trimNonEmpty(import.meta.env.VITE_RELAY_OTLP_TRACES_TOKEN as string | undefined),
    },
  };
}

let desktopRelayTelemetry: boolean | null = null;
let serverRelayTelemetry: boolean | null = null;

export function setServerRelayTelemetry(allowed: boolean | null): void {
  serverRelayTelemetry = allowed;
}

export function relayTelemetryEnabled(): boolean | null {
  if (typeof window === "undefined") return false;
  if (window.desktopBridge) {
    desktopRelayTelemetry ??= window.desktopBridge.getRelayTelemetryEnabled();
    return desktopRelayTelemetry;
  }
  return serverRelayTelemetry ?? (isHostedStaticApp() ? false : null);
}

export function resolveRelayTracingConfig() {
  // The relay exporter is created during module initialization, so this must be synchronous.
  if (relayTelemetryEnabled() !== true) {
    return null;
  }
  const { relayTracing } = resolveCloudPublicConfig();
  return relayTracing.tracesUrl && relayTracing.tracesDataset && relayTracing.tracesToken
    ? {
        tracesUrl: relayTracing.tracesUrl,
        tracesDataset: relayTracing.tracesDataset,
        tracesToken: relayTracing.tracesToken,
      }
    : null;
}

export function hasCloudPublicConfig(config = resolveCloudPublicConfig()): boolean {
  if (!config.clerkPublishableKey || !config.clerkJwtTemplate || !config.relayUrl) {
    return false;
  }

  // Electron has its own auth runtime; development keys also support private browser origins.
  if (
    typeof window === "undefined" ||
    window.desktopBridge !== undefined ||
    !config.clerkPublishableKey.startsWith("pk_live_")
  ) {
    return true;
  }

  try {
    // Custom Frontend API hosts use clerk.<production domain>.
    const domain = clerkFrontendApiHostnameFromPublishableKey(config.clerkPublishableKey).replace(
      /^clerk\./u,
      "",
    );
    const { hostname, protocol, port } = window.location;
    return (
      protocol === "https:" &&
      port === "" &&
      (hostname === domain || hostname.endsWith(`.${domain}`))
    );
  } catch {
    return false;
  }
}

export function resolveRelayClerkTokenOptions() {
  const { clerkJwtTemplate } = resolveCloudPublicConfig();
  if (!clerkJwtTemplate) {
    throw new CloudPublicConfigMissingError({ key: "T3CODE_CLERK_JWT_TEMPLATE" });
  }
  return relayClerkTokenOptions(clerkJwtTemplate);
}
