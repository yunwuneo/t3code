export const DEFAULT_FAYNOSYNC_URL = "https://updates.neo7.cn";
export const DEFAULT_FAYNOSYNC_APP_NAME = "t3code";
export const DEFAULT_FAYNOSYNC_OWNER = "admin";
export const FAYNOSYNC_UPDATE_TOKEN_HEADER = "X-Update-Token";

export type FaynoSyncPlatform = "darwin" | "windows" | "linux" | "ios" | "android";
export type FaynoSyncArch = "universal" | "arm64" | "amd64";
export type FaynoSyncChannel = "stable" | "beta";
export type FaynoSyncUpdater =
  | "manual"
  | "electron-builder"
  | "sparkle"
  | "velopack"
  | "squirrel_darwin"
  | "squirrel_windows"
  | "tauri";

/**
 * FaynoSync rejects non-numeric versions (e.g. `0.1.14-neo`).
 * Map `<major>.<minor>.<patch>-neo` -> `<major>.<minor>.<patch>.1` and
 * `<major>.<minor>.<patch>-neo.<n>` -> `<major>.<minor>.<patch>.<n>`.
 */
export function toFaynoSyncVersion(rawVersion: string): string {
  const trimmed = rawVersion.trim().replace(/^v/i, "");
  if (/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(trimmed)) {
    return trimmed;
  }
  const match = /^(\d+\.\d+\.\d+)(?:-[0-9A-Za-z-]+(?:\.(\d+))?)?/.exec(trimmed);
  if (!match?.[1]) return trimmed;
  const suffixNumber = match[2] && /^\d+$/.test(match[2]) ? match[2] : "1";
  return `${match[1]}.${suffixNumber}`;
}

export function toFaynoSyncPlatform(platform: string): FaynoSyncPlatform {
  switch (platform.trim().toLowerCase()) {
    case "darwin":
    case "mac":
    case "macos":
      return "darwin";
    case "win32":
    case "win":
    case "windows":
      return "windows";
    case "linux":
      return "linux";
    case "ios":
      return "ios";
    case "android":
      return "android";
    default:
      return "linux";
  }
}

export function toFaynoSyncArch(arch: string): FaynoSyncArch {
  switch (arch.trim().toLowerCase()) {
    case "universal":
      return "universal";
    case "arm64":
    case "aarch64":
      return "arm64";
    case "x64":
    case "x86_64":
    case "amd64":
      return "amd64";
    default:
      return "amd64";
  }
}

export function buildFaynoSyncCheckVersionUrl(input: {
  readonly serverUrl?: string | undefined;
  readonly appName?: string | undefined;
  readonly owner?: string | undefined;
  readonly version: string;
  readonly channel?: FaynoSyncChannel | undefined;
  readonly platform: FaynoSyncPlatform;
  readonly arch: FaynoSyncArch;
  readonly updater: FaynoSyncUpdater;
}): string {
  const base = (input.serverUrl?.trim() || DEFAULT_FAYNOSYNC_URL).replace(/\/+$/, "");
  const url = new URL(`${base}/checkVersion`);
  url.searchParams.set("app_name", input.appName?.trim() || DEFAULT_FAYNOSYNC_APP_NAME);
  url.searchParams.set("version", toFaynoSyncVersion(input.version));
  url.searchParams.set("channel", input.channel ?? "stable");
  url.searchParams.set("platform", input.platform);
  url.searchParams.set("arch", input.arch);
  url.searchParams.set("owner", input.owner?.trim() || DEFAULT_FAYNOSYNC_OWNER);
  url.searchParams.set("updater", input.updater);
  return url.toString();
}

/**
 * Strip the YAML filename and signed query params from a FaynoSync 302 Location
 * so electron-updater's GenericProvider can fetch `latest-*.yml`, `.zip`, and `.blockmap`
 * from that directory using `X-Update-Token`.
 */
export function resolveFaynoSyncFeedDirectory(
  locationHeader: string,
  baseUrl: string = DEFAULT_FAYNOSYNC_URL,
): string | null {
  try {
    const resolved = new URL(locationHeader, baseUrl);
    const slashIndex = resolved.pathname.lastIndexOf("/");
    if (slashIndex <= 0) return null;
    return `${resolved.origin}${resolved.pathname.slice(0, slashIndex)}`;
  } catch {
    return null;
  }
}
