---
name: release
description: 用户要求 Agmux 发版、版本递增或发行准备时使用；合并确认 bump 与 CHANGELOG 后默认只到本地 commit，推送、触发发行构建、公开发布分别需要明确授权。
---

# Agmux 发版

工具链沿用根 `AGENTS.md`；当前 Mac 的 `pnpm …` 命令通过 `./work/dev-env/run.sh …` 执行，原生命令使用同一项目环境。

对照 `.github/workflows/release.yml`。Release 只接受在 `main` 上手动触发，推送可能触发普通 CI。工作流不回写 main。`verify` 检查分支、非空版本和重复发行，日志标题在构建后的 release job 才核对，应在本地提前检查。草稿模式不会自动公开，`prerelease` 和 `latest` 会自动公开。

## 默认流程边界

- “发版”默认执行 Step 0–1。一次弹窗确认版本、日志和本地提交范围后执行，到本地 commit 为止。用户只要草稿或版本修改时，按指定范围停止。
- 推送、触发发行构建、公开发布分别核对操作与目标。可一次明确授权多项，已授权的不重复问。“推上去”只授权推送，“继续”仅沿用已明确的范围。未经授权不切分支、不扩大操作范围。

### Step 0 只读准备与合并确认

1. 检查 `git status --short`、`git diff --cached` 和 `git diff`。区分待发行提交、暂存区、工作区和六个发版文件中的已有改动。未入目标提交的代码不写进发行说明。无法安全分离的内容只问冲突部分，不重置暂存区。
2. 用 `gh release list --exclude-drafts --json tagName,publishedAt` 找到最近公开且 tag 形如 `vA.B.C` 的发行，排除带后缀的测试 tag，必要时继续查更早记录。确认是首发才用全部历史。查不到远端或本地缺少 tag 时先核实，不能当作首发。
3. 日志从上述发行 tag 对比到目标 HEAD。用 `git diff <tag>..HEAD --stat` 总览，分批读完每个代码文件的实际 diff；`git log <tag>..HEAD --oneline --no-merges` 仅用于范围与计数。首发核对目标提交的全部相关文件。以最近 5–8 段已发行日志校准 bump 量级。核实顶部未发行段落或 `Unreleased` 的内容并拟定合并方案。
4. 版本基线取发行 tag、`git show HEAD:VERSION`、工作区 `VERSION` 的最大值，按稳定 SemVer 数值比较。给出 patch、minor、major 的实际目标版本。仅当工作区已是尚未公开的新版本时，才提供沿用该版本的选项。
5. 一次展示三态、基线、提交数、推荐级别及理由、日志全文、纳入和排除项、拟提交范围。只要建议或草稿时停在这里。执行发版前用一次交互弹窗合并确认版本和日志，说明是否含本地提交。Codex 使用 `request_user_input_async`，Claude Code 使用 `AskUserQuestion`。推荐选项放首位，已确认内容不重复问，修改只复核变动项。未确认的部分不执行，默认选项或等待超时不算同意。仅改版本等限定任务按授权范围执行。

CHANGELOG 写作规则：

- 用用户视角描述变更（"新增 xxx 功能"），不要照抄 commit 标题。
- 按实际代码差异重新组织本次版本的完整正文；替换未发布段落时，旧正文只作为待核对清单，不原样沿用，不只替换标题。用户明确要求仅改标题时除外。
- 先按模块列出用户可见变更，再核对新增、修复和交互细节，避免用“完善／优化”概括掉独立变化；大 diff 分文件分批读取，输出截断必须补读，未读完不得声称已完整核对。
- 默认按以下顺序分区，空分区整节省略，不为凑标题拆分同一变更：
  - **更名与迁移**：产品名、仓库入口、数据目录或备份命名的变化，写清旧数据如何处理。
  - **新增**：新增的用户功能与使用入口。
  - **修复**：原先的具体问题，以及修复后的行为。
  - **界面与交互**：布局、操作方式与反馈变化。
  - **性能优化**：仅记录有实际测量依据的改善，不从代码变化推断提速。
  - **移除**：用户需要知道的功能移除；涉及安全的用户可见变化可单列 **安全**。
- **不进入 CHANGELOG 的改动**（从 diff 判断，非 commit 标题；无用户可见影响）：
  - 纯版本号 bump（`chore(release): vX.Y.Z`）
  - 纯 CI / 工作流变更
  - 纯文档类提交
  - 纯内部重构与普通依赖升级；影响用户功能、兼容性或安全时，归入对应分区说明实际影响
  - 纯文案 / 按钮 / 标签 / 提示语等措辞小改（不影响功能）
  - 纯图标 / 品牌资源替换（不影响功能）；涉及产品名称、入口或数据迁移时必须记录，不适用此排除项
- 沿用历史段落的 Markdown 格式，不沿用其过时分区或未经代码核对的结论。

标题用 `## [A.B.C] - YYYY-MM-DD`，版本必须等于 VERSION，日期取确认的起草日，延后推送不改日期。工作流会追加安装指南和对比链接，日志中不要重复写。

### Step 1 执行已确认的本地操作

1. 重新核对基线。递增必须运行 `node scripts/bump-version.mjs <patch|minor|major>`。脚本只读取工作区 VERSION；若其值落后于基线，或按所选级别计算的结果与确认目标不符，先解决差异，不直接改写版本文件、不反复 bump。沿用已确认的未发布版本时跳过递增，必要时用 `node scripts/sync-version.mjs` 同步。
2. 核对 VERSION、package.json、src-tauri/Cargo.toml 与 src-tauri/tauri.conf.json。脚本不更新 Cargo.lock，确有需要时用项目环境运行 `cargo update -p agmux --manifest-path src-tauri/Cargo.toml` 并检查差异，不夹带无关依赖升级。
3. 写入已确认的完整 CHANGELOG 段落。合并已核实的未发布内容，保留已发布历史。核对首段版本、日期和正文，完成项目要求的检查。
4. 在已授权本地提交时，核对六个路径相对 HEAD 的完整差异，包括原有暂存内容。以下命令会取指定文件的**工作区完整内容**，仅在这些差异全部属于本次发版时执行。先用同一路径做 `git commit --dry-run --only -- <路径…>`，不得用全量 add、取消他人暂存或绕过提交钩子。

   ```bash
   git commit --only -m "chore(release): v<版本>" -- VERSION package.json src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tauri.conf.json CHANGELOG.md
   ```

5. 有提交时核对提交只包含已确认的发版内容，其他文件的暂存和未暂存差异与操作前一致。按实际结果汇报版本号、日志摘要和已创建的 commit hash。默认到此结束。

### Step 2a 推送

仅在授权推送时执行。核对目标远端、分支和待推送提交范围。目标为 `origin/main` 且本地 `main` 指向已确认提交时，用 `git push origin main`，随后核实远端 SHA。仅授权推送时到此结束。

### Step 2b 触发发行构建

1. 仅在授权触发 Release 时执行。先确认工作区干净、`git log origin/main..HEAD` 为空，并用 `git ls-remote origin refs/heads/main` 核实远端 main 与目标 SHA 一致。未推齐时不擅自推送或清理工作区。按要求完成本地预检。
2. 按授权选择一种模式。仅授权构建时用草稿模式。后两种必须在触发前已明确授权对应的公开发布方式。
   - 草稿 `gh workflow run release.yml --ref main -f release_mode=draft`
   - 正式发行 `gh workflow run release.yml --ref main -f release_mode=latest`
   - 预发行 `gh workflow run release.yml --ref main -f release_mode=prerelease`
3. 优先采用命令返回的 run URL。未返回时用 `gh run list --workflow=release.yml --branch main --event workflow_dispatch --commit <SHA> --json databaseId,createdAt,headSha,status,url` 按触发时间和 SHA 定位，不能仅凭最近一条记录判断。

### Step 3 核实 Release 结果

1. 用 `gh run watch <run-id> --exit-status --interval 30` 跟踪本次构建。失败时查 `gh run view <run-id> --log-failed`，报告原因，保留已有草稿。
2. 成功后核实是否跳过重复发行，检查目标版本、草稿或公开状态和资产。草稿模式默认停在草稿。已自动公开的模式报告实际结果与链接，跳过 Step 4。

### Step 4: 确认与发布 — 需用户明确启动才执行

> 本步仅适用于**默认草稿路径**（`release_mode=draft`）。prerelease / latest 模式构建完成即自动公开，跳过本步。

1. 展示给用户（这一步必须等用户明确确认，不得自动发布）：
   - `gh release view v<版本> --json name,isDraft,assets` 的资产清单（文件名 + 大小）
   - 发行日志全文预览
2. 用 Step 0 对应客户端的交互弹窗让用户点选：「正式发布（--latest）」/「预发布（--prerelease）」/「暂不发布」；点选后才执行对应命令（正式发布 `gh release edit v<版本> --draft=false --latest`）。
3. 变体处理：
   - 用户点选「预发布」：加 `--prerelease`，去掉 `--latest`
   - 用户要改日志时，按授权修改对应版本段落、提交和推送。仅在授权覆盖重跑时重新触发草稿工作流，核对更新后的草稿再发布。
4. 核实公开状态后附发行页链接 `https://github.com/zeno528/Agmux/releases/tag/v<版本>`。

## 异常处理

- 触发结果不明时先核实对应 SHA 的 run，不重复触发。检查 `verify` 是否跳过了已公开版本。工作流可更新草稿，不能覆盖已公开发行。
- VERSION 为空或首段版本不一致时核对工作流实际使用的提交。修正、提交、推送、重新触发沿用各自授权边界。
