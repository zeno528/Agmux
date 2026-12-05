/** Plugins page strings. */
export default {
  title: "Plugins",
  inventory: {
    apps: "Apps",
    loadingApps: "Loading installed Codex apps…",
    noApps: "No matching installed apps",
  },
  marketplace: "Marketplace",
  nav: {
    backToPlugins: "Back to plugins",
  },
  // Data values for plugin origin / marketplace kind → display labels
  origin: {
    thirdParty: "Third-party",
  },
  source: {
    openGithub: "Open on GitHub",
    openSource: "Open link",
    openTitle: "Open link: {{url}}",
  },
  action: {
    install: "Install",
    toggleLabel: "Enable or disable {{name}}",
    managed: "Managed by Codex",
    managedHelp: "Enable or disable this plugin in the Codex desktop app",
    uninstall: "Uninstall",
    checkUpdates: "Check for updates",
    removeMarket: "Remove marketplace",
  },
  status: {
    on: "Enabled",
    off: "Disabled",
  },
  detail: {
    marketplace: "Marketplace",
    installPath: "Install location",
    skillCount: "Skills: {{count}}",
    loadingSkills: "Loading Skill details...",
    skillsEmpty: "This plugin has no readable Skill details",
  },
  marketDetail: {
    thirdPartyNotice: "You are using a third-party model: plugin packages are kept, but plugins with App or MCP connectors may fail to load in Codex. To authorize or use connectors, switch to the official ChatGPT subscription provider",
  },
  market: {
    removeAria: "Remove plugin marketplace {{name}}",
    foundUpdates: "{{client}}: {{count}} plugin updates available",
    upToDateToast: "{{client}}: Plugins are up to date",
    removedToast: "Removed the plugin marketplace \"{{name}}\"",
    removeConfirmTitle: "Remove third-party marketplace",
    removeConfirm: "Remove \"{{name}}\"? This only removes the marketplace source; plugins already installed from it are not uninstalled",
  },
  add: {
    marketSourceTitle: "Add marketplace source",
    marketPlaceholder: "owner/repo, https://...git, or a local marketplace folder",
  },
  list: {
    count: "Plugins shown: {{count}}",
    empty: "No plugins yet. Use Marketplaces to add a third-party source",
    searchPlaceholder: "Search plugins...",
    noMatch: "No matching plugins",
    uninstallAria: "Uninstall {{name}}",
    sourceKept: "the marketplace source is kept",
    sourceKeptMarket: "the marketplace source {{marketplace}} is kept",
    removeConfirm: "Uninstall \"{{name}}\" via the Codex CLI ({{source}})? You can reinstall it from its marketplace later",
  },
  confirm: {
    uninstallPluginTitle: "Uninstall plugin",
  },
  toast: {
    installed: "Installed \"{{name}}\". Restart Codex to take effect",
    installedNeedsAuth: "\"{{name}}\" installed. Please complete authorization in the Codex desktop app",
    uninstalled: "Uninstalled \"{{name}}\"",
  },
  // Dual-engine switch (mirrors the MCP page): Codex and Claude Code plugin systems are independent
  target: {
    label: "Choose plugin engine",
    codex: "Codex",
    claude: "Claude",
  },
  board: {
    loadingPlugins: "Loading plugins…",
    codexInstalledHelp: "Toggles update user settings; project or managed settings may override them. Existing sessions may need a restart. Toggle plugins labeled “Managed by Codex” in the Codex desktop app",
    upgradeTo: "Update to v{{version}}",
  },
  sources: {
    add: "Add",
    title: "Marketplaces",
    description: "Add and manage third-party plugin marketplaces",
    addedToast: "Added plugin marketplace \"{{name}}\"",
  },
  // Claude Code plugin management (all through claude plugin subcommands, never touching CLI-internal files)
  claudePlugin: {
    installedHelp: "User-level toggles are shared across provider profiles. Project and local toggles affect only their project; project settings can override user settings",
    noMarkets: "No plugin marketplaces added yet",
    scopeUser: "User",
    scopeProject: "Project",
    scopeLocal: "Local",
    refreshMarketAria: "Refresh plugin marketplace {{name}}",
    empty: "No Claude Code plugins yet. Add a third-party marketplace or install the Claude Code CLI in Settings → App",
    toggleLabel: "Enable or disable {{name}}",
    action: {
      upgradeTitle: "Upgrade to v{{version}} (restart the Claude Code session to apply)",
      upgradeTo: "Upgrade to v{{version}}",
      uninstall: "Uninstall",
      uninstallAria: "Uninstall {{name}}",
      removeMarket: "Remove Marketplace",
      removeMarketAria: "Remove plugin marketplace {{name}}",
      refreshMarkets: "Refresh marketplace catalogs",
    },
    confirm: {
      uninstallTitle: "Uninstall plugin",
      uninstallBody: "Uninstall \"{{name}}\" ({{scope}} scope)? This runs the Claude Code CLI; you can reinstall it later",
      removeMarketTitle: "Remove plugin marketplace",
      removeMarketBody: "Remove \"{{name}}\"? Plugins installed from this marketplace are removed as well",
    },
    toast: {
      installed: "Installed \"{{name}}\". Restart the Claude Code session to take effect",
      uninstalled: "Uninstalled \"{{name}}\"",
      updated: "\"{{name}}\" upgraded from {{old}} to {{new}}. Restart the Claude Code session to take effect",
      upToDate: "\"{{name}}\" is already up to date ({{version}})",
      marketRemoved: "Removed plugin marketplace \"{{name}}\"",
      marketsRefreshed: "Refreshed {{count}} marketplace catalogs",
    },
    addMarket: {
      description: "Supports owner/repo, Git/HTTPS URLs, or local marketplace directories",
    },
  },
} as const;
