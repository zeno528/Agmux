<p align="center">
  <img src="src-tauri/icons/icon.svg" width="80" alt="Agmux" />
</p>

<h1 align="center">Agmux</h1>

<p align="center">
  <strong>Switch model providers for Codex, Claude Code, and Claude Desktop on macOS and Windows.</strong><br />
  Keep your profiles on your computer. Switch from the tray or try one in a single Claude Code session.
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
  <a href="docs/screenshots/codex-en.jpg"><img src="docs/screenshots/codex-en.jpg" width="49%" align="top" alt="Codex profiles with model, reasoning effort, and remaining quota" /></a>
  <a href="docs/screenshots/claude-code-en.jpg"><img src="docs/screenshots/claude-code-en.jpg" width="49%" align="top" alt="Claude Code profiles with shortcuts to launch a project terminal" /></a>
</p>

<p align="center">
  <a href="docs/screenshots/plugins-en.jpg"><img src="docs/screenshots/plugins-en.jpg" width="49%" align="top" alt="Installed plugins and marketplaces" /></a>
  <a href="docs/screenshots/skill-en.jpg"><img src="docs/screenshots/skill-en.jpg" width="49%" align="top" alt="Local Skills with separate switches for each client" /></a>
</p>

## Install

Open **Assets** on the [latest GitHub release](https://github.com/zeno528/Agmux/releases/latest). Choose the installer by its filename ending.

| Platform | Filename ends in | Installation |
| --- | --- | --- |
| macOS · Apple silicon | `macOS-arm64.dmg` | Open the disk image and drag Agmux to Applications. |
| macOS · Intel | `macOS-x64.dmg` | Open the disk image and drag Agmux to Applications. |
| Windows · x64 | `Windows-setup.exe` | Run the installer. Choose `Windows.msi` for MSI deployment. |

The updater uses the `.sig`, `.app.tar.gz`, and `latest.json` files. If your operating system can't verify the publisher, check the download source and filename before proceeding.

Open **Settings → App → Clients** to see installed clients, manage the Codex and Claude Code CLIs, and choose which clients appear in the sidebar. Install Claude Desktop separately if you plan to use it.

## Switch providers for the first time

Say you use Codex with your ChatGPT account and want to try DeepSeek without losing your usual setup.

1. Keep a working ChatGPT profile. If you don't have one, sign in under **Accounts**, then go to **Codex → Add provider → ChatGPT**. Select that account and save the profile as “Daily”.
2. Click **Add provider**, choose DeepSeek, enter your API key, select a model, and save. For your own gateway, choose **Custom** and enter a compatible endpoint and model ID.
3. On the new card, open **… → Test connection**. Review the result, then click **Use**. Restart Codex if automatic restarts are off in **Settings → App**. Send a message to check that the model responds.
4. To switch back, click **Use** on your original ChatGPT card or select it from the menu bar or system tray. Claude Code and Claude Desktop keep their own providers.

Codex and Claude Code both include presets for DeepSeek, MiniMax, Zhipu GLM, OpenRouter, Kimi, Qwen, and more. Plans and endpoints vary by client. If you already have a working config file, **Create from current config** in the empty profile list saves those settings as a card.

> **Duplicate a profile before experimenting.** Creating or editing an inactive profile leaves the current provider in place. Saving edits to the **active** Codex or Claude Code profile can immediately update the client's files.

## How each client works

### Codex · Accounts and models

Sign in to multiple ChatGPT accounts through your browser under **Accounts**. Check remaining quota and reset times, link different accounts to different profiles, or use an API key for a third-party provider.

Choose a model and reasoning effort on the card. Open the editor to inspect `config.toml`, the model catalog, and the authentication method. Cards show balances or usage where the provider supports it.

### Claude Code · A different provider for one project

Click the terminal icon on an **inactive** profile and choose a project directory. Agmux starts that session with `claude --settings`, leaving other terminals on their existing configuration. Sessions still share Claude Code sign-in, history, and trust decisions. On macOS, choose Terminal or Ghostty.

Map models separately for the main session, Opus, Sonnet, Haiku, and subagents. To return to your Claude login, run `/login` in Claude Code and select **Claude Account** in Agmux. If requests still go to a third party, check your shell environment and project settings for endpoint or credential overrides.

### Claude Desktop · Third-party models (Beta)

Add a provider under **Claude Desktop** and choose a connection mode. Desktop uses its own configuration, separate from Claude Code's `settings.json`.

| Mode | Where requests go | Keep Agmux running? |
| --- | --- | --- |
| Direct | Claude Desktop connects straight to one compatible provider. | No |
| Routing | The local gateway maps desktop model roles to model IDs at one provider. | Yes |
| Aggregation | The gateway combines multiple providers in one model list and routes each request to the provider for the selected model. | Yes |

For aggregation, select the providers to include, choose a default, and click **Apply aggregation**. The default provider defines the role mappings. If you see **Unapplied changes** after editing, apply the configuration again.

**Fully quit and reopen Claude Desktop after switching.** In Routing and Aggregation modes, open **Status** to inspect the gateway and trace a request to its provider and model. To go back, choose **Status → Switch to official inference** and restart Claude Desktop. Agmux keeps your saved profiles.

## MCP, plugins, and Skills

Your tools stay in place when you switch model providers. Select the client you want to manage before changing a tool.

- **MCP** supports local STDIO and remote HTTP servers. Test a connection, inspect the available tools, and compare changes one server at a time. **Update** keeps edits made in the client file and saves them to Agmux. **Revert** restores the saved version to the client file.
- Open **Plugins** to browse marketplaces and search for, install, or update plugins for Codex and Claude Code. Claude Code supports user, project, and local scopes. Some Codex connectors also need authorization in the Codex desktop app.
- Open **Skill** to import local Skills, preview `SKILL.md`, resolve naming conflicts, and enable each Skill separately for Codex and Claude Code. Turn off one client's switch to remove it there. **Delete** removes the managed copies from Agmux and both clients.

## Local data and backups

Agmux stores profiles and account data on your computer. Connection tests, quota checks, model discovery, and update checks contact the relevant services. When you choose a third-party model, that provider processes the content you send it.

| Location | Contents |
| --- | --- |
| `~/.agmux/` | SQLite database, settings, managed Skills, logs, and backups |
| `~/.codex/` | Codex configuration, model catalog, credentials, and MCP settings |
| `~/.claude/settings.json` | Claude Code user settings, provider, and model mappings |
| `~/.claude.json` | User-level MCP configuration for Claude Code |
| `Claude/` and `Claude-3p/` | Claude Desktop inference mode and third-party configuration under the system's application data directory |

Use **Settings → Data management** to create, export, or restore database backups and set a backup schedule and retention limit. To migrate from an older installation, export a backup there first, then restore it in the new installation.

**Export the current database before restoring another one.** A restore overwrites provider data and can also update active Claude Code settings and MCP entries for both Codex and Claude Code. Back up client directories separately if you need a complete copy. Keep databases, backups, authentication files, and screenshots containing credentials private.

## Troubleshooting

<details>
<summary>Why can I list models but not send a message?</summary>

The Claude Code connection test requests the model list. A key that can list models may lack access to a specific model. Check the key's permissions and the protocol your gateway supports. Codex uses the Responses API and Claude Code uses an Anthropic-compatible Messages API. For gateways without a model list, enter the model ID manually.

</details>

<details>
<summary>Why did several providers stop connecting at once?</summary>

Check the detected proxy or custom address in **Settings → General → Network**. Agmux won't silently fall back to a direct connection if the selected proxy fails. The app's proxy settings are separate from the clients' settings. Open the log directory from **Settings → About** for more detail.

</details>

<details>
<summary>Can I close the main window and keep the tray and gateway running?</summary>

Yes. Select **Lightweight mode** from the tray menu. Agmux releases the main window and rebuilds it when you reopen it. Keep the process running while Claude Desktop uses routing or aggregation.

</details>

## Local development

Agmux uses React, TypeScript, and Vite for the UI, with Tauri 2, Rust, and SQLite on the desktop. Use Node.js 24 to match CI, [pnpm 11.9.0](package.json), the [pinned Rust toolchain](rust-toolchain.toml), and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.

```bash
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` starts a local preview server with mock data. The install step also syncs local Skill pointers and hooks for Git, Codex, and Claude Code.

> **Desktop development uses real data.** `pnpm dev:tauri` shares `~/.agmux/` and client configuration with the installed app. Back up first and run one copy at a time. After a development build migrates the database, an older installed build may need an update to open it.

| Command | Result |
| --- | --- |
| `pnpm check` | Type checks, unit tests, style and localization checks, Rust formatting checks, Clippy, and Rust tests |
| `pnpm build` | Web frontend |
| `pnpm tauri build` | Native packages for the current platform, by default in `src-tauri/target/release/bundle/` |

To trace an action, start in the [feature UI](src/features/) and follow the [frontend API](src/api/index.ts) → [Tauri commands](src-tauri/src/commands.rs) → [Rust services](src-tauri/src/services/). For changes to client configuration sync, start with the [sync module](src-tauri/src/services/sync/).

[Issues](https://github.com/zeno528/Agmux/issues) and pull requests are welcome. Include the OS, Agmux version, client, and reproduction steps in bug reports. Redact credentials and private data from logs.

[MIT License](LICENSE)
