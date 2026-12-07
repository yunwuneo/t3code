#!/usr/bin/env node
/* oxlint-disable t3code/no-global-process-runtime -- Standalone CLI script without an Effect runtime. */
// @effect-diagnostics nodeBuiltinImport:off - Standalone local release uploader for FaynoSync.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  DEFAULT_FAYNOSYNC_APP_NAME,
  DEFAULT_FAYNOSYNC_URL,
  toFaynoSyncArch,
  toFaynoSyncPlatform,
  toFaynoSyncVersion,
  type FaynoSyncArch,
  type FaynoSyncChannel,
  type FaynoSyncPlatform,
  type FaynoSyncUpdater,
} from "@t3tools/shared/faynoSync";

interface FileDigest {
  readonly name: string;
  readonly md5: string;
  readonly sha256: string;
  readonly sha512: string;
  readonly length: number;
}

function isInlineFeedFile(filePath: string, updater: FaynoSyncUpdater): boolean {
  const base = NodePath.basename(filePath);
  if (updater === "electron-builder") return /\.ya?ml$/i.test(base);
  if (updater === "sparkle") return /^appcast.*\.xml$/i.test(base);
  if (updater === "velopack") return /^releases\.[^/]+\.json$/i.test(base);
  if (updater === "squirrel_windows") return base === "RELEASES";
  return false;
}

async function hashFile(filePath: string): Promise<FileDigest> {
  const md5 = NodeCrypto.createHash("md5");
  const sha256 = NodeCrypto.createHash("sha256");
  const sha512 = NodeCrypto.createHash("sha512");
  let length = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = NodeFS.createReadStream(filePath);
    stream.on("data", (chunk) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      length += buf.length;
      md5.update(buf);
      sha256.update(buf);
      sha512.update(buf);
    });
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return {
    name: NodePath.basename(filePath),
    md5: md5.digest("hex"),
    sha256: sha256.digest("hex"),
    sha512: sha512.digest("hex"),
    length,
  };
}

function curlPresignedPut(
  url: string,
  headers: Record<string, string>,
  filePath: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = [
      "-sS",
      "--fail-with-body",
      "-o",
      "-",
      "-w",
      "\nHTTP_STATUS:%{http_code} SPEED:%{speed_upload} TIME:%{time_total}\n",
      "-X",
      "PUT",
      "--upload-file",
      filePath,
      "--config",
      "-",
    ];
    const child = NodeChildProcess.spawn("curl", args, { stdio: ["pipe", "pipe", "pipe"] });
    const configLines = [
      `url = ${JSON.stringify(url)}`,
      ...Object.entries(headers).map(([k, v]) => `header = ${JSON.stringify(`${k}: ${v}`)}`),
    ];
    child.stdin.write(`${configLines.join("\n")}\n`);
    child.stdin.end();
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += String(d)));
    child.stderr.on("data", (d) => (stderr += String(d)));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `curl PUT failed for ${NodePath.basename(filePath)} (exit ${String(code)}): ${stderr || stdout}`,
          ),
        );
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

function discoverReleaseFiles(input: {
  readonly releaseDir: string;
  readonly version: string;
  readonly platform: FaynoSyncPlatform;
  readonly arch: FaynoSyncArch;
  readonly updater: FaynoSyncUpdater;
}): string[] {
  const buildArch = input.arch === "amd64" ? "x64" : input.arch;
  const prefix = `T3-Code-${input.version}-${buildArch}.`;
  const candidates: string[] = [];

  if (input.platform === "darwin") {
    if (input.updater === "electron-builder") {
      candidates.push(
        "latest-mac.yml",
        `${prefix}dmg`,
        `${prefix}dmg.blockmap`,
        `${prefix}zip`,
        `${prefix}zip.blockmap`,
      );
    } else {
      candidates.push(`${prefix}dmg`);
    }
  } else if (input.platform === "windows") {
    if (input.updater === "electron-builder") {
      candidates.push("latest.yml", `${prefix}exe`, `${prefix}exe.blockmap`);
    } else {
      candidates.push(`${prefix}exe`);
    }
  } else if (input.platform === "linux") {
    if (input.updater === "electron-builder") {
      const yml = input.arch === "arm64" ? "latest-linux-arm64.yml" : "latest-linux.yml";
      candidates.push(yml, `${prefix}AppImage`, `T3-Code-${buildArch}.AppImage`);
    } else {
      candidates.push(`${prefix}AppImage`, `T3-Code-${buildArch}.AppImage`);
    }
  }

  return candidates
    .map((name) => NodePath.join(input.releaseDir, name))
    .filter((filePath) => NodeFS.existsSync(filePath));
}

function readDesktopVersion(repoRoot: string): string {
  const pkgPath = NodePath.join(repoRoot, "apps/desktop/package.json");
  const pkg = JSON.parse(NodeFS.readFileSync(pkgPath, "utf8")) as { version?: string };
  if (!pkg.version) throw new Error(`Missing version in ${pkgPath}`);
  return pkg.version;
}

async function main() {
  const { values } = NodeUtil.parseArgs({
    options: {
      server: { type: "string", default: DEFAULT_FAYNOSYNC_URL },
      app: { type: "string", default: DEFAULT_FAYNOSYNC_APP_NAME },
      channel: { type: "string", default: "stable" },
      platform: { type: "string" },
      arch: { type: "string" },
      updater: { type: "string" },
      version: { type: "string" },
      "fayno-version": { type: "string" },
      "release-dir": { type: "string", default: "release" },
      file: { type: "string", multiple: true },
      changelog: { type: "string" },
      "changelog-file": { type: "string" },
      "token-file": { type: "string" },
      draft: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });

  const repoRoot = NodePath.resolve(import.meta.dirname, "..");
  const serverUrl = values.server.replace(/\/+$/, "");
  const appName = values.app;
  const channel = values.channel as FaynoSyncChannel;
  const platform = toFaynoSyncPlatform(values.platform ?? process.platform);
  const arch = toFaynoSyncArch(values.arch ?? (platform === "darwin" ? "universal" : process.arch));
  const updater = (values.updater ??
    (platform === "darwin" ? "electron-builder" : "manual")) as FaynoSyncUpdater;
  const appVersion = values.version ?? readDesktopVersion(repoRoot);
  const faynoVersion = values["fayno-version"] ?? toFaynoSyncVersion(appVersion);
  const releaseDir = NodePath.resolve(repoRoot, values["release-dir"]);

  const explicitFiles = (values.file ?? []).map((f) => NodePath.resolve(f));
  const targetFiles =
    explicitFiles.length > 0
      ? explicitFiles
      : discoverReleaseFiles({
          releaseDir,
          version: appVersion,
          platform,
          arch,
          updater,
        });

  if (targetFiles.length === 0) {
    throw new Error(
      `No release artifacts found for ${platform}/${arch} (${appVersion}) in ${releaseDir}. Pass --file explicitly.`,
    );
  }

  const inlineFeeds = targetFiles.filter((filePath) => isInlineFeedFile(filePath, updater));
  const binaryFiles = targetFiles.filter((filePath) => !isInlineFeedFile(filePath, updater));
  if (binaryFiles.length === 0) {
    throw new Error("At least one binary artifact is required for presigned upload.");
  }

  const changelog = values["changelog-file"]
    ? NodeFS.readFileSync(NodePath.resolve(values["changelog-file"]), "utf8")
    : (values.changelog ?? "");

  const fileMetas = await Promise.all(binaryFiles.map(hashFile));

  console.log(
    JSON.stringify(
      {
        server: serverUrl,
        app_name: appName,
        app_version: appVersion,
        fayno_version: faynoVersion,
        channel,
        platform,
        arch,
        updater,
        publish: !values.draft,
        inline_feeds: inlineFeeds.map((f) => NodePath.basename(f)),
        files: fileMetas,
      },
      null,
      2,
    ),
  );

  if (values["dry-run"]) {
    console.log("Dry run complete. No requests sent.");
    return;
  }

  const token = (
    process.env.FAYNOSYNC_TOKEN ||
    (values["token-file"] ? NodeFS.readFileSync(values["token-file"], "utf8") : "")
  ).trim();
  if (!token) {
    throw new Error("Missing FAYNOSYNC_TOKEN (set env FAYNOSYNC_TOKEN or pass --token-file).");
  }

  const form = new FormData();
  form.append(
    "data",
    JSON.stringify({
      app_name: appName,
      version: faynoVersion,
      channel,
      platform,
      arch,
      updater,
      publish: !values.draft,
      ...(changelog ? { changelog } : {}),
    }),
  );
  form.append("files", JSON.stringify(fileMetas));
  for (const feedPath of inlineFeeds) {
    form.append("file", new Blob([NodeFS.readFileSync(feedPath)]), NodePath.basename(feedPath));
  }

  console.log(`Calling POST ${serverUrl}/upload/init ...`);
  const initRes = await fetch(`${serverUrl}/upload/init`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const initText = await initRes.text();
  if (!initRes.ok) {
    throw new Error(`POST /upload/init failed (${String(initRes.status)}): ${initText}`);
  }
  const initJson = JSON.parse(initText) as {
    upload_id: string;
    expires_at?: string;
    files?: Array<{ name: string; url: string; headers?: Record<string, string> }>;
  };
  console.log(
    `INIT_OK upload_id=${initJson.upload_id} files=${String(initJson.files?.length ?? 0)}`,
  );

  const fileMap = new Map(binaryFiles.map((filePath) => [NodePath.basename(filePath), filePath]));
  await Promise.all(
    (initJson.files ?? []).map(async (entry) => {
      const localPath = fileMap.get(entry.name);
      if (!localPath) throw new Error(`Unexpected presigned file entry: ${entry.name}`);
      const parsed = new URL(entry.url);
      console.log(`PUT ${entry.name} -> ${parsed.origin}${parsed.pathname}`);
      const output = await curlPresignedPut(entry.url, entry.headers ?? {}, localPath);
      console.log(`PUT_OK ${entry.name}: ${output}`);
    }),
  );

  console.log(`Calling POST ${serverUrl}/upload/complete ...`);
  const completeRes = await fetch(`${serverUrl}/upload/complete`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ upload_id: initJson.upload_id }),
  });
  const completeText = await completeRes.text();
  if (!completeRes.ok) {
    throw new Error(
      `POST /upload/complete failed (${String(completeRes.status)}): ${completeText}`,
    );
  }
  console.log(`COMPLETE_OK (${String(completeRes.status)}): ${completeText}`);

  // Verify via GET /search
  const searchRes = await fetch(`${serverUrl}/search?app_name=${encodeURIComponent(appName)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!searchRes.ok) {
    throw new Error(`GET /search failed (${String(searchRes.status)})`);
  }
  const searchJson = (await searchRes.json()) as {
    items?: Array<{
      ID: string;
      Version: string;
      Channel: string;
      Published: boolean;
      Artifacts?: Array<{ link: string; platform: string; arch: string; package: string }>;
    }>;
  };
  const record = searchJson.items?.find(
    (item) => item.Version === faynoVersion && item.Channel === channel,
  );
  if (!record) {
    throw new Error(`Published version ${faynoVersion} (${channel}) not found in /search`);
  }
  console.log(
    `VERIFY_OK id=${record.ID} version=${record.Version} published=${String(record.Published)} artifacts=${String(record.Artifacts?.length ?? 0)}`,
  );
  console.log(`Portal: ${serverUrl}/`);
}

await main();
