<p align="center">
  <img src="src-tauri/icons/icon.svg" width="80" alt="Agmux" />
</p>

<h1 align="center">Agmux</h1>

<p align="center">
  <strong>A local configuration manager for Codex, Claude Code, and Claude Desktop</strong><br />
  Manage multiple ChatGPT accounts in Codex and compare quotas and reset times. Switch providers independently for each client from a simple card view.
</p>

<p align="center">
  <a href="https://github.com/zeno528/Agmux/releases/latest"><strong>Download</strong></a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/zeno528/Agmux/issues">Issues</a>
</p>

<p align="center">
  <a href="https://github.com/zeno528/Agmux/releases/latest"><img src="https://img.shields.io/github/v/release/zeno528/Agmux?display_name=tag&sort=semver&style=flat-square" alt="Latest release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-555?style=flat-square" alt="Windows and macOS" />
</p>

<p align="center">
  <a href="docs/screenshots/codex-en.png"><img src="docs/screenshots/codex-en.png" width="49%" align="top" alt="Codex profiles with model, reasoning effort, and remaining quota" /></a>
  <a href="docs/screenshots/claude-code-en.png"><img src="docs/screenshots/claude-code-en.png" width="49%" align="top" alt="Claude Code profiles with shortcuts to launch a project terminal" /></a>
</p>

## Key features

- **ChatGPT accounts in Codex.** Link each profile to a ChatGPT account and compare remaining quotas and reset times before switching.
- **Provider cards.** Review providers, models, and usage in one view. Adjust reasoning effort directly on a Codex card or switch profiles from the macOS menu bar or Windows system tray.
- **Per-session providers.** Start a Claude Code terminal with a different provider while preserving the configuration of other sessions.
- **Multi-provider access.** Combine models from several providers in one Claude Desktop model list through a local gateway (Beta).

## Quick start

### Installation

Download the installer for your platform from **Assets** on the [latest GitHub release](https://github.com/zeno528/Agmux/releases/latest). Match the filename suffix to the table below.

| Platform | Filename suffix | Installation |
| --- | --- | --- |
| macOS · Apple silicon | `macOS-arm64.dmg` | Drag Agmux to Applications. |
| macOS · Intel | `macOS-x64.dmg` | Drag Agmux to Applications. |
| Windows · x64 | `Windows-setup.exe` | Run the installer. Use `Windows.msi` for managed deployments. |

The automatic updater uses `.sig`, `.app.tar.gz`, and `latest.json`. If the operating system cannot verify the publisher, confirm the download source and filename before proceeding.

Under **Settings → App → Clients**, review installed clients, manage the Codex and Claude Code CLIs, and choose which clients appear in the sidebar. Claude Desktop requires a separate installation.

### Create and apply a profile

Each card represents a provider profile. In Codex, a profile can use a ChatGPT account or a third-party API key.

1. **Preserve your existing configuration.** If Codex is already configured, select **Create from current config** in the empty profile list to save the current settings as a card.
2. **Add a provider.** For ChatGPT, sign in through your browser under **Accounts**, then link the account under **Codex → Add provider → ChatGPT**. For a third-party service, select a preset and enter the API key and model. For a custom gateway, select **Custom** and specify a compatible endpoint and model ID.
3. **Verify and apply.** Select **… → Test connection** on the new card. Review the result and click **Use**. Restart Codex manually if automatic restarts are disabled under **Settings → App**. Send a message to verify access to the model.
4. **Switch profiles.** Select **Use** on another card or choose a profile from the menu bar or system tray. Switching Codex profiles leaves the providers for Claude Code and Claude Desktop unchanged.

> **When changes take effect**
>
> Creating or editing an inactive profile leaves the current provider in place. Saving changes to an active Codex or Claude Code profile may update the client's files immediately. Duplicate the profile before testing new parameters.

## Client configuration

Codex and Claude Code include presets for DeepSeek, MiniMax, Zhipu GLM, OpenRouter, Kimi, Qwen, and other providers. Supported plans and endpoints vary by client.

### Codex

Multi-account management applies only to **ChatGPT accounts**. The **Accounts** view shows each account's remaining quota and reset time. Choose the model and reasoning effort on the profile card. Third-party cards also display balances or usage when the provider supports these queries.

The profile editor provides access to authentication settings, the model catalog, and `config.toml`.

### Claude Code

Claude Code supports separate model mappings for the main session, Opus, Sonnet, Haiku, and subagents.

- **Session scope.** Select the terminal icon on an inactive profile and choose a project directory. Agmux starts a new session with `claude --settings`. Other terminals retain their existing configuration. On macOS, choose Terminal or Ghostty.
- **Shared state.** Sessions share Claude Code sign-in, history, and trust decisions.
- **Claude authentication.** To restore your Claude login, run `/login` in Claude Code and select **Claude Account** in Agmux. If requests still reach a third party, check shell variables and project settings for endpoint or credential overrides.

### Claude Desktop (Beta)

Claude Desktop maintains its own configuration independently of Claude Code's `settings.json`. After adding a provider, choose a connection mode based on how you want to route requests.

| Mode | Where requests go | Keep Agmux running? |
| --- | --- | --- |
| Direct | Claude Desktop connects straight to one compatible provider. | No |
| Routing | The local gateway maps desktop model roles to model IDs at one provider. | Yes |
| Aggregation | The gateway combines multiple providers in one model list and routes each request to the provider for the selected model. | Yes |

For aggregation, select the participating providers, choose a default, and click **Apply aggregation**. The default provider defines the model role mappings. If **Unapplied changes** appears after an edit, apply the configuration again.

**Fully quit and reopen Claude Desktop after switching.** In Routing and Aggregation modes, **Status** shows gateway health and the provider and model used for each request. To restore the official service, select **Status → Switch to official inference** and restart Claude Desktop. Agmux retains your saved profiles.

## MCP, plugins, and Skills

Each client has its own tool configuration. Switching model providers preserves installed tools.

<p align="center">
  <a href="docs/screenshots/plugins-en.png"><img src="docs/screenshots/plugins-en.png" width="49%" align="top" alt="Installed plugins and marketplaces" /></a>
  <a href="docs/screenshots/skill-en.png"><img src="docs/screenshots/skill-en.png" width="49%" align="top" alt="Local Skills with separate switches for each client" /></a>
</p>

| Module | Capabilities | Scope |
| --- | --- | --- |
| MCP | Configure local STDIO and remote HTTP servers, test connections, inspect tools, and compare configurations. | **Update** imports edits from the client file into Agmux. **Revert** writes the saved version back to the client. |
| Plugins | Browse marketplaces and search for, install, or update Codex and Claude Code plugins. | Claude Code supports user, project, and local scopes. Some Codex connectors require authorization in the desktop app. |
| Skills | Import local Skills, preview `SKILL.md`, and compare versions with the same name. | Enable Skills separately for Codex and Claude Code. **Delete** removes the managed copies from Agmux and both clients. |

## Local data and backups

Agmux stores profiles and account data locally. Connection tests, quota checks, model discovery, and update checks contact the relevant services. Third-party providers process the requests you send to their models.

| Location | Contents |
| --- | --- |
| `~/.agmux/` | SQLite database, settings, managed Skills, logs, and backups |
| `~/.codex/` | Codex configuration, model catalog, credentials, and MCP settings |
| `~/.claude/settings.json` | Claude Code user settings, provider, and model mappings |
| `~/.claude.json` | User-level MCP configuration for Claude Code |
| `Claude/` and `Claude-3p/` | Claude Desktop inference mode and third-party configuration under the system's application data directory |

Use **Settings → Data management** to create, export, or restore database backups and configure the backup schedule and retention limit. To migrate between versions, export a backup from the older installation and restore it in the newer one.

> **Restoring a backup overwrites current provider data.** It may also change active Claude Code settings and MCP entries for Codex and Claude Code. Export the current database first and back up client directories separately. Keep databases, backups, authentication files, and screenshots containing credentials private.

## Operation and troubleshooting

### Background operation

Enable **Lightweight mode** from the tray menu to release the main window while keeping profile switching and the local gateway available. Agmux recreates the window when reopened. Claude Desktop requires the Agmux process to remain active in Routing and Aggregation modes.

### Model requests fail after a successful connection test

The Claude Code connection test retrieves the model list. A key with permission to list models may lack access to a specific model. Verify the model ID, API key permissions, and gateway protocol. Codex uses the Responses API. Claude Code uses an Anthropic-compatible Messages API. Enter the model ID manually if the gateway does not provide a model list.

### Several providers fail to connect

Check the detected proxy or custom address under **Settings → General → Network**. Agmux manages its proxy separately from client settings. If the selected proxy fails, Agmux does not fall back to a direct connection. Open the log directory from **Settings → About** for diagnostics.

## Development and contributing

The frontend uses React, TypeScript, and Vite. The desktop application uses Tauri 2, Rust, and SQLite. Install Node.js 24, [pnpm 11.9.0](package.json), the [pinned Rust toolchain](rust-toolchain.toml), and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Installation synchronizes local Skill pointers and hooks for Git, Codex, and Claude Code. `pnpm dev` starts a browser preview with mock data.

> **Desktop development uses real data.** `pnpm dev:tauri` shares `~/.agmux/` and client configuration with the installed app. Back up first and run one copy at a time. After a development build migrates the database, an older installed build may require an update to open it.

| Command | Result |
| --- | --- |
| `pnpm check` | Type checks, unit tests, style and localization checks, Rust formatting checks, Clippy, and Rust tests |
| `pnpm build` | Web frontend |
| `pnpm tauri build` | Native packages for the current platform, by default in `src-tauri/target/release/bundle/` |

Follow an action from the [feature UI](src/features/) through the [frontend API](src/api/index.ts), [Tauri commands](src-tauri/src/commands.rs), and [Rust services](src-tauri/src/services/). The [sync module](src-tauri/src/services/sync/) coordinates updates to client configuration.

[Issues](https://github.com/zeno528/Agmux/issues) and pull requests are welcome. Include the operating system, Agmux version, affected client, and reproduction steps in bug reports. Remove credentials and personal information from logs before sharing.

[MIT License](LICENSE)
