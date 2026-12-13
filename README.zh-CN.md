<p align="center">
  <img src="src-tauri/icons/icon.svg" width="80" alt="Agmux" />
</p>

<h1 align="center">Agmux</h1>

<p align="center">
  <strong>面向 Codex、Claude Code 和 Claude Desktop 的本地配置管理工具</strong><br />
  集中管理 Codex 的多个 ChatGPT 账号，查看剩余额度与重置时间。通过简洁的卡片界面，为各客户端独立切换模型供应商。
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

## 核心功能

- **ChatGPT 多账号管理**　为不同的 Codex 配置绑定独立账号，按剩余额度和重置时间选择账号。
- **卡片式配置**　在同一视图中查看当前供应商、模型和用量，直接调整 Codex 推理强度。常用配置可从 macOS 菜单栏或 Windows 系统托盘切换。
- **会话级切换**　为单个 Claude Code 终端指定供应商，保留其他终端的配置。
- **多供应商接入**　通过本地网关，在 Claude Desktop 的同一模型列表中使用多家供应商的模型（Beta）。

## 快速开始

### 安装

从 [GitHub Releases](https://github.com/zeno528/Agmux/releases/latest) 的 **Assets** 中下载对应安装包。下表列出文件名后缀。

| 平台 | 安装包 | 安装方式 |
| --- | --- | --- |
| macOS · Apple 芯片 | `macOS-arm64.dmg` | 将 Agmux 拖入「应用程序」 |
| macOS · Intel | `macOS-x64.dmg` | 将 Agmux 拖入「应用程序」 |
| Windows · x64 | `Windows-setup.exe` | 运行安装程序。批量部署可选 `Windows.msi` |

`.sig`、`.app.tar.gz` 和 `latest.json` 供自动更新使用。若系统无法验证开发者，请核对下载来源和文件名。

安装后，在 **设置 → 应用 → 客户端** 查看客户端状态、管理 Codex 和 Claude Code CLI，或调整侧边栏入口。Claude Desktop 需单独安装。

### 创建并应用配置

每张卡片保存一组供应商配置。以 Codex 为例，配置可以关联 ChatGPT 账号，也可以使用第三方 API Key。

1. **保留现有配置。** 如果 Codex 已配置完成，在空列表中选择 **从当前配置新建**，将现有设置保存为卡片。
2. **添加供应商。** 使用 ChatGPT 时，先在 **账号** 中通过浏览器登录，再到 **Codex → 添加供应商 → ChatGPT** 绑定账号。使用第三方服务时，选择供应商预设并填写 API Key 和模型。自建网关可选 **自定义**，填写兼容的接口地址和模型 ID。
3. **验证并启用。** 在新卡片上选择 **… → 测试连通**，确认结果后点击 **使用**。若未在 **设置 → 应用** 开启自动重启，请手动重启 Codex，再发送一条消息验证模型调用。
4. **切换配置。** 在目标卡片上点击 **使用**，或从菜单栏、系统托盘选择配置。切换 Codex 配置不会更改 Claude Code 或 Claude Desktop 的供应商。

> **配置生效范围**　新建或编辑未启用的卡片不会切换供应商。保存当前启用的 Codex 或 Claude Code 卡片时，Agmux 可能直接更新客户端配置文件。测试新参数前，建议先复制卡片。

## 客户端配置

Codex 和 Claude Code 提供 DeepSeek、MiniMax、智谱 GLM、OpenRouter、Kimi、通义千问等预设。可用套餐和接口因客户端而异。

### Codex

多账号管理仅适用于 **ChatGPT 账号**。在 **账号** 中查看各账号的剩余额度和重置时间，在配置卡片上选择模型及推理强度。第三方供应商支持用量查询时，卡片也会显示余额或用量。

配置编辑器提供认证方式、模型目录和 `config.toml` 的详细设置。

### Claude Code

Claude Code 支持分别为主会话、Opus、Sonnet、Haiku 和子代理指定模型。

- **单次会话**　点击未启用卡片上的终端图标，选择项目目录。Agmux 通过 `claude --settings` 启动新会话，其他终端继续使用原配置。macOS 支持「终端」和 Ghostty。
- **共享状态**　会话之间仍共享 Claude Code 的登录状态、历史和信任记录。
- **恢复官方登录**　在 Claude Code 中执行 `/login`，再在 Agmux 中选择 **Claude Account**。若请求仍发往第三方接口，请检查 Shell 环境变量和项目设置中的地址及凭据。

### Claude Desktop（Beta）

Claude Desktop 使用独立配置，不读取 Claude Code 的 `settings.json`。添加供应商后，根据模型来源和路由需求选择接入模式。

| 模式 | 请求如何发送 | 需要保持 Agmux 运行 |
| --- | --- | --- |
| 直连 | Claude Desktop 直接请求一家兼容的供应商 | 否 |
| 路由 | 本地网关把桌面端的模型角色映射到一家供应商的实际模型 ID | 是 |
| 聚合 | 本地网关把多家供应商的模型放进同一个列表，按所选模型转发请求 | 是 |

聚合模式下，选择成员和默认供应商后点击 **应用聚合**。默认供应商决定模型角色映射。若界面显示「有更改未应用」，请重新应用配置。

**切换后需完全退出并重新打开 Claude Desktop。** 在路由和聚合模式下，**运行状态** 会显示网关状态及每次请求实际使用的供应商和模型。选择 **运行状态 → 切回官方推理** 并重启客户端即可恢复官方服务，已保存的卡片会保留。

## MCP、插件与 Skill

工具配置按客户端管理，切换模型供应商时无需重新安装。

<p align="center">
  <a href="docs/screenshots/plugins-zh.jpg"><img src="docs/screenshots/plugins-zh.jpg" width="49%" align="top" alt="插件列表和市场管理" /></a>
  <a href="docs/screenshots/skill-zh.jpg"><img src="docs/screenshots/skill-zh.jpg" width="49%" align="top" alt="本地 Skill 列表和各客户端的启用开关" /></a>
</p>

| 模块 | 管理能力 | 操作范围 |
| --- | --- | --- |
| MCP | 配置本地 STDIO 和远程 HTTP 服务，测试连接、查看工具并比较配置差异 | **更新** 将客户端文件中的修改保存至 Agmux。**撤销** 将数据库中的版本写回客户端 |
| 插件 | 浏览市场，搜索、安装和升级 Codex 与 Claude Code 插件 | Claude Code 支持用户、项目和本地范围。部分 Codex 连接器需在桌面端单独授权 |
| Skill | 从本机导入，预览 `SKILL.md`，比较同名版本 | 可分别为 Codex 和 Claude Code 启用。**删除** 会移除 Agmux 和两个客户端中的受管副本 |

## 本地数据与备份

Agmux 在本机保存配置和账号数据。连通测试、额度查询、模型列表获取和更新检查会访问相应服务。使用第三方模型时，请求内容由所选供应商处理。

| 位置 | 用途 |
| --- | --- |
| `~/.agmux/` | SQLite 数据库、设置、受管 Skill、日志和备份 |
| `~/.codex/` | Codex 配置、模型目录、认证文件和 MCP 设置 |
| `~/.claude/settings.json` | Claude Code 用户级设置、供应商和模型映射 |
| `~/.claude.json` | Claude Code 用户级 MCP 配置 |
| `Claude/` 和 `Claude-3p/` | Claude Desktop 的推理模式和第三方配置，位于系统应用数据目录 |

在 **设置 → 数据管理** 中创建、导出或恢复数据库备份，并设置自动备份周期和保留数量。跨版本迁移时，先从旧版导出，再在新版恢复。

> **恢复会覆盖现有供应商数据**，还可能改写 Claude Code 当前设置及 Codex、Claude Code 的 MCP 配置。恢复前请导出当前数据库，并单独备份客户端目录。请勿公开数据库、备份、认证文件或含密钥的截图。

## 运行与故障排查

### 后台运行

在托盘菜单中启用 **轻量模式** 后，Agmux 会释放主窗口，保留托盘切换和本地网关。再次打开时会重建窗口。Claude Desktop 使用路由或聚合模式时，Agmux 进程需持续运行。

### 模型调用失败

Claude Code 的连通测试查询模型列表。获取列表成功并不代表 API Key 具有目标模型的调用权限。请核对模型 ID、密钥权限和网关协议。Codex 使用 Responses API，Claude Code 使用兼容 Anthropic 的 Messages API。网关未提供模型列表时，可手动填写模型 ID。

### 多个供应商同时连接失败

在 **设置 → 常规 → 网络** 检查自动检测到的代理或自定义地址。Agmux 的代理与客户端代理分别配置。所选代理不可用时，Agmux 不会自动回退到直连。可从 **设置 → 关于** 打开日志目录。

## 开发与贡献

前端采用 React、TypeScript 和 Vite，桌面端采用 Tauri 2、Rust 和 SQLite。开发环境需要 Node.js 24、[pnpm 11.9.0](package.json)、[项目指定的 Rust 工具链](rust-toolchain.toml) 和 [Tauri 平台依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
pnpm install --frozen-lockfile
pnpm dev
```

安装依赖时会同步本地 Skill 指针和 Git、Codex、Claude Code 的 Hook。`pnpm dev` 使用模拟数据启动 Web 预览。

> **桌面开发版使用真实数据。** `pnpm dev:tauri` 与安装版共用 `~/.agmux/` 和客户端配置。请先备份，并避免同时运行两个版本。开发版执行数据库迁移后，旧版可能需要升级才能打开数据库。

| 命令 | 结果 |
| --- | --- |
| `pnpm check` | 类型检查、单元测试、样式与中英文文案检查、Rust 格式检查、Clippy 和测试 |
| `pnpm build` | 构建 Web 前端 |
| `pnpm tauri build` | 构建当前平台的安装包，默认输出到 `src-tauri/target/release/bundle/` |

代码入口依次为 [功能页面](src/features/)、[前端 API](src/api/index.ts)、[Tauri 命令](src-tauri/src/commands.rs) 和 [Rust 服务](src-tauri/src/services/)。客户端配置同步由 [同步模块](src-tauri/src/services/sync/) 统一调度。

欢迎提交 [Issue](https://github.com/zeno528/Agmux/issues) 或 Pull Request。问题报告请注明操作系统、Agmux 版本、相关客户端及复现步骤，并移除日志中的凭据和个人信息。

[MIT 许可证](LICENSE)
