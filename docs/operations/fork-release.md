# 发布 yunwuneo/t3code（本地构建 + FaynoSync）

本项目已停用 GitHub Actions 发布工作流，所有桌面端与移动端构建均在**本地完成**，并通过 Presigned URL 直传发布至内部统一更新源 [https://updates.neo7.cn/](https://updates.neo7.cn/)（FaynoSync v2.11 + 阿里云 OSS 私有直链）。

## 环境变量（严禁提交进 Git）

| 变量名                           | 用途                                                                                                                      | 范围                                           |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `FAYNOSYNC_TOKEN`                | 发布上传鉴权（`Authorization: Bearer`），仅本地发布脚本使用                                                               | **严禁注入客户端或提交仓库**                   |
| `TEAM_UPDATE_TOKEN`              | 客户端只读更新鉴权（`X-Update-Token`），构建时注入桌面端与移动端                                                          | 写入 `.env.local` 或构建环境，**严禁提交仓库** |
| `T3CODE_UPDATE_SERVER_URL`       | 更新源地址，默认 `https://updates.neo7.cn`                                                                                | 可选                                           |
| `T3CODE_DESKTOP_UPDATE_FEED_URL` | 写入 `app-update.yml` 的 generic Feed 地址，例如 `https://updates.neo7.cn/artifacts/t3code-admin/stable/darwin/universal` | 桌面端打包时传入                               |

## 本地构建与发布

1. **统一版本号**：
   - 使用 `node scripts/update-release-package-versions.ts <X.Y.Z>-neo` 同步更新 `apps/{desktop,server,web}/package.json` 与 `packages/contracts/package.json`。
   - 上传至 FaynoSync 时，[scripts/publish-faynosync.ts](../../scripts/publish-faynosync.ts) 会自动将 `<X.Y.Z>-neo` 映射为纯数字 `<X.Y.Z>.1`（可通过 `--fayno-version` 覆盖）。
2. **构建桌面端产物（以 macOS Universal 为例）**：
   ```sh
   export PATH="$PWD/node_modules/.bin:$HOME/.cargo/bin:$PATH"
   T3CODE_DESKTOP_UPDATE_FEED_URL="https://updates.neo7.cn/artifacts/t3code-admin/stable/darwin/universal" \
     node scripts/build-desktop-artifact.ts --platform mac --target dmg --arch universal
   ```
   - `TEAM_UPDATE_TOKEN` 会自动从环境变量或 `.env.local` 注入至构建产物，客户端检查与下载更新时通过 `X-Update-Token` 请求头鉴权（避免 302 跳转阿里云 OSS 时发生 `Authorization` 头冲突）。
   - 其他平台使用 `node scripts/build-desktop-artifact.ts --platform <win|linux> --target <nsis|AppImage> --arch <x64|arm64>`。
3. **直传发布到 `https://updates.neo7.cn`**：
   ```sh
   node scripts/publish-faynosync.ts \
     --platform darwin \
     --arch universal \
     --updater electron-builder \
     --changelog-file /tmp/changelog.md
   ```
   - 脚本自动计算 MD5 / SHA-256 / SHA-512，执行 `POST /upload/init`（内联 `latest-mac.yml`）→ `PUT` 直传阿里云 OSS → `POST /upload/complete`，并自动调用 `GET /search?app_name=t3code` 校验入库。

## 应用内自动更新机制

- **Desktop（Electron）**：[DesktopUpdates.ts](../../apps/desktop/src/updates/DesktopUpdates.ts) 在启动与轮询检查时携带只读 `X-Update-Token` 调用 `/checkVersion?...&owner=admin&updater=electron-builder`，解析 `302` 指向的版本目录并交由 `electron-updater` 拉取 `latest-*.yml`、校验 SHA-512 与签名后完成更新。
- **Android**：[fayno-updates.ts](../../apps/mobile/src/features/updates/fayno-updates.ts) 携带 `X-Update-Token` 查询 `/checkVersion?...&platform=android&updater=manual`，跟随 `302` 下载 APK、校验 SHA-256 并通过 `FileProvider`（需 `REQUEST_INSTALL_PACKAGES` 权限）唤起系统安装器。
- **iOS**：携带 `X-Update-Token` 查询 `/checkVersion?...&platform=ios&updater=manual`，有新版本时引导跳转 [https://updates.neo7.cn/](https://updates.neo7.cn/) 触发 OTA 安装。
