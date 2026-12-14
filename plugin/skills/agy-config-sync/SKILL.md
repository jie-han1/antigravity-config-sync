---
name: agy-config-sync
description: >-
  Sync Antigravity plugins, skills, rules, hooks, and MCP configs across multiple
  computers via a private GitHub repository. Use when the user asks to upload,
  push, download, pull, diff, check status, initialize, or roll back their
  Antigravity configuration (e.g. "上传配置", "下载配置", "同步配置", "看配置差异",
  "回滚配置", "sync config").
---

# Antigravity 配置同步 (`agy-config-sync`)

本技能通过轻量零依赖的 `sync.mjs` 脚本，将本机 Antigravity 可迁移配置与绑定的 GitHub 私有仓库保持双向同步（严格镜像 + 自动快照备份 + 跨平台路径占位符适配）。

## 脚本路径

- **macOS / Linux**: `~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs`
- **Windows**: `%USERPROFILE%\.gemini\config\plugins\agy-config-sync\scripts\sync.mjs`

先根据当前操作系统定位脚本路径，再用 `node <script>` 执行对应子命令。

## 核心规则与安全要求

1. **先预览、确认后再写盘或推送**：
   - 执行 `push`、`pull` 或 `rollback` 前，**必须先运行** `status` 或 `diff`（或带 `--dry-run` 的 `push --dry-run` / `pull --dry-run`），向用户清晰展示即将**新增 / 修改 / 删除**的文件清单。
   - **获得用户明确确认后**，再传 `--yes` 执行实际同步。
2. **严禁明文处理凭据**：
   - 切勿在命令参数、URL 或对话消息中拼接或回显用户的 GitHub PAT / 密码。
   - 若需要首次绑定或重新校验 GitHub 账号与 PAT，指导用户在**本机终端**交互运行 `node <script> init` 或 `node <script> verify-auth --repo <url>`（脚本会在关闭回显的情况下提示输入账号与 PAT，并通过临时 `GIT_ASKPASS` 校验后写入系统凭据库）。
3. **沙箱提示**：
   - 执行涉及 `git push` / `git pull` / `git ls-remote` 或访问 `~/.gemini/config/` 的命令时，若受沙箱网络或路径限制失败，请向用户说明需允许网络/本机路径访问后再执行。
4. **受保护文件边界**：
   - 绝不读取或同步 `~/.gemini/config/config.json` 与 `~/.gemini/antigravity/plugin_data/`。
   - `push` 遇到疑似密钥或 `.env` 文件被拦截时，停止操作并把具体文件名告知用户处理。

## 常用操作工作流

### 1. 查看状态与差异
```bash
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs status
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs diff
```
如需查看文本文件具体内容 diff，可加 `--content`。

### 2. 上传配置到 GitHub (`push`)
1. 先预览：
   ```bash
   node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs push --dry-run
   ```
2. 向用户展示变更摘要并确认。
3. 确认后执行（上传以本机为唯一真相源，清理云端 `backup/` 中多余文件，提交并推送到 `origin`）：
   ```bash
   node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs push --yes
   ```
   若用户要求仅更新本地仓库暂不推送远端，可附加 `--no-git-push`。

### 3. 从 GitHub 下载配置 (`pull`)
1. 先预览（会先尝试 `git pull --ff-only` 拉取最新仓库，若只想看本地已拉取的镜像差异可加 `--no-git-pull`）：
   ```bash
   node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs pull --dry-run
   ```
2. 向用户展示本机即将被新增、覆盖和镜像删除的文件列表（说明操作前会自动把当前本机配置备份到 `plugin_data/agy-config-sync/backups/`，且 `agy-config-sync` 自身会随仓库 `plugin/` 同步更新，`~/.gemini/config/config.json` 与无关 `~/.local/bin` 工具受保护）。
3. 确认后执行：
   ```bash
   node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs pull --yes
   ```
   拉取后脚本会自动完成以下跨平台适配：
   - 还原 `{{AGY_HOME}}` 与 `{{AGY_PYTHON}}` 为当前系统的主目录与 Python 命令；
   - 若插件含 `package.json` 且缺少 `node_modules` 或 lockfile 变更，自动用 `pnpm` 或 `npm` 安装依赖；
   - 对 `sync-config.json` 中 `postPullSetupPlugins`（如 `agy-powertools`）在跨系统或首次拉取时自动执行其自带的 `install.sh` / `install.ps1` 重写平台路径；
   - 在 Windows 上将含 `dist/server/index.js` 的 `bash start-server.sh` MCP 入口自动适配为直接用 `node` 启动。

### 4. 环境与插件跨平台体检 (`doctor`)
当用户刚换到新电脑、拉取配置后或怀疑某插件跨平台不生效时，运行：
```bash
node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs doctor
```

### 5. 查看快照与回滚 (`backups` / `rollback`)
1. 列出可回滚的本机快照：
   ```bash
   node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs backups
   ```
2. 向用户确认要恢复的快照 ID（默认最新），然后执行：
   ```bash
   node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs rollback <snapshot-id> --yes
   ```

### 6. 新电脑安装与初始化指引
当用户要在另一台电脑安装本插件时，告知其先克隆私有仓库或在对应系统运行安装脚本（安装脚本会要求输入 GitHub 账号与 PAT 密码验证后才允许安装）：
- **macOS / Linux**:
  `curl`/`git clone` 或运行仓库中的 `bash install.sh`
- **Windows (PowerShell)**:
  运行仓库中的 `.\install.ps1`
- 若需单独绑定仓库或更换仓库地址，可在终端执行：
  `node ~/.gemini/config/plugins/agy-config-sync/scripts/sync.mjs init`
