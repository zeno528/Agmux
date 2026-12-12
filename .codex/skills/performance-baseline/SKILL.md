---
name: performance-baseline
description: 用户要求测量或比较 Agmux 的启动、托盘恢复、内存、CPU、安装体积、Rust Criterion 或前端构建性能，或要求保存性能基线时使用。普通优化、代码审查和打包不自动触发。
---

# Agmux 性能基线

用本 Skill 做可重复的测量与对比；不在此过程中修改业务代码。

## 先确定可比的指标

按用户指定的场景和平台选择测量项。完整基线逐项说明实测值或无法覆盖的原因；单项任务只测相关指标。函数耗时和包体能解释局部变化，不能单独证明用户体验改善。

以下自动化状态针对 Windows 的 `scripts/perf-probe.ps1`。macOS 的替代观测见下文。

| # | 维度 | 用户场景 | 终点定义 | 采集方式 | 状态 |
|---|---|---|---|---|---|
| 1 | **冷启动** | 双击图标从零打开 | 主窗口可见且进程可响应 | `scripts/perf-probe.ps1` | 自动 |
| 2 | **托盘恢复** | 关掉窗口后再点图标 | 主窗口重新可见 | 同上 | 自动 |
| 3 | **安装体积** | 下载、占盘 | 安装目录 / 安装包 MB | 同上 | 自动 |
| 4 | **常驻资源** | 托盘挂机数小时~数日 | 私有内存与句柄是否单调增长；空闲 CPU 占用 | 同上（`-SoakSeconds`） | 自动 |
| 5 | **首屏内容就绪** | 窗口出现后多久能看到供应商列表 | 列表可读（非骨架屏） | **需埋点或 WebView2 自动化** | 缺 |
| 6 | **页面切换** | 点侧边栏 5 个入口 | 目标视图可交互 | 同上 | 缺 |
| 7 | **等待类操作** | 应用配置 / 测试连通 / 获取模型 / 市场加载 | spinner 消失 | 同上 | 缺 |

## 环境与产物

- 记录 HEAD、工作区差异、平台、架构、工具链、构建来源及测量终点。已有单实例会使启动变成聚焦，不能自行结束用户实例。桌面操作、真实数据和构建按项目授权执行。无法隔离时明确限制，不拿 mock 或 DEV 冒充 Release。
- 原生数据仅取已嵌入前端资源的 Tauri Release 产物。检查 `assets/index-<hash>.js|css` 及产物时间。仅凭目录名或 Cargo release 编译不够。
- 如需共享 target 的 Criterion 与原生构建，先用 `cargo bench --bench config_bench --manifest-path src-tauri/Cargo.toml -- --save-baseline <唯一标签>`，再按授权执行 `pnpm tauri build --no-bundle`。反过来可能替换被测二进制。只测前端构建时用 `pnpm build`。当前 Mac 按根规则使用项目启动器和 Rust 环境。

## 平台测量

**Windows**。运行前提醒用户测量期间不要启动 Agmux。探针会强制结束同路径进程，只对可安全终止且已隔离的测试实例运行。默认完整基线命令如下，冷启动至少 20 轮，单测启动无需挂机。

```powershell
pwsh -File scripts/perf-probe.ps1 -Exe "<测试目录>\agmux.exe" -Runs 20 -SoakSeconds 600
```

**macOS**。使用已授权的 Release 产物，参照 [既有采样](reports/baselines/2026-12-07-macos.md)。逐轮确认上一次进程已退出，记录缓存状态、样本数、中位数和范围。正式启动基线至少 20 轮。`window_shown` 是进程内埋点，未独立验证窗口可见且响应时，只报告该里程碑。注明 `window_pre_show` 走首绘还是超时。主进程 RSS、私有内存、WebKit 子进程和整组占用分开记录，注明窗口或托盘状态、时长和采样间隔。

两个平台均使用同源时钟计算差值。托盘恢复要确认窗口已隐藏且进程仍在。列表可读、交互完成与等待结束需要各自证据。Release 缺少 debug 日志时标注不可观测，不推断工作未发生。

## 结果

只比较场景、配置、构建与环境可比的数据。区分实测、噪声和不可归因的差异。没有可比对照就报告当前值。短期采样不能排除长期泄漏。

保存基线时在本 Skill 的 `reports/baselines/<stamp>.md` 新建报告，附环境、命令、原始指标及限制，并向同级 `reports/history.md` 追加链接。保留历史，不与仓库根的旧 `reports/` 混写。一次性查询无需写报告。

详见 [测量约定](references/measurement-contract.md)、[历史索引](reports/history.md)、[输出风险](reports/output-risk-profile.md) 与 [触发用例](evals/trigger_cases.json)。
