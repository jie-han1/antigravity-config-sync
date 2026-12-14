# Antigravity 配置同步 (`agy-config-sync`)

通过一个 **GitHub 私有仓库** 在多台电脑（macOS / Windows）之间同步你的 Antigravity 配置（插件、技能、规则、Hooks、MCP 配置及关联脚本）。

## 核心特性

- **安全认证门禁**：在新电脑安装本插件时，必须交互输入 **GitHub 账号 + PAT 密码**，并通过 `git ls-remote` 验证私有仓库访问权限后才允许安装；凭证加密存入系统凭据库（macOS 钥匙串 / Windows 凭据管理器），绝不明文写入配置文件或仓库。
- **完整可迁移配置同步**：
  - `~/.gemini/config/plugins/`（自动排除 `node_modules`、缓存及 `.agy-install.json`，下载后自动安装依赖）
  - `~/.gemini/config/skills/` 与 `~/.agents/skills/`
  - `~/.gemini/config/rules/`
  - `~/.gemini/config/hooks.json` 与 `~/.gemini/config/mcp_config.json`
  - `~/.local/bin/` 下被 `hooks.json` / `rules/*.md` 引用的自定义脚本（不触碰 `uv`、`sshpass` 等无关工具）
- **跨电脑与跨平台自动适配**：
  - 自动将用户主目录归一化为 `{{AGY_HOME}}`、Hooks Python 路径归一化为 `{{AGY_PYTHON}}`，下载时按 macOS / Windows 自动还原并恢复脚本可执行权限；
  - 对含 `package.json` 的插件自动补装依赖（`pnpm` / `npm`）；
  - 对 `agy-powertools` 等声明在 `postPullSetupPlugins` 的插件，在跨系统或首次拉取时自动执行其 `install.sh` / `install.ps1` 完成平台级 Hook/Helper 适配；
  - 在 Windows 上自动将使用 `bash` + `start-server.sh` 且自带 `dist/server/index.js` 的 MCP 入口适配为直接 `node` 启动。
- **严格镜像 + 自动快照回滚**：每次下载覆盖前强制在本地创建快照（保留最近 10 份），支持随时 `rollback` 一键还原；上传前内置敏感信息防泄漏扫描，命中密钥或 `.env` 自动阻断。
- **零常驻进程 & 纯手动触发**：直接在 Antigravity 对话里说「上传配置 / 下载配置 / 看差异 / 回滚」或通过命令行运行。

---

## 第一台电脑：创建 GitHub 私有仓库并首次推送

1. **在 GitHub 创建私有仓库**
   - 登录 GitHub（账号邮箱 `350018192@qq.com` 对应账号），新建一个 **Private** 仓库，仓库名建议为 `antigravity-config-sync`（**不要**勾选 Add a README，保持空仓库即可）。
2. **生成 Personal Access Token (PAT)**
   - 打开 <https://github.com/settings/tokens?type=beta>（Fine-grained tokens）或 Classic tokens：
   - 仅授予 `antigravity-config-sync` 仓库的 **Contents: Read and write** 权限，复制生成的 Token（这就是命令行/安装时输入的 GitHub 密码）。
3. **绑定仓库并首次推送**
   在终端进入本仓库目录并执行初始化校验与推送：
   ```bash
   node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs init \
     --repo https://github.com/<你的GitHub用户名>/antigravity-config-sync.git \
     --email 350018192@qq.com

   git -C /Users/lining/.gemini/antigravity/scratch/antigravity-config-sync push -u origin main
   ```

---

## 其他电脑（macOS / Windows）：输入账号密码安装并同步

1. **macOS / Linux**：
   先临时拉取或下载安装脚本后运行（安装过程中会要求输入 GitHub 账号与 PAT 密码）：
   ```bash
   git clone https://github.com/<你的GitHub用户名>/antigravity-config-sync.git /tmp/agy-sync-install
   bash /tmp/agy-sync-install/install.sh
   rm -rf /tmp/agy-sync-install
   ```
   > 提示：`git clone` 私有仓库时如弹出账号密码，密码同样填 PAT；随后 `install.sh` 会再次校验权限并将仓库正式克隆到 `~/.gemini/antigravity/sync-repo` 且写入系统凭据库。

2. **Windows (PowerShell)**：
   ```powershell
   git clone https://github.com/<你的GitHub用户名>/antigravity-config-sync.git "$env:TEMP\agy-sync-install"
   powershell -ExecutionPolicy Bypass -File "$env:TEMP\agy-sync-install\install.ps1"
   Remove-Item -Recurse -Force "$env:TEMP\agy-sync-install"
   ```

---

## 日常使用命令速查

在 Antigravity 对话中直接对 AI 说：
- **查看差异**：`查看本地和 GitHub 的配置差异`
- **上传配置**：`把本机 Antigravity 配置上传到 GitHub`
- **下载配置**：`从 GitHub 下载最新的 Antigravity 配置`
- **回滚配置**：`查看本地配置备份快照并回滚`

或直接在终端执行（Windows 将 `~/.gemini/...` 替换为 `%USERPROFILE%\.gemini\...`）：

```bash
# 查看状态与变更摘要
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs status
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs diff --content

# 预览上传 / 执行镜像上传并推送到 GitHub
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs push --dry-run
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs push --yes

# 预览下载 / 执行镜像下载（自动先备份本机）
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs pull --dry-run
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs pull --yes

# 查看快照与回滚
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs backups
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs rollback --yes

# 环境与插件跨平台体检
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs doctor
```

---

## 自定义排除规则

编辑仓库根目录的 `sync-config.json`：
- `excludePlugins`：不想同步的插件目录名数组（默认包含 `agy-config-sync`，其由 `plugin/` 单独维护）
- `secretScanAllowPaths`：安全扫描放行白名单路径数组（默认放行第三方插件 `plugins/agy-powertools/lib/translator.mjs` 内置常量，其余文件保持严格密钥扫描）
- `postPullSetupPlugins`：拉取后跨平台自动运行自带 `install.sh` / `install.ps1` 的插件名数组
- `extraExcludePatterns`：额外忽略的文件通配符（如 `["*.bak", "local-only/*"]`）
