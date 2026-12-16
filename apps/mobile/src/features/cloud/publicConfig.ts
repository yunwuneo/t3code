import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { relayClerkTokenOptions } from "@t3tools/shared/relayAuth";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Schema from "effect/Schema";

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
  readonly clerk: {
    readonly publishableKey: string | null;
    readonly jwtTemplate: string | null;
  };
  readonly relay: {
    readonly url: string | null;
  };
  readonly observability: {
    readonly tracesUrl: string | null;
    readonly tracesDataset: string | null;
    readonly tracesToken: string | null;
  };
}

type UntrustedSection<T> = {
  readonly [Key in keyof T]?: unknown;
};

type ExpoExtra =
  | {
      readonly [Section in keyof CloudPublicConfig]?: UntrustedSection<CloudPublicConfig[Section]>;
    }
  | undefined;

function trimNonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeSecureUrl(value: unknown): string | null {
  const raw = trimNonEmpty(value);
  if (raw === null) {
    return null;
  }
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export interface MobileRuntimeConnectConfig {
  readonly clerkPublishableKey: string;
  readonly clerkJwtTemplate: string;
  readonly relayUrl: string;
}

export const MOBILE_RUNTIME_CLOUD_CONFIG_KEY = "t3code.runtimeCloudConfig";

export function readMobileRuntimeConnectConfig(): MobileRuntimeConnectConfig | null {
  try {
    if (typeof SecureStore.getItem !== "function") return null;
    const raw = SecureStore.getItem(MOBILE_RUNTIME_CLOUD_CONFIG_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    const clerkPublishableKey = trimNonEmpty(record.clerkPublishableKey);
    const clerkJwtTemplate = trimNonEmpty(record.clerkJwtTemplate);
    const relayUrl = trimNonEmpty(record.relayUrl);
    if (!clerkPublishableKey || !clerkJwtTemplate || !relayUrl) return null;
    return { clerkPublishableKey, clerkJwtTemplate, relayUrl };
  } catch {
    return null;
  }
}

export async function saveMobileRuntimeConnectConfig(
  config: MobileRuntimeConnectConfig | null,
): Promise<void> {
  if (config) {
    await SecureStore.setItemAsync(MOBILE_RUNTIME_CLOUD_CONFIG_KEY, JSON.stringify(config));
  } else {
    await SecureStore.deleteItemAsync(MOBILE_RUNTIME_CLOUD_CONFIG_KEY);
  }
}

export function resolveCloudPublicConfig(extra?: ExpoExtra) {
  const effectiveExtra = extra ?? Constants.expoConfig?.extra;
  const runtimeOverride = extra === undefined ? readMobileRuntimeConnectConfig() : null;
  return {
    clerk: {
      publishableKey:
        runtimeOverride?.clerkPublishableKey ?? trimNonEmpty(effectiveExtra?.clerk?.publishableKey),
      jwtTemplate:
        runtimeOverride?.clerkJwtTemplate ?? trimNonEmpty(effectiveExtra?.clerk?.jwtTemplate),
    },
    relay: {
      url: normalizeSecureRelayUrl(
        runtimeOverride?.relayUrl ?? trimNonEmpty(effectiveExtra?.relay?.url) ?? "",
      ),
    },
    observability: {
      tracesUrl: normalizeSecureUrl(effectiveExtra?.observability?.tracesUrl),
      tracesDataset: trimNonEmpty(effectiveExtra?.observability?.tracesDataset),
      tracesToken: trimNonEmpty(effectiveExtra?.observability?.tracesToken),
    },
  } satisfies CloudPublicConfig;
}

export function hasCloudPublicConfig(): boolean {
  const config = resolveCloudPublicConfig();
  return Boolean(config.clerk.publishableKey && config.clerk.jwtTemplate && config.relay.url);
}

type Configured<T> = {
  readonly [Key in keyof T]: NonNullable<T[Key]>;
};

type TracingPublicConfig = Omit<CloudPublicConfig, "observability"> & {
  readonly observability: Configured<CloudPublicConfig["observability"]>;
};

export function hasTracingPublicConfig(
  config: CloudPublicConfig = resolveCloudPublicConfig(),
): config is TracingPublicConfig {
  return Boolean(
    config.observability.tracesUrl &&
    config.observability.tracesDataset &&
    config.observability.tracesToken,
  );
}

export function resolveRelayClerkTokenOptions() {
  const { jwtTemplate } = resolveCloudPublicConfig().clerk;
  if (!jwtTemplate) {
    throw new CloudPublicConfigMissingError({ key: "T3CODE_CLERK_JWT_TEMPLATE" });
  }
  return relayClerkTokenOptions(jwtTemplate);
}
