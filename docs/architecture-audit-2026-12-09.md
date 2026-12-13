# 全项目架构审计（2026-12-09）

分支 `feat/clawd-motion` @ `6f59fbd`（v0.41.9 加两个 Clawd 动画提交），工作区干净。本轮只审计与测量，没有改业务代码。测量记录见 [macOS 冷启动分段与首屏包](../.codex/skills/performance-baseline/reports/baselines/2026-12-09-macos-segmentation.md)。

## 结论

1. **性能**。macOS 冷启动中位 527 ms（n=20）。分段后，最大的一块可优化项是出窗前固定 151 ms 的兜底等待，占 29%，比全部前端计算（101 + 45 ms）加起来还大。不碰它，包体和 Rust 热路径的可压缩空间合计不到 80 ms；碰它，现实上限约 370 到 400 ms（降 25% 到 30%）。100 倍不存在：Windows 上 native 段一项就占 65%。
2. **精简**。没有成块的死代码，也没有可删的依赖。逐行核对后可收敛的样板与同构骨架约 1,900 行（Rust 约 1,150，前端约 750），占非测试代码（约 6.5 万行）的 2.9%；128 个纯转发命令改宏可再省约 500 行。「删一半且不破坏功能」不成立：每个目录对应一个功能面，两端实现的文本重合度只有 15% 到 42%，能共用的早已抽走。
3. **测试**。前端 features 的 358 个测试块里 123 块（34%）读源码字符串做断言，外壳的 `appShellLayout.test.ts` 34 个用例全部如此，其中 10 个只断言 style.css 的声明值，与项目自己「单测不锁定颜色、尺寸、类名拼接、CSS 格式或 JSX 原文」的规则相冲。这是历史上多数修复落在界面上的结构性应对，也是任何骨架收敛的前置障碍。纯逻辑部分有 30 多个现成的性质测试候选（§4.3），手写生成器即可，不需要新依赖。
4. **不变量**。7 条核心不变量里 3 条有类型化或失败路径测试支撑，2 条只靠评审。另核对出涉及用户数据的四处缺口（§5 末五行里的前四行），我读过原文的三条是：恢复备份漏掉 Claude Desktop，Skill 副本覆盖与删除没有归属校验，`codex_update_profile` 写 live 不持锁也不回滚。建议排在所有优化之前。

## 1. 范围与方法

- 读了什么：7 份性能基线、启动路径（`lib.rs`、`main_window.rs`、`AppShell.tsx`）、本机启动日志 6 个文件 89 个会话、生产构建产物、697 个提交里 193 个信息带修复字样的提交。
- 代码审计分 5 片，由只读子代理逐文件读并给出行号。数据层、客户端配置域、插件与 MCP 与命令层、前端 features、前端外壳五片全部返回。我对影响最大的十余条读了原文，标「已复核」；其余标「子代理核对」。
- 没做什么：没启动应用，没跑 cargo、vitest、Criterion，没做任何可视或交互测量。所有耗时来自日志与构建产物，不含交互延迟。

## 2. 性能

### 2.1 基线

| 项 | 值 | 来源 |
|---|---|---|
| macOS 冷启动（`window_shown`，Rust 钟） | 中位 527 ms，区间 505 到 551（n=20） | [12-07 基线](../.codex/skills/performance-baseline/reports/baselines/2026-12-07-macos.md)，HEAD `fe9b471`；当前 HEAD 比它多 26 个提交，Rust 侧只差 1 行 |
| macOS 空闲 600 s | RSS 244 MB 降到 109 MB，CPU 0.0% 到 0.3% | 同上 |
| Windows 冷启动 | 中位 534 ms；`native_ready` 347 ms，占 65% | [10-02 基线](../.codex/skills/performance-baseline/reports/baselines/2026-10-02-0226.md) |
| Windows 托盘恢复 | 中位 178 ms | 同上 |
| Rust 微基准 | `settings_read` 78 µs，`settings_write` 1.09 ms，`db_profiles_query_20` 24 µs | 同上；10-02 之后未再跑 |
| 前端构建（本次实测） | 主 JS 1393.05 kB（gzip 427.12 kB），CSS 133.34 kB（gzip 24.16 kB） | `pnpm build` @ `6f59fbd` |

本轮没有重跑冷启动探针：本机安装版正在运行，single-instance 下再启动只会聚焦已有窗口，测不到冷启动。

### 2.2 macOS 冷启动分段

数据是 12-07 探针那 20 次启动在日志里留下的埋点，`window_shown` 与基线报告列出的 20 个值逐一吻合。

| 段 | 中位 | 占比 | 这一段在做什么 |
|---|---:|---:|---|
| 进程起点到 `native_ready` | 186.5 ms | 35% | dyld、开库与迁移检查、Tauri 插件初始化、WKWebView 创建 |
| 到 `setup_end` | 19 ms | 4% | 读设置、设代理、建托盘 |
| 到 `page_load_finished` | 101 ms | 19% | 文档加载，JS 与 CSS 解析执行 |
| 到 `state_ready` | 45 ms | 9% | `get_state` 往返加首屏渲染 |
| 到 `window_shown` | 176 ms | 33% | 其中 151 ms 是固定兜底等待，其余是 2 次 IPC 加 `show` |

兜底路径的触发情况：探针的 20 次全部走 fallback（`wait_ms` 150 到 152）。12-07 到 12-09 另外 31 次 release 形态的自然启动（v0.41.4 到 0.41.9）里 29 次同样走兜底，剩下 2 次是长会话里再次出窗，走了 rAF，只等 4 到 6 ms。Windows 上同一处等待走 rAF，成本 33 ms（10-02 基线）。

### 2.3 首屏包构成

生产构建里没有 CodeMirror 的独立分块，说明它随首屏加载。用 rolldown 的 `codeSplitting.groups` 临时按 npm 包拆一次（只量体积，产物已删）得到：

| 部分 | 体积 | gzip | 说明 |
|---|---:|---:|---|
| CodeMirror 一家 | 430 kB | 142 kB | 占主包 31%；`src/components/ConfigTextEditor.tsx:1-10` 静态引入，全仓只有 5 个编辑子页用它 |
| 其余首屏三方库 | 411 kB | 133 kB | react-dom 207、dnd-kit 59、i18next 44、radix 45、lucide 27、tauri-api 16 |
| 应用入口块 | 547 kB | 156 kB | 应用代码加少量残留依赖，未再细分 |
| 懒加载分块（不计入主包） | 200 kB | 57 kB | react-markdown 116、web-mock 54、Clawd 帧动画 28、appUpdate 2 |

### 2.4 机会，按实测大小排序

| # | 机会 | 证据 | 能拿到多少 | 前提与风险 |
|---|---|---|---|---|
| P1 | 出窗前的固定兜底等待 | `src/app/AppShell.tsx:288-323`；2.2 节的触发统计 | 上限 150 ms（28%） | 兜底是为了防白闪。macOS 上隐藏窗口里 rAF 为什么 150 ms 内不触发，没有定位。需要一次 DEV 实验量 rAF 实际触发时刻，再人工确认无白闪 |
| P2 | native 段里的同步开库 | `src-tauri/src/lib.rs:68-82`，发生在 Tauri builder 之前 | 未测，推测个位数到十几毫秒 | 先加一个开库完成的埋点，再决定要不要与 WebView 创建并行 |
| P3 | `get_state` 是同步命令 | `src-tauri/src/commands.rs:125-128`、`src-tauri/src/services/mod.rs:172-211`：读盘、查库、两次进程扫描都在主线程；`get_codex_status` 同样同步且每 3 秒轮询 | 冷启动里整段前端只有 45 ms，不是大头 | 风险在轮询和窗口激活时阻塞事件循环，未测。先量 `read_state` 各段耗时 |
| P4 | 窗口激活时的请求风暴 | `src/features/profiles/useProfileBalance.ts:102-110`；`src/features/mcp/McpView.tsx:446-461` 进页即并行探测全部已启用服务器，stdio 会拉起进程 | 影响交互延迟，未测 | 属于基线技能点名却连续缺失的「页面切换」与「等待类操作」，要先补测量 |
| P5 | CodeMirror 占首屏 JS 31% | 2.3 节 | 冷启动估算 20 到 30 ms，未测 | 与既有取舍冲突：`src/app/AppShell.test.ts:8-13` 明文禁止 `lazy(` 与 `Suspense`，理由是切页零延迟优先于包体。不建议动 |

## 3. 代码精简机会

### 3.1 Rust

| 项 | 位置 | 估计 | 状态 |
|---|---|---|---|
| 取锁样板 `lock().map_err(…操作锁已损坏)` 40 处、10 个文件，锁中毒有三种处理并存；备份删除与改名不取操作锁 | `src-tauri/src/services/settings.rs:101`、`services/storage.rs:40/56/96/212/277/287` 等 | 约 120 行 | 计数已复核 |
| 同形 SQL 手写：单列 UPDATE 加存在判定 9 处，`app_state` 单行写入 10 处两种写法，事务 begin 与 commit 12 处 | `src-tauri/src/database.rs:402-419`、`840-850`、`1381-1387` 等 | 100 到 150 行 | 子代理核对 |
| `restore_from_backup` 手写表与列探测 7 处，`accounts` 与 `profiles` 逐档手写复制，没用已有的 `copy_intersected_columns` | `src-tauri/src/database.rs:1545-1733` | 60 到 80 行 | 函数主干已复核 |
| 行映射按下标取值，与列序常量耦合；rusqlite 0.40 支持按列名取 | `src-tauri/src/database.rs:1851-1979` | 约 60 行 | 子代理核对 |
| 供应商元数据 7 个字段在两处手抄 | `src-tauri/src/services/mod.rs:228-232` 对 `services/codex_apply.rs:389-394` | 小 | 两处已复核 |
| 死列 `claude_terminal_dirs`（只剩迁移引用）、不可达分支、托盘映射闭包 3 连 | `src-tauri/src/database.rs:156-157`、`services/sync/mod.rs:565-572`、`services/mod.rs:127/142/157` | 约 50 行 | 死列已复核 |
| 同一规则两处手写：MCP 名称规则、托管名守卫、受信根、事件留痕 | `src-tauri/src/services/mcp.rs:660-681` 对 `services/claude.rs:792-809` 等 | 约 60 行 | 子代理核对 |
| 两个命令参数 DTO 纯字段搬运；`default_false` 等价于 `#[serde(default)]` | `src-tauri/src/commands.rs:288-321`、`410-441` | 59 行 | 子代理核对 |
| 128 个纯转发命令，函数体合计 197 行，签名与文档约 1,000 行 | `src-tauri/src/commands.rs` | 改宏可省约 500 行 | 机械统计；会降低可读性，列为可选 |
| 两端 CLI 外壳 4 对同骨架：检查更新、状态、入口、主体 | `src-tauri/src/services/codex_cli.rs:345-473` 对 `services/claude_cli.rs:204-357` | 净减约 90 行 | 子代理逐行核对 |
| Codex 与 Claude Desktop 的重启阶梯同骨架：锁、harvest、取 pid、关停、拉起 | `src-tauri/src/services/settings.rs:97-196` 对 `services/claude_desktop.rs:1667-1771` | 净减约 75 行 | 子代理逐行核对 |
| 三类收尾样板：harvest 前奏 11 处、读文件三分法 9 处、auth 解析链 12 处 | `src-tauri/src/services/codex_profiles.rs:87-93`、`services/claude.rs:495-502`、`services/codex_accounts.rs:68-69` 等 | 约 150 行收成 30 行 | 子代理逐行核对 |
| `CodexOAuthManager` 里的同构 DTO、无人 clone 的 `Arc`、重复的日志去重 | `src-tauri/src/auth/codex_oauth.rs:183-237`、`260-271` | 净减约 80 行 | 子代理逐行核对 |
| 可直删的逐行重复：余额查询两份逐字相同、`read_json_object` 两份、目录文件写入三份、AuthSource 标签五份、内置供应商表两个固定字段各重复 17 次 | `src-tauri/src/services/connections.rs:1973-2013`、`services/claude.rs:494-509`、`src-tauri/src/codex_builtin.rs:65-247` 等 | 净减约 150 行 | 子代理逐行核对 |
| macOS 与 Windows 两套逻辑的同构：PowerShell 路径 3 份、`CREATE_NO_WINDOW` 5 份、路径归一化 3 份且方向相反、登录 shell 白名单 2 份 | `src-tauri/src/services/cli.rs:475-476`、`services/claude_terminal.rs:56`、`services/shell_env.rs:12-24` 等 | 净减约 80 行 | 子代理逐行核对；Windows 分支未运行 |
| HTTP 状态码塞进错误串再按前缀解析回来 | `src-tauri/src/services/claude.rs:1538-1596`、`src-tauri/src/commands.rs:877-882` | 约 15 行，需要一个带状态码的错误类型 | 子代理逐行核对 |

两端插件与 MCP 的实现不是复制粘贴：成对函数的行级重合只占较短侧的 15% 到 42%，差异是本质的（Codex 走 app-server JSON-RPC 加 TOML，Claude 走 `claude plugin --json` 加三个 scope）。继续合并收益小，不建议立项。三端 profile 的读 live、应用、同步也是各三份，文件集、合并规则与判定逻辑各不相同，可合并的只有守卫骨架。

### 3.2 前端

路径相对 `src/features/`。

| 项 | 位置 | 估计 | 状态 |
|---|---|---|---|
| 三端 profile 编辑页同一副骨架：测试连接 6 份，余额开关 JSX 逐字相同 3 份，图标与身份区各 3 份 | `codex/CodexProfileEdit.tsx`（746 行）、`claude/ClaudeProfileEdit.tsx`（623 行）、`claudeDesktop/ClaudeDesktopProfileEdit.tsx` | 重复约 200 行，可收约 120 行 | 子代理逐行核对 |
| `codex/profileEditText.ts`（TOML 行级）与 `claude/profileEnvText.ts`（JSON）是同一类逻辑的两份骨架：全文与表单双向绑定、脏比较、格式化 | `codex/profileEditText.ts:64/123/193`、`claude/profileEnvText.ts:135/303/332/381` | 约 120 行，占两文件的 16% | 子代理逐行核对 |
| 「缓存直出、loaded、refresh」样板 8 份，`popEpoch` 重置 7 份 | `claude/ClaudeProfilesView.tsx:120-146`、`plugins/CodexPluginsView.tsx:57-76`、`skills/SkillsView.tsx:32-61` 等 | 约 100 行 | 子代理逐行核对 |
| 三个列表页的处理函数各写一遍：删除确认、复制、排序持久化、打开编辑 | `codex/CodexProfilesView.tsx:62-159`、`claude/ClaudeProfilesView.tsx:154-275`、`claudeDesktop/ClaudeDesktopProfilesView.tsx:159-323` | 约 90 行 | 子代理逐行核对 |
| 两端插件视图同骨架 | `plugins/CodexPluginsView.tsx`（501 行）、`plugins/ClaudePluginsView.tsx`（307 行） | 约 70 行 JSX | 子代理逐行核对 |
| `McpView.tsx` 678 行装了 4 个单元，两端差异是 9 处字符串三元 | `mcp/McpView.tsx:370-609` | 换适配表可收约 30 行 | 子代理逐行核对 |
| 纯删项：`hideModel` 分支生产不可达、未传入的插槽、单调用点包装、单调用方 prop | `src/features/profiles/ProfileCard.tsx:22-72` 等 | 约 20 行 | `hideModel` 已复核 |
| `managementDataCache.ts` 的 `maxAgeMs` 只被赋 `Infinity`，过期分支永不成立；另有 36 个三行包装导出；一个文件装了缓存、CLI 更新调度、MCP 角标四种职责 | `src/app/managementDataCache.ts:170-184`、`317-453`、`455-666` | 死参数约 15 行，包装约 137 行 | 子代理核对 |
| `useAppState` 里 6 个同构 updater：读 ref、判空、拼对象、双写 | `src/app/appShellHooks.ts:59-115` | 约 45 行并成一个 patch | 子代理逐行核对 |
| 弹窗关闭按钮两份、两套 tab 指示线（一套 JS 量测、一套 CSS 变量）、菜单 hook 三件套在 7 个文件里成套重复接线 | `src/components/AppModal.tsx:28-30` 对 `AppDialog.tsx:37-39`、`AppTabBar.tsx:11-15` 对 `AppSegmentedControl.tsx:16` | 约 20 行 | 子代理抽样核对 |

### 3.3 依赖

- 前端没有装了没用的依赖。@dnd-kit 只服务拖拽排序，@radix-ui 只用了 dialog 与 toast，react-markdown 已懒加载，lucide 摇树后 27 kB。两套语言的文案都静态进主包（`src/i18n/index.ts:4-21`），这是为了首绘前同步切换语言的有意取舍。
- Rust 没有可删的依赖：`toml_edit` 承担全部保装饰的 TOML 修改；`taplo` 只有 2 处调用（多错误诊断与格式化，`toml_edit` 只给首个错误，替代不了）；`semver`、`url`、`base64`、`getrandom` 都已在依赖树里。能动的小项三条：tokio 的 `io-util` feature 全 crate 零使用；futures-util 只有 1 处调用；`sha2` 用 0.11 而依赖树里其他包用 0.10，对齐后可少编一份。`chrono` 只有 3 处调用，换成已在树里的 `time` 是否可行没有核对。（均为子代理核对）
- `style.css` 3958 行里没有成块的死规则：等距抽样 64 个类，确证无引用的是 0 个；顶层同名重复的选择器只有 3 处。与 Tailwind 的边界由 `scripts/check-style-leaks.mjs` 强制（子代理核对）。

### 3.4 架构复杂度里值得记的两点

- Rust 与 TypeScript 的类型是手工镜像：`models.rs` 34 个 struct 里有 27 个在 `types.ts` 有同名类型，字段逐一相同，唯一差异是 TS 的 `ClaudeProfileDetail` 多一个 `sort_order`（`src/types.ts:504`），只有 web mock 会产出它。对齐靠约定与 `tsc`，唯一的跨语言断言只查命令名（`src/api/index.test.ts:12`）。命令注册表本身是干净的：154 个注册命令前端全部有调用，150 个有 web-mock 分支，缺的 4 个是授权命令，走默认拒绝。字段级有两处不一致：`ClaudeProfileDetail.sort_order` 只有 mock 产出；`ProfileBalanceInfo` 的四个用量字段 Rust 侧可省略，TS 却声明为必有（`src-tauri/src/models.rs:266-281` 对 `src/types.ts:162-172`，消费方用 `!= null` 判空，目前无害）。
- `web-mock.ts` 2028 行是手写的第二份后端行为，历史上有 23 个修复提交碰过它。它不进主包（独立分块 54 kB），所以不是性能问题，只是维护成本。内部构成：约 390 行固定数据，约 270 行用行级正则复刻 Rust 的配置规则，其余是一个 140 组分支的大 switch（46 组带状态写入）。已核实 5 处与 Rust 语义不同（例如上下文覆盖补丁，mock 会删任意表内的同名键，Rust 只删根表键），没有跨语言的差分测试，漂移不会被现有 27 个自测发现。只影响浏览器预览。

## 4. 历史 Bug 与测试

### 4.1 统计

697 个提交里有 193 个的信息带修复字样，其中 130 个是纯修复（不含 feat、refactor、文档）。

| 维度 | 数量 | 说明 |
|---|---:|---|
| 同一提交改了测试文件 | 55（42%） | 其余 75 个修复没有随附测试 |
| 动过 `.tsx` 或 `.css` | 77（59%） | 其中 28 个只动界面，7 个只动 CSS |
| 动过 `src-tauri/` | 57（44%） | 不带测试的 31 个里有一半是版本号、CI、发行脚本 |
| 修复最多的范围 | plugins 14，profiles 14，mcp 10，settings 9，style 7 | |

### 4.2 六类系统性问题

1. **界面与样式回归**。近六成修复落在界面上，项目的应对是把布局约束写成读源码字符串的守卫测试。features 的 358 个测试块里 123 块是源码断言，全仓 24 个测试文件共 59 处读 `.ts` 或 `.tsx` 源文件。它挡住了类名被改，但挡不住层叠与特异性的真实回归（`055de3e` 暗色胶囊被普通规则覆盖、`7a46c40` portal 菜单层级），并且让任何等价重构都会让测试变红。外壳的 `src/app/appShellLayout.test.ts` 更直接：34 个用例全部读源码，10 个只断言 style.css 的声明值，这与项目验证规则里「单测不锁定颜色、尺寸、类名拼接、CSS 格式或 JSX 原文」相冲。
2. **插件与 MCP 的缓存、刷新、失败降级**。24 个修复集中在同一类问题：失败后静默回退旧缓存（`dbfbc4b`）、升级与卸载后状态不同步（`70fe5ef`、`614afe0`）、全量重连与协议误判（`dd03478`）、缓存过期（`6a842eb`）。这套状态在前端分散成 8 份样板各写一遍，没有一个可以拿来做性质测试的状态机。
3. **图形界面启动时的环境**。10-23 到 10-26 三天连修三处（Ghostty 的 PATH、MCP 的认证环境变量、mcp_probe 的 PATH），之后已收敛到 `src-tauri/src/services/shell_env.rs`。全仓约 38 处进程派生（含测试代码）里只有 7 处走它（`mcp_probe` 6 处、`plugins/appserver` 1 处），其余各有自己的路径解析，是否完备未核。
4. **live 配置被外部并发修改**。7 个修复（原子化切换与回滚、运行中 Codex 刷新 auth.json、切换前固化快照）。这一类的应对最扎实：`SyncTrigger`、`ClientId` 把目标显式化，失败路径有测试。剩下的边界有两条：「合法但为空的 live 会覆盖快照」（子代理核对）；`codex_update_profile` 写 live 时不持操作锁、不走回滚，且先改库后改 live，live 写失败时两者分叉（`src-tauri/src/services/codex_profiles.rs:674-739`）。
5. **主窗口与更新的生命周期**。Dock 点击恢复、更新后重启窗口隐藏、禁止多开、StrictMode 下检查更新重入，共 8 个修复。`src-tauri/src/main_window.rs:21-84` 的 `Lifecycle` 已经是一个纯状态机，只有 3 个示例测试。
6. **等价判定与解析**。MCP 语义等价条目误报、SKILL.md 块标量解析、配置片段重复键，都是无 I/O 的纯函数，适合性质测试。

### 4.3 性质测试候选

仓库没有 proptest 或 fast-check。下面这些用手写生成器加固定种子就能做，不需要新依赖；如果愿意加 dev 依赖，Rust 用 proptest，TS 用 fast-check。

| 优先 | 对象 | 位置 | 输入与性质 |
|---|---|---|---|
| 1 | `Lifecycle` 状态机 | `src-tauri/src/main_window.rs:21-84` | 随机的 open、release、destroyed、ready 调用序列。性质：不在 Starting 或 Rebuilding 时 `finish_startup` 返回 None；ready 之前 destination 不丢；TrayOnly 只在 Destroying 之后出现 |
| 2 | 配置 patch 族 | `src/features/claude/profileEnvText.ts:135/303/332/381`、`src/features/codex/profileEditText.ts:123/193/252` | 任意 JSON 或类 TOML 文本加任意字符串值。性质：只改托管键，其余键深相等；幂等；无变化时返回原串；回读一致 |
| 3 | 回写与回滚 | `src-tauri/src/services/sync/mod.rs`、`services/codex_apply.rs`、`src-tauri/src/fsutil.rs` | 任意供应商集合与激活位，live 取不存在、目录、随机字节、截断文档。性质：非激活行字节不变；无激活时结局必为 `NoActiveProfile`；结局非 `Wrote` 时激活行不变；回滚后每个文件等于原值 |
| 4 | MCP 差异与动作 | `src/features/mcp/McpDiffPage.tsx:35`、`src/features/mcp/McpView.tsx:73` | 随机行数组。性质：same 加 del 等于库内行，same 加 add 等于 live 行；adopt 永不指向 live，revert 永不指向 mirror |
| 5 | 迁移 | `src-tauri/src/database.rs:72-208`，共 27 条 | k 取 0 到 27 加随机存量行。性质：迁移到 k 后能打开，旧列逐值保留 |
| 6 | 插件名与路径 | `src-tauri/src/services/plugins/catalog.rs:389-439` | 任意 Unicode 串。性质：接受时 `base.join(name)` 不越出 base。已知反例：前导短横线与空白被接受，Claude 侧校验却拒绝 |
| 7 | 网关响应观察器 | `src-tauri/src/services/claude_desktop_gateway.rs:371-448` | SSE 字节流加任意切块边界。性质：切块不变性；usage 取末值不累加；超限只置 overflow 且不泄漏内容 |
| 8 | Clawd 动画 | `src/features/claude/clawdMotion.ts:19/30` | 任意 elapsed、帧率、帧数。性质：循环时值域落在帧数之内；非循环时当且仅当播完返回 null |
| 9 | TOML 文档整理 | `src-tauri/src/codex/config.rs:594-651`、`536-587`、`510-512` | 随机表块顺序。性质：行的多重集不变；幂等；输出重新解析后必须等于输入。已知疑点：多行字符串里行首形似表头的行可能被搬动（推测） |
| 10 | 捕获与应用往返 | `src-tauri/src/codex/config.rs:157-234` | 随机合法 TOML 文档对。性质：应用后模型值等于源的捕获值，非模型键与装饰逐字节不变，幂等 |
| 11 | 版本校验 | `src-tauri/src/services/cli.rs:286-296` | 任意字符串。性质：接受则 semver 可解析。已知反例：`1.02.3` 被接受 |
| 12 | 终端脚本引号 | `src-tauri/src/services/claude_terminal.rs:124-126`、`432-434` | 含引号、美元符、反引号、换行的任意路径。性质：经 `/bin/sh` 还原原文。信任边界，优先 |
| 13 | 设置字节往返 | `src-tauri/src/services/claude.rs:1408-1461` 对 `232-251` | 随机 profile。性质：写出的字节读回后还原四个字段，两种 token 键不同时出现 |
| 14 | 预设表 | `src/presets.ts:523-576` | 任意预设表的子集与置换。性质：key 唯一、kind 唯一、保序；同一主条目各入口的端点并集等于它的连接列表；每个入口的端点非空 |
| 15 | 编辑器文本变更与 JSON 诊断 | `src/components/ConfigTextEditor.tsx:168-216` | 任意前后文本。性质：应用变更后等于目标文本，公共前后缀不可再延长；JSON 可解析则诊断为空，每条诊断的位置不越界 |

其余 20 余个候选（GitHub URL 解析、市场列表解析、探测结果归一、Skills 目录合并等）在各切片的纯函数表里，按同样方式补。

## 5. 核心不变量与约束方式

| 不变量 | 现在靠什么保证 | 缺口 |
|---|---|---|
| 编辑供应商只写库，应用才写 live | 调用点自律加测试（`src-tauri/src/services/tests.rs:1664`、`4308`） | 规则表述不完整：激活中的供应商改端点或密钥时会直写 live（`src-tauri/src/services/codex_profile_config.rs:73-97`，带备份与原子写）。这是有意的例外，应写进规则 |
| 外部配置只回写当前激活项 | 类型（`SyncTrigger`、`ClientId`）加运行时比较，失败路径有测试 | 无 |
| 损坏的 live 不覆盖最后有效快照 | 运行时错误分支加测试（`tests.rs:1740`、`481`） | 守卫只拦「读不了」与「解析失败」，合法但为空的 live 会照常覆盖（子代理核对） |
| 配置与数据库操作沿用备份、原子写、回滚、操作锁 | 共享 helper，只有一份实现 | 原子写不 fsync（`src-tauri/src/fsutil.rs:65-69`）；备份删除与改名不取锁；没有任何并发调用 apply 与 harvest 的测试 |
| 迁移只新增 | 27 条迁移加 `user_version`，高版本库拒绝打开 | 历史条目没有机器校验，只能靠每条 SQL 的哈希金标准 |
| 冷启动不新增同步 I/O | 评审加埋点 | 没有测试。74 个同步命令跑在主线程且不经 `spawn_blocking`，含写 live、导出库、起终端（`src-tauri/src/commands.rs:361-367`、`902-907`、`1168-1288`）；同文件已有 13 处改用 `spawn_blocking`，注释写明同步命令等锁会占死消息泵（`1254-1256`） |
| 日志不含凭证 | 约定 | 日志出口零验证，全仓没有日志捕获测试 |
| 按客户端隔离：启停与卸载只作用于所选客户端 | 运行时检查加测试（`tests.rs:3464`、`3543`、`3633`） | 无 |
| 恢复备份后数据一致 | 无 | `restore_from_backup` 不恢复 `claude_desktop_profiles`，`app_state` 只复制 5 列，漏了 `active_claude_desktop_profile_id` 与 `claude_desktop_routing`（`src-tauri/src/database.rs:1563-1570`、`1637-1648`）。恢复后 Desktop 供应商行保持现状，激活位与路由回落默认值。零测试 |
| Agmux 分发的 Skill 副本不伤用户文件 | 无 | 启用时先删目标再改名（`src-tauri/src/services/plugins/skills.rs:249`），停用与删除直接 `remove_dir_all`（`:451`、`:471-475`），不校验归属也不备份；「已启用」只凭目录是否存在推断（`:104-105`）。用户自己的同名 Skill 会被整目录删除 |
| 写 live 必须持操作锁并带回滚 | 约定：每个调用点手工加锁，漏加不报错 | `codex_update_profile` 漏加（`src-tauri/src/services/codex_profiles.rs:674-739`，命令层 `commands.rs:1031-1048` 同样无锁），而且先提交库再写 live。live 写入失败时库与 live 分叉，下一次回写可能把旧值写回库（推测）。现有测试只覆盖成功路径（`tests.rs:1664`） |
| 每次写 live 之前留备份 | 约定：`atomic_write` 不自带备份，调用点手工写 | Claude Desktop 的两个 config.json 与 `_meta.json` 只原子写不备份（`src-tauri/src/services/claude_desktop.rs:399-424`、`1138-1139`、`1164`，子代理核对） |
| Rust 与 TS 的类型镜像一致 | 约定加 `tsc` 在消费点报错；没有字段级比对，也没有代码生成 | 两处不一致（见 §3.4）。文案键的对齐反而有保障：`src/i18n/types.d.ts` 把 zh-CN 结构注册为类型，`locales.test.ts` 断言中英键集合相等 |

最后五行是本轮核对出的缺口，涉及用户数据的是前四行。前三行我读过原文，后两行是子代理核对。都是静态阅读结论，动手前需要先写失败测试复现。

## 6. 实施方案

按风险从低到高排。每一阶段单独提交；回写、恢复、迁移类改动跑完整 `./work/dev-env/run.sh check`，其余跑受影响测试、`typecheck` 与 `check:rust`。

| 阶段 | 内容 | 验收 | 风险 |
|---|---|---|---|
| 0 修缺口 | 恢复备份补上 `claude_desktop_profiles` 与两列；Skill 副本加归属守卫（标记文件或内容比对，需你定）；`codex_update_profile` 加操作锁、包进回滚并改成先写 live 后提交库 | 先有失败测试再转绿；恢复后各表行数、激活位、路由与备份一致；live 写失败时库不变 | 低到中。前两项改动集中；第三项动的是回写路径，要跑完整 `check` |
| 1 清障 | 直接删掉 `appShellLayout.test.ts` 里 10 个只断言 style.css 声明值的用例（与项目规则相冲）；把将要重构的模块对应的源码断言测试改写：时序约束改成行为测试，布局约束保留少量关键守卫并改成 DOM 结构断言，文案改成 i18n 键测试 | 被改写的测试在等价重构下保持绿色，在真实回归下变红 | 低到中。只动测试 |
| 2 补测试 | 4.3 节的 1 到 5 项；网关 `proxy` 的 5 个错误分支与请求头剔除表补断言 | 每项至少一条能在当前代码上失败的用例，或明确记录「未发现反例」 | 低 |
| 3 收敛样板 | Rust：取锁 guard、SQL 模板、恢复的手写复制、行映射按列名、死列与不可达分支。前端：纯删项、缓存与 popEpoch 样板抽 hook、三端列表页处理函数、`McpView` 适配表。每批一个小改动 | 净删除行数；受影响测试全绿；`git diff --check` 通过 | 中。逐批做，任何一批异常就停 |
| 4 性能实验 | DEV 里量隐藏窗口的 rAF 实际触发时刻与首帧时刻；`read_state` 各段加计时；补「首屏列表可读」「页面切换」「等待类操作」三项测量；探测加并发闸与去重 | 拿到数字后再定兜底策略与哪些命令转 async；优化前后用同一探针各 20 轮对照 | 中。需要你参与可视确认，且不能在安装版运行时做 |
| 5 可选 | 128 个转发命令改宏；Rust 到 TS 的类型生成；插件目录两套数据源合并 | 各自单独评估 | 需要新增依赖或大幅改签名，先征求意见 |

不建议做的：合并两端插件与 MCP 实现（文本重合只有 15% 到 42%，差异是本质的）；为了包体拆掉 CodeMirror 的静态引入（与既定的切页零延迟取舍冲突，冷启动收益估算只有 20 到 30 ms）；为了「删一半」砍功能。

## 7. 未覆盖与风险

- 五片审计都以读代码为主：各片都没有读全部测试体，`services/sync/`、`database.rs` 的事务边界、`Feedback.tsx` 等外壳文件只有局部覆盖。web-mock 每条命令固定延时 120 ms，它的 27 个自测不用假定时器，可能拖慢单测（推测，未计时）。
- 所有耗时里只有启动分段和包体是实测的。主线程同步命令、激活时的请求风暴、Skill 扫描的耗时都是结构判断。
- Windows 分支在 Mac 上无法验证，Mac 的结论也不代表 Windows CI。
- 标「子代理核对」的条目我没有逐条复读原文；动手前建议再核一次行号。
- 疑似界面缺陷 3 条（下拉菜单里按 Enter 可能触发保存、claude-account 档的卡片测试连接必落警告、终端已打开后记录目录失败仍报错）只核对了代码路径，没有复现。

## 8. 处理进度（2026-12-09 深夜）

本节记录 §6 方案的执行情况，前面的内容保持审计当时的原样。

- **阶段 0 已完成**，四处缺口都是先写失败测试再修：恢复备份补上 `claude_desktop_profiles` 与 `app_state` 的两列（`src-tauri/src/database.rs`）；Skill 分发副本与仓库正本不一致时先留存再覆盖或移除（`src-tauri/src/services/plugins/skills.rs`）；`codex_update_profile` 加操作锁并改成先写 live 后提交库（`src-tauri/src/services/codex_profiles.rs`）；`merge_deployment_mode` 覆盖前留备份（`src-tauri/src/services/claude_desktop.rs`）。
- **阶段 2 已完成**，未加依赖。Rust 3 条：`main_window.rs` 的状态机随机序列、`fsutil.rs` 的回滚穷举、`database.rs` 的逐版迁移。前端 5 个文件 13 条（`*.property.test.ts`）。查出 1 个缺陷与 1 条不成立的性质，均未修：`patchModelValue` 在没有顶层 `model_provider`、只有表内有该键时，会把 model 行插进那张表（`src/features/codex/profileEditText.ts:273`）；同值重写不会返回原串，会改写目标行并丢掉行尾注释。
- **阶段 3 已做的批次**（净减行数是实做结果）：41 处取锁样板收敛为 `AppContext::operation_guard()`，净减 118 行；`database.rs` 的同形 SQL 与存在性探测，净减 51 行；`services/` 的重启阶梯、harvest 前奏、网关锁、OAuth 管理器与逐行重复，净减 124 行；前端纯删除项（恒为 true 的 `hideModel`、未传入的插槽、单调用点包装），净减 38 行。合计约 330 行。
- **审计估计需要更正**：§3 估的约 1,900 行偏高。Rust 两批实做下来，估 700 行只净减 175 行。原因有三：rustfmt 规定实参总宽超过 60 列就竖排，抽出的辅助函数在每个调用点仍占 6 到 7 行；不少「重复」的错误文案或返回类型并不相同，无法等价合并；整段参数化的脚手架行数与被删行数相当。按同样的折损，前端骨架合并（§3 估约 700 行）预计只能净减两三百行。
- **未做**：阶段 1（`appShellLayout.test.ts` 里 9 个只断言 style.css 声明值的用例保留未删，它们各对应一次真实的视觉修复，且不阻碍后续重构；其余测试转换未开始）；阶段 3 的前端骨架合并（三端编辑页与列表页、两份文本模块、缓存样板、`McpView` 适配表）；`codex/config.rs` 与 `codex_builtin.rs` 里的两处重复；阶段 4 与 5。另有 2 处网关锁的错误文案与其余 4 处不同，统一需要改文案，未动。macOS 上启动 Claude Desktop 失败的报错由「无法启动 Codex」改成了「无法启动 Claude Desktop」，这是有意的一处文案修正。
- **收尾清理与补测（12-10 凌晨）**：删掉 `managementDataCache.ts` 里永远不触发的过期参数与信封（落盘改为裸数组，旧的信封数据按无效缓存丢弃重拉）、只由 web mock 产出的 `sort_order` 字段、tokio 未使用的 `io-util` feature；`sha2` 对齐到依赖树里的 0.10.9，`Cargo.lock` 少 55 行；网关锁 6 处报错文案统一；`ProfileBalanceInfo` 的四个用量字段改为可选。新增 `src/types.mirror.test.ts`（28 对同名类型的字段与可选性对齐）和 `src/api/config-patch-cases.json` 加两侧测试（web-mock 三个 TOML 补丁函数与 Rust 必须共同满足的事实，19 条；实测出的差异记在 `knownDivergences`）。对齐测试的豁免清单里有 7 个字段方向相反：Rust 恒序列化，TS 声明成可选，无运行时风险，未收紧。`sync/mod.rs` 那个按推导不可达的分支保留，它是 `Result` 的错误处理，删它等于改同步契约的写法。用户确认不再加客户端，前端骨架合并不做。
- **验证**：完整 `./work/dev-env/run.sh check` 通过，Rust 493 条、前端单测 727 条；`git diff --check` 干净。未提交。
