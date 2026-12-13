# 2026-12-09 macOS 冷启动分段与首屏包构成（日志回溯 + 构建）

- 性质：对既有基线的二次提取加一次支撑层构建，**不是新一轮探针测量**。本轮未启动应用（本机安装版正在运行，single-instance 下再启动只会聚焦已有窗口），未跑 Criterion。
- 环境：Apple M6，macOS 27.2.1，Git `6f59fbd`（feat/clawd-motion，工作区干净；相对 12-07 基线的 `fe9b471` 共 26 个提交，Rust 侧只有 1 个文件 1 行差异），Node 26.14.0、pnpm 11.9.0、Vite 8.4.1、Rolldown 1.3.4。
- 数据来源：`~/.agmux/logs/agmux_2026-12-07_12-40-03.log` 里 2026-12-07 14:07:38 到 14:07:51 的 20 次启动（v0.41.4）。它们的 `window_shown` 与 `2026-12-07-macos.md` 列出的 20 个值逐一吻合，因此视为同一次探针会话。

## 冷启动分段（Rust 钟，n=20，中位）

| 里程碑 | 中位 | 与上一段之差 |
|---|---:|---:|
| `native_ready` | 186.5 ms | 186 ms |
| `setup_end` | 205.5 ms | 19 ms |
| `page_load_finished` | 306.5 ms | 101 ms |
| `state_ready` | 351.5 ms | 45 ms |
| `window_shown` | 527 ms | 176 ms，其中 151 ms 是固定兜底等待 |

- 出窗前等待：这 20 次全部走 `window_pre_show` 的 fallback 路径（`wait_ms` 150 到 152）。2026-12-07 至 12-09 另外 31 次 release 形态的自然启动（v0.41.4 到 0.41.9）里 29 次同样走兜底，其余 2 次是长会话里再次出窗，走了 rAF，只等 4 到 6 ms。
- 这 51 次（含探针 20 次）的中位：native 194、setup 213、文档加载 344、前端就绪 386、出窗 557 ms。

## 前端构建

- `pnpm build` @ `6f59fbd`：主 JS 1393.05 kB（gzip 427.12 kB），CSS 133.34 kB（gzip 24.16 kB）。12-07 基线是 1390.38 kB（gzip 425.53 kB），10-02 的 Windows 基线是 1269 kB。
- 懒加载分块：react-markdown 115.85 kB、web-mock 54.31 kB、Clawd 帧动画 4 到 10 kB 四个、appUpdate 1.87 kB。
- 用 rolldown 的 `codeSplitting.groups` 临时按 npm 包拆分统计（只量体积，产物已删）：CodeMirror 一家 430 kB（gzip 142 kB，占主包 31%），其余首屏三方库 411 kB，应用入口块 547 kB（未再细分）。按包强制分组会让依赖归属与真实构建略有出入，三部分合计 1388 kB，对得上主包。

## 可比性

- 分段数字来自 12-07 的同一次探针会话，是 `2026-12-07-macos.md` 的展开，不构成新一轮对照，也不能与 Windows 基线比较。
- 包体绑定当前 HEAD。

## 尚未覆盖

首屏列表可读、页面切换、等待类操作（连续缺失）、macOS 托盘恢复、安装包体积、Criterion 当前值（最近一次是 2026-10-02）。
