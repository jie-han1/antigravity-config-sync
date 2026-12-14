# Antigravity 配置同步 (`agy-config-sync`)

通过 GitHub 私有仓库在多台电脑（macOS / Windows）之间同步 Antigravity 的可迁移配置：

- **插件**：`~/.gemini/config/plugins/`（自动排除 `node_modules` 等依赖，拉取后自动重装）
- **全局技能**：`~/.gemini/config/skills/` 与 `~/.agents/skills/`
- **规则 / Hooks / MCP**：`~/.gemini/config/rules/`、`~/.gemini/config/hooks.json`、`~/.gemini/config/mcp_config.json`
- **关联脚本**：`~/.local/bin/` 中被 `hooks.json` 或 `rules/*.md` 引用的自定义脚本（自动归一化/还原用户主目录路径）

核心命令（由技能自动调用或手动执行）：

```bash
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs status
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs diff
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs push --yes
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs pull --yes
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs backups
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs rollback --yes
```
