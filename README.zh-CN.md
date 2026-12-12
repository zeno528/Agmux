<p align="center">
  <img src="src-tauri/icons/icon.svg" width="80" alt="Agmux" />
</p>

<h1 align="center">Agmux</h1>

<p align="center">
  <strong>在 macOS 和 Windows 上切换 Codex、Claude Code 和 Claude Desktop 的模型供应商。</strong><br />
  把账号、接口和模型存为本地卡片。从托盘切换，或只在一个 Claude Code 终端里试用。
</p>

<p align="center">
  <a href="https://github.com/zeno528/Agmux/releases/latest"><strong>下载 Agmux</strong></a> ·
  <a href="README.md">English</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="https://github.com/zeno528/Agmux/issues">反馈问题</a>
</p>

<p align="center">
  <a href="https://github.com/zeno528/Agmux/releases/latest"><img src="https://img.shields.io/github/v/release/zeno528/Agmux?display_name=tag&sort=semver&style=flat-square" alt="最新发行版" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-555?style=flat-square" alt="Windows 和 macOS" />
</p>

<p align="center">
  <a href="docs/screenshots/codex-zh.jpg"><img src="docs/screenshots/codex-zh.jpg" width="49%" align="top" alt="Codex 供应商卡片，显示当前模型、推理强度和账号额度" /></a>
  <a href="docs/screenshots/claude-code-zh.jpg"><img src="docs/screenshots/claude-code-zh.jpg" width="49%" align="top" alt="Claude Code 供应商卡片和项目终端入口" /></a>
</p>

<p align="center">
  <a href="docs/screenshots/plugins-zh.jpg"><img src="docs/screenshots/plugins-zh.jpg" width="49%" align="top" alt="插件列表和市场管理" /></a>
  <a href="docs/screenshots/skill-zh.jpg"><img src="docs/screenshots/skill-zh.jpg" width="49%" align="top" alt="本地 Skill 列表和各客户端的启用开关" /></a>
</p>

## 安装

从 [GitHub Releases](https://github.com/zeno528/Agmux/releases/latest) 的 **Assets** 里，按文件名末尾选择安装包。

| 系统 | 下载哪个文件 | 怎么安装 |
| --- | --- | --- |
| macOS · Apple 芯片 | `macOS-arm64.dmg` | 打开磁盘映像，把 Agmux 拖到「应用程序」 |
| macOS · Intel | `macOS-x64.dmg` | 同上 |
| Windows · x64 | `Windows-setup.exe` | 运行安装程序。需要 MSI 时选 `Windows.msi` |

`.sig`、`.app.tar.gz` 和 `latest.json` 供自动更新使用。系统若提示无法验证开发者，请先核对下载来源和文件名。

打开 **设置 → 应用 → 客户端**，可以查看已安装的客户端、管理 Codex 和 Claude Code 的 CLI，并选择侧边栏显示哪些入口。Claude Desktop 需要单独安装。

## 第一次切换供应商

假设你平时用 ChatGPT 登录 Codex，今天想试一下 DeepSeek，同时保留原来的工作环境。

1. 先保留一张能用的 ChatGPT 卡片。如果还没有，在 **账号** 中登录 ChatGPT，然后到 **Codex → 添加供应商 → ChatGPT**，绑定这个账号，保存为「日常」。
2. 点 **添加供应商**，选择 DeepSeek，填写 API Key，选好模型并保存。使用自己的网关时，选 **自定义**，填写兼容的接口地址和模型 ID。
3. 打开新卡片的 **… → 测试连通**。确认结果后，点 **使用**。如果未在 **设置 → 应用** 开启自动重启，请手动重启 Codex。发一条消息，确认模型能正常回答。
4. 想切回去时，在原来的 ChatGPT 卡片上点 **使用**，或从菜单栏、系统托盘选择原来的配置。Claude Code 和 Claude Desktop 会继续使用各自的供应商。

Codex 和 Claude Code 都有 DeepSeek、MiniMax、智谱 GLM、OpenRouter、Kimi 和通义千问等预设。不同客户端支持的套餐和端点可能不同。已有配置文件时，可在空列表中点 **从当前配置新建**，直接保存现有设置。

> **想试新参数，先复制卡片。** 新建或编辑未启用的卡片不会切换供应商。编辑 Codex 或 Claude Code 正在使用的卡片时，保存可能直接更新客户端配置文件。

## 三个客户端，三种用法

### Codex · 管理账号和模型

在 **账号** 中通过浏览器登录多个 ChatGPT 账号，查看额度和重置时间。可以给不同卡片绑定不同账号，也可以为第三方供应商填写 API Key。

从卡片上选择模型和推理强度。需要精细调整时，打开编辑器检查 `config.toml`、模型目录和认证方式。支持查询的供应商会在卡片上显示余额或用量。

### Claude Code · 只给一个项目换供应商

在一张尚未启用的卡片上点终端图标，选择项目目录。Agmux 会用 `claude --settings` 启动这次会话，其他终端继续沿用原来的配置。不同会话仍共享 Claude Code 的登录、历史和信任记录。在 macOS 上可以选择「终端」或 Ghostty。

可以为主会话、Opus、Sonnet、Haiku 和子代理分别映射模型。要恢复 Claude 自己的登录，先在 Claude Code 中执行 `/login`，再使用 **Claude Account**。如果请求仍走第三方接口，检查 Shell 环境变量和项目级设置是否指定了其他地址或凭据。

### Claude Desktop · 接入第三方模型（Beta）

在 **Claude Desktop** 中添加供应商，按需要选择接入模式。桌面端有独立的配置，不读取 Claude Code 的 `settings.json`。

| 模式 | 请求如何发送 | 需要保持 Agmux 运行 |
| --- | --- | --- |
| 直连 | Claude Desktop 直接请求一家兼容的供应商 | 否 |
| 路由 | 本地网关把桌面端的模型角色映射到一家供应商的实际模型 ID | 是 |
| 聚合 | 本地网关把多家供应商的模型放进同一个列表，按所选模型转发请求 | 是 |

聚合时，勾选成员并选择默认供应商，再点 **应用聚合**。默认供应商决定角色映射。编辑后若显示「有更改未应用」，请重新应用配置。

切换后，**完全退出并重新打开 Claude Desktop**。路由和聚合模式下，打开 **运行状态** 可以检查网关，查看每次请求实际使用的供应商和模型。要恢复官方服务，点 **运行状态 → 切回官方推理**，再重启桌面端。已保存的卡片会保留。

## 管理 MCP、插件和 Skill

切换模型供应商时，无需重新安装工具。需要调整工具时，先选对客户端。

- **MCP** 支持本地 STDIO 和远程 HTTP 服务。可以测试连接、查看工具列表，并逐项比较客户端文件与 Agmux 保存的配置。想保留在外部编辑器里做的修改，选 **更新**。想用数据库里的版本还原客户端，选 **撤销**。
- **插件** 可以浏览市场、搜索、安装和升级 Codex 与 Claude Code 插件。Claude Code 的开关有用户、项目和本地范围。部分 Codex 连接器还需要在 Codex 桌面端单独登录授权。
- **Skill** 可以从本机导入、预览 `SKILL.md`、比较同名版本，再分别为 Codex 和 Claude Code 启用。只想停用一端时，关闭对应开关即可。选择 **删除** 会同时移除 Agmux 保存的副本和两个客户端中的受管副本。

## 数据、备份与恢复

Agmux 把配置和账号数据保存在本机。测试连接、查询额度、获取模型和检查更新时，应用会访问相应服务。发给第三方模型的内容会交给你选择的供应商处理。

| 位置 | 用途 |
| --- | --- |
| `~/.agmux/` | SQLite 数据库、设置、受管 Skill、日志和备份 |
| `~/.codex/` | Codex 配置、模型目录、认证文件和 MCP 设置 |
| `~/.claude/settings.json` | Claude Code 用户级设置、供应商和模型映射 |
| `~/.claude.json` | Claude Code 用户级 MCP 配置 |
| `Claude/` 和 `Claude-3p/` | Claude Desktop 的推理模式和第三方配置，位于系统应用数据目录 |

在 **设置 → 数据管理** 中创建、导出或恢复数据库备份，也可以设置自动备份和保留数量。迁移旧版本数据时，先从旧版导出，再在新版恢复。

**恢复前先导出当前数据库。** 恢复会覆盖现有供应商数据，也可能改写 Claude Code 的当前设置，以及 Codex 和 Claude Code 的 MCP 配置。数据库备份不能代替客户端目录的完整备份。请勿公开数据库、备份、认证文件或包含密钥的截图。

## 常见问题

<details>
<summary>能获取模型列表，为什么发消息还是失败？</summary>

Claude Code 的连通测试会查询模型列表。即使能列出模型，也可能没有调用某个模型的权限。请核对 API Key 和网关协议。Codex 使用 Responses API，Claude Code 使用 Anthropic 兼容的 Messages API。部分网关不提供模型列表，可以手动填写模型 ID。

</details>

<details>
<summary>多个供应商同时连接失败，先检查哪里？</summary>

打开 **设置 → 常规 → 网络**，检查自动检测到的代理或自定义地址。已选代理不可用时，Agmux 不会自动改走直连。应用自身的代理设置和客户端配置分开管理。需要排查日志时，从 **设置 → 关于** 打开日志目录。

</details>

<details>
<summary>只想保留托盘切换和本地网关，可以关掉主窗口吗？</summary>

可以。从托盘菜单启用 **轻量模式**，Agmux 会释放主窗口并继续在后台运行。再次打开时会重建窗口。Claude Desktop 使用路由或聚合时，请保持 Agmux 进程运行。

</details>

## 本地开发

界面使用 React、TypeScript 和 Vite，桌面端使用 Tauri 2、Rust 和 SQLite。准备 Node.js 24（与 CI 一致）、[pnpm 11.9.0](package.json)、[Rust 工具链](rust-toolchain.toml) 和 [Tauri 平台依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` 在浏览器中使用模拟数据，适合调整界面。安装依赖时，项目会同步本地 Skill 指针和 Git、Codex、Claude Code 的 Hook。

> **桌面开发版会使用真实数据。** `pnpm dev:tauri` 与安装版共用 `~/.agmux/` 和客户端配置。请先备份，两版轮流运行。开发版执行数据库迁移后，旧版可能需要升级才能再次打开数据库。

| 命令 | 结果 |
| --- | --- |
| `pnpm check` | 类型检查、单元测试、样式与中英文文案检查、Rust 格式检查、Clippy 和测试 |
| `pnpm build` | 构建 Web 前端 |
| `pnpm tauri build` | 构建当前平台的安装包，默认输出到 `src-tauri/target/release/bundle/` |

从 [功能页面](src/features/) 进入，沿着 [前端 API](src/api/index.ts) → [Tauri 命令](src-tauri/src/commands.rs) → [Rust 服务](src-tauri/src/services/) 追踪一次操作。修改客户端配置同步逻辑时，先看 [同步模块](src-tauri/src/services/sync/)。

欢迎提交 [Issue](https://github.com/zeno528/Agmux/issues) 或 Pull Request。反馈问题时请附上系统、Agmux 版本、客户端和复现步骤，贴出日志前先移除敏感信息。

[MIT 许可证](LICENSE)
