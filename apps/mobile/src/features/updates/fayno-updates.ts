import {
  buildFaynoSyncCheckVersionUrl,
  DEFAULT_FAYNOSYNC_URL,
  FAYNOSYNC_UPDATE_TOKEN_HEADER,
  type FaynoSyncArch,
  type FaynoSyncChannel,
} from "@t3tools/shared/faynoSync";
import Constants from "expo-constants";
import * as FileSystem from "expo-file-system/legacy";
import * as Linking from "expo-linking";
import { Platform } from "react-native";

export interface FaynoSyncMobileUpdateConfig {
  readonly serverUrl: string;
  readonly teamUpdateToken: string;
}

export interface FaynoSyncMobileUpdateResult {
  readonly updateAvailable: boolean;
  readonly critical: boolean;
  readonly changelog: string | null;
  readonly apkUrl: string | null;
  readonly ipaUrl: string | null;
  readonly sha256: string | null;
  readonly portalUrl: string;
}

interface FaynoSyncManualCheckPayload {
  readonly update_available?: boolean;
  readonly critical?: boolean;
  readonly changelog?: string;
  readonly update_url_apk?: string;
  readonly update_url_ipa?: string;
  readonly sha256?: string;
}

interface AndroidNativeUpdateControls {
  sha256File(uri: string): Promise<string>;
  installApk(uri: string): Promise<"launched" | "permission_required">;
}

export function getFaynoSyncMobileConfig(): FaynoSyncMobileUpdateConfig {
  const extra = Constants.expoConfig?.extra as
    | {
        readonly faynoSync?: {
          readonly serverUrl?: string | null;
          readonly teamUpdateToken?: string | null;
        };
      }
    | undefined;
  return {
    serverUrl: (extra?.faynoSync?.serverUrl?.trim() || DEFAULT_FAYNOSYNC_URL).replace(/\/+$/, ""),
    teamUpdateToken: extra?.faynoSync?.teamUpdateToken?.trim() ?? "",
  };
}

export function isFaynoSyncMobileUpdateConfigured(
  config: FaynoSyncMobileUpdateConfig = getFaynoSyncMobileConfig(),
): boolean {
  return config.serverUrl.length > 0 && config.teamUpdateToken.length > 0;
}

export async function checkFaynoSyncMobileUpdate(input: {
  readonly version: string;
  readonly channel?: FaynoSyncChannel;
  readonly arch?: FaynoSyncArch;
  readonly config?: FaynoSyncMobileUpdateConfig;
  readonly fetchImpl?: typeof fetch;
}): Promise<FaynoSyncMobileUpdateResult> {
  const config = input.config ?? getFaynoSyncMobileConfig();
  const platform = Platform.OS === "ios" ? "ios" : "android";
  const url = buildFaynoSyncCheckVersionUrl({
    serverUrl: config.serverUrl,
    version: input.version,
    channel: input.channel ?? "stable",
    platform,
    arch: input.arch ?? "arm64",
    updater: "manual",
  });
  const fetchFn = input.fetchImpl ?? fetch;
  const response = await fetchFn(url, {
    method: "GET",
    headers: config.teamUpdateToken
      ? { [FAYNOSYNC_UPDATE_TOKEN_HEADER]: config.teamUpdateToken }
      : undefined,
  });
  if (response.status === 204) {
    return {
      updateAvailable: false,
      critical: false,
      changelog: null,
      apkUrl: null,
      ipaUrl: null,
      sha256: null,
      portalUrl: `${config.serverUrl}/`,
    };
  }
  if (!response.ok) {
    throw new Error(`Update server responded with HTTP ${String(response.status)}`);
  }
  const payload = (await response.json()) as FaynoSyncManualCheckPayload;
  return {
    updateAvailable: payload.update_available === true,
    critical: payload.critical === true,
    changelog:
      typeof payload.changelog === "string" && payload.changelog.trim() ? payload.changelog : null,
    apkUrl: typeof payload.update_url_apk === "string" ? payload.update_url_apk : null,
    ipaUrl: typeof payload.update_url_ipa === "string" ? payload.update_url_ipa : null,
    sha256:
      typeof payload.sha256 === "string" && payload.sha256.trim()
        ? payload.sha256.trim().toLowerCase()
        : null,
    portalUrl: `${config.serverUrl}/`,
  };
}

export async function installFaynoSyncMobileUpdate(
  update: FaynoSyncMobileUpdateResult,
  config: FaynoSyncMobileUpdateConfig = getFaynoSyncMobileConfig(),
): Promise<"opened_portal" | "launched" | "permission_required"> {
  if (Platform.OS === "ios") {
    await Linking.openURL(update.portalUrl);
    return "opened_portal";
  }

  if (!update.apkUrl) {
    await Linking.openURL(update.portalUrl);
    return "opened_portal";
  }

  const cacheDir = FileSystem.cacheDirectory;
  if (!cacheDir) {
    throw new Error("Cache directory is unavailable for APK download.");
  }
  const destination = `${cacheDir}t3code-update.apk`;
  await FileSystem.deleteAsync(destination, { idempotent: true });

  // Use X-Update-Token (not Authorization) so following 302 redirects to Aliyun OSS has no auth header conflict.
  const downloaded = await FileSystem.downloadAsync(update.apkUrl, destination, {
    headers: config.teamUpdateToken
      ? { [FAYNOSYNC_UPDATE_TOKEN_HEADER]: config.teamUpdateToken }
      : undefined,
  });
  if (downloaded.status < 200 || downloaded.status >= 300) {
    throw new Error(`APK download failed with HTTP ${String(downloaded.status)}`);
  }

  const { requireNativeModule } = await import("expo");
  const nativeControls = requireNativeModule<AndroidNativeUpdateControls>("T3NativeControls");
  if (update.sha256) {
    const actualSha256 = (await nativeControls.sha256File(downloaded.uri)).toLowerCase();
    if (actualSha256 !== update.sha256) {
      await FileSystem.deleteAsync(downloaded.uri, { idempotent: true });
      throw new Error("Downloaded APK failed SHA-256 verification.");
    }
  }

  return nativeControls.installApk(downloaded.uri);
}
