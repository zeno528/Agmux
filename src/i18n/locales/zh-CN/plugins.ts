/** 插件页文案。 */
export default {
  title: "插件",
  inventory: {
    apps: "应用",
    loadingApps: "正在读取 Codex 已安装应用…",
    noApps: "没有匹配的已安装应用",
  },
  marketplace: "插件市场",
  nav: {
    backToPlugins: "返回插件",
  },
  // 插件来源 / 市场类型的数据值 → 展示标签
  origin: {
    thirdParty: "第三方",
  },
  source: {
    openGithub: "打开 GitHub",
    openSource: "打开来源",
    openTitle: "打开来源：{{url}}",
  },
  action: {
    install: "安装",
    toggleLabel: "启用或禁用 {{name}}",
    managed: "由 Codex 管理",
    managedHelp: "请在 Codex 桌面端启用或禁用此插件",
    uninstall: "卸载",
    checkUpdates: "检查更新",
    removeMarket: "卸载市场",
  },
  status: {
    on: "已启用",
    off: "已禁用",
  },
  detail: {
    marketplace: "市场",
    installPath: "安装位置",
    skillCount: "{{count}} 个 Skill",
    loadingSkills: "加载 Skill 明细…",
    skillsEmpty: "这个插件没有可读取的 Skill 明细",
  },
  marketDetail: {
    thirdPartyNotice: "当前为第三方模型：插件包会保留；带 App 或 MCP 连接器的插件可能无法在 Codex 中加载。需要授权或使用连接器时，请切换到 ChatGPT 官方订阅配置",
  },
  market: {
    removeAria: "卸载插件市场 {{name}}",
    foundUpdates: "{{client}}：{{count}} 个插件可更新",
    upToDateToast: "{{client}}：插件已是最新",
    removedToast: "已卸载插件市场「{{name}}」",
    removeConfirmTitle: "卸载第三方市场",
    removeConfirm: "确定移除「{{name}}」吗？只会移除市场来源，不会自动卸载其中已经安装的插件",
  },
  add: {
    marketSourceTitle: "添加市场来源",
    marketPlaceholder: "owner/repo、https://...git 或本地市场目录",
  },
  list: {
    count: "显示 {{count}} 个插件",
    empty: "还没有插件。可通过「市场源」添加第三方市场",
    searchPlaceholder: "搜索插件…",
    noMatch: "没有匹配的插件",
    uninstallAria: "卸载 {{name}}",
    sourceKept: "市场源保留",
    sourceKeptMarket: "市场源 {{marketplace}} 保留",
    removeConfirm: "确定卸载「{{name}}」吗？将通过 Codex CLI 卸载（{{source}}），之后可从原市场重新安装",
  },
  confirm: {
    uninstallPluginTitle: "卸载插件",
  },
  toast: {
    installed: "已安装插件「{{name}}」，重启 Codex 后生效",
    installedNeedsAuth: "「{{name}}」安装成功，请在 Codex 桌面端完成授权",
    uninstalled: "已卸载插件「{{name}}」",
  },
  // 双引擎切换（与 MCP 页同构）：Codex 与 Claude Code 插件体系独立
  target: {
    label: "选择插件引擎",
    codex: "Codex",
    claude: "Claude",
  },
  board: {
    loadingPlugins: "正在读取插件…",
    codexInstalledHelp: "开关修改用户级设置，项目或管理员设置可覆盖；已有会话可能需重启。标注“由 Codex 管理”的插件，请在 Codex 桌面端启停",
    upgradeTo: "升级到 v{{version}}",
  },
  sources: {
    add: "添加",
    title: "市场源",
    description: "添加并管理第三方插件市场",
    addedToast: "已添加插件市场「{{name}}」",
  },
  // Claude Code 插件管理（全部经 claude plugin 子命令，不读写 CLI 内部文件）
  claudePlugin: {
    installedHelp: "用户级开关由所有供应商共用；项目级和本地级开关仅影响对应项目，项目设置可覆盖用户级设置",
    noMarkets: "还没有添加插件市场",
    scopeUser: "用户级",
    scopeProject: "项目级",
    scopeLocal: "本地",
    refreshMarketAria: "刷新插件市场 {{name}}",
    empty: "还没有 Claude Code 插件。可添加第三方市场，或在「设置 → 应用」安装 Claude Code CLI",
    toggleLabel: "启用或禁用 {{name}}",
    action: {
      upgradeTitle: "升级到 v{{version}}（升级后重启 Claude Code 会话生效）",
      upgradeTo: "升级到 v{{version}}",
      uninstall: "卸载",
      uninstallAria: "卸载 {{name}}",
      removeMarket: "移除市场",
      removeMarketAria: "移除插件市场 {{name}}",
      refreshMarkets: "刷新市场目录",
    },
    confirm: {
      uninstallTitle: "卸载插件",
      uninstallBody: "确定卸载「{{name}}」（{{scope}} 范围）吗？将通过 Claude Code CLI 卸载，之后可重新安装",
      removeMarketTitle: "移除插件市场",
      removeMarketBody: "确定移除「{{name}}」吗？该市场已安装的插件会一并移除",
    },
    toast: {
      installed: "已安装插件「{{name}}」，重启 Claude Code 会话后生效",
      uninstalled: "已卸载插件「{{name}}」",
      updated: "「{{name}}」已从 {{old}} 升级到 {{new}}，重启 Claude Code 会话后生效",
      upToDate: "「{{name}}」已是最新版本（{{version}}）",
      marketRemoved: "已移除插件市场「{{name}}」",
      marketsRefreshed: "已刷新 {{count}} 个市场目录",
    },
    addMarket: {
      description: "支持 owner/repo、Git/HTTPS 地址或本地市场目录",
    },
  },
} as const;
