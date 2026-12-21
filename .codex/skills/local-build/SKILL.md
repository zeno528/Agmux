---
name: local-build
description: 用户要求本地构建 Agmux 安装包时使用，按 macOS 或 Windows 分支构建并核实产物；不用于普通前端构建。
---

# 本地快速编译

在本机编译**当前工作区状态**（包括未提交改动）的安装包，不触发 GitHub 发行。工具链沿用根 `AGENTS.md`；当前 Mac 的 `pnpm …` 命令通过 `./work/dev-env/run.sh …` 执行。

## 构建前

仅在原生 macOS 或 Windows 环境执行。确认目标平台、架构和 `VERSION`。构建会同步版本元数据并可能覆盖同名包，先核对本地差异和需要保留的产物。版本递增按 `release` 走脚本。构建不包含安装、启动、发布或清理。

先运行 `pnpm typecheck`。失败时定位原因，在授权范围内修复并复查，通过后再打包。两平台都按构建实际结果等待，首次编译可能超过十分钟。单次指定包型用 `--bundles`，不改 `tauri.conf.json` 的发行目标。

## Windows

Windows 打包前读取本 Skill 的 [Windows 构建与验收](references/windows.md)，执行其中的 NSIS 图片预检、构建日志判错和包型核对。仅构建 macOS 时不加载。

## macOS

默认 `./work/dev-env/run.sh tauri build` 构建当前架构的 .app 与 DMG。只要 DMG 时追加 `--bundles dmg`，仅需应用时追加 `--bundles app`。本机没有 updater 签名私钥（`TAURI_SIGNING_PRIVATE_KEY` 只在 CI 里），而配置里 `createUpdaterArtifacts` 开着：不带覆盖参数时，命令会在 .app、DMG 和 updater 用的 `.app.tar.gz` 都生成之后因签名失败以退出码 1 结束。需要干净退出就追加 `--config '{"bundle":{"createUpdaterArtifacts":false}}'`，可与其他参数并用。核对本次输出的 `bundle/macos/Agmux.app` 或 `bundle/dmg/*.dmg`，检查架构和 Info.plist 版本。安装另按 `local-upgrade` 处理。

## 验证

以真实构建日志和产物为准，默认输出根为 `src-tauri/target/release/`，指定 target 时以实际路径为准。核实退出状态、请求的包型、版本、架构、大小和本轮生成时间。只列本次验证过的路径，区分构建、签名、公证和实际安装结果。失败时定位到具体阶段，Vite 可单独用 `pnpm build` 复现，缺失图标先核对配置和源文件。
