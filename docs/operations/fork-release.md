# 发布 yunwuneo/t3code

macOS、Windows 和 Linux 服务使用 [GitHub Releases](https://github.com/yunwuneo/t3code/releases)。iOS 从同一个 Release 标签构建，通过 TestFlight 更新。

## GitHub Actions 配置

macOS 正式发布需要 Developer ID 和公证。首次配置时，在 Apple Developer 后台注册专用的 macOS App ID，例如 `cn.neo7.t3code.desktop`，启用 Associated Domains，并为它创建 Developer ID provisioning profile。后续每个版本应保留同一 App ID 和签名团队。使用 Clerk 网页凭据时，将对应的 Team ID 和 App ID 加入该域的 Apple App Site Association 配置。

| 类型      | 名称                                                                                    |
| --------- | --------------------------------------------------------------------------------------- |
| Variables | `APPLE_TEAM_ID`、`T3CODE_MACOS_APP_ID`                                                  |
| Secrets   | `CSC_LINK`（Base64 编码的 Developer ID Application `.p12`）、`CSC_KEY_PASSWORD`         |
| Secrets   | `APPLE_API_KEY`（App Store Connect `.p8` 内容）、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER` |
| Secrets   | `MACOS_PROVISIONING_PROFILE`（Base64 编码的 provisioning profile）                      |

如果使用自己的 Clerk 和 Relay，在 Variables 中设置 `CLERK_PUBLISHABLE_KEY`、`CLERK_JWT_TEMPLATE`、`CLERK_CLI_OAUTH_CLIENT_ID` 和 `T3CODE_RELAY_URL`。可用 `CLERK_PASSKEY_RP_DOMAINS` 指定 macOS 网页凭据域，例如 `clerk.neo7.cn`，也可由 Clerk 发布密钥推导。Windows 可使用现有工作流的 [Azure Trusted Signing 配置](../../.github/workflows/release-desktop.yml)。

## 构建和发布

在 GitHub Actions 从 `main` 运行 **Fork release**。输入递增的三段版本号，例如 `0.1.14`。首次迁移时，版本号须高于设备上正在使用的构建。默认仅构建和验证产物，勾选 **publish** 才会在全部构建成功后发布 `v<version>`。

- **macOS** 下载对应芯片的 DMG，安装一次 fork 版本。后续在桌面应用里检查更新。已安装的官方版本需要先换成 fork 安装包。
- **Windows** 下载对应架构的 NSIS 安装程序，安装一次 fork 版本。后续由应用检查更新。后续发行包使用一致的 Windows 签名配置。
- **Linux** 在运行服务的账号下安装。脚本按架构下载 Release 归档、验证 SHA-256 并安装 CLI。已有背景服务用 `t3 service install` 从新 CLI 更新服务配置。如果 PATH 上有其他 `t3`，首次迁移使用新安装的完整路径。

```sh
curl -fsSL https://raw.githubusercontent.com/yunwuneo/t3code/main/scripts/install.sh -o /tmp/t3code-fork-install.sh
sh /tmp/t3code-fork-install.sh
~/.local/bin/t3 service install
```

此后服务器上运行 `~/.local/bin/t3 update`。使用后台服务时，也可从 fork 客户端发起远程更新。

## iOS TestFlight

用自己的 Expo 账号创建或关联 EAS 项目。在 App Store Connect 中准备对应 bundle ID `cn.neo7.t3code` 的 App 记录，为该项目配置 iOS 分发签名、EAS Submit 的 App Store Connect API key，以及自己的 production 环境变量。首次签名配置可用交互式 `eas credentials --platform ios` 完成。

在 GitHub Actions 的 Variables 中配置 `T3CODE_EAS_OWNER`、`T3CODE_EAS_PROJECT_ID` 和 `T3CODE_ASC_APP_ID`（App Store Connect 中的数字 ID）。在 Secrets 中设置该 Expo 账号的 `EXPO_TOKEN`。

从 `main` 运行 **Fork iOS TestFlight**，输入已发布的 `v<version>`。EAS 从该标签构建并提交到 TestFlight。等 Apple 处理完成后，把构建分配给内部测试组并在设备上开启自动更新。本流程使用原生 TestFlight 构建发布 iOS 更新。
