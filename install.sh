#!/usr/bin/env bash
set -euo pipefail

# Antigravity 配置同步插件安装脚本 (macOS / Linux)
# 正常安装必须交互输入 GitHub 账号与 PAT 密码并校验私有仓库权限。
# 仅第一台电脑初始化本地仓库前可使用 --local-bootstrap。

DEFAULT_EMAIL="350018192@qq.com"
DEFAULT_REPO_NAME="antigravity-config-sync"
PLUGIN_NAME="agy-config-sync"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="${HOME}/.gemini/antigravity/sync-repo"
PLUGIN_INSTALL_DIR="${HOME}/.gemini/config/plugins/${PLUGIN_NAME}"
PLUGIN_DATA_DIR="${HOME}/.gemini/antigravity/plugin_data/${PLUGIN_NAME}"
CONFIG_PATH="${PLUGIN_DATA_DIR}/config.json"

REPO_URL=""
GIT_USER=""
GIT_EMAIL="${DEFAULT_EMAIL}"
LOCAL_BOOTSTRAP=0
AUTO_PULL=""

usage() {
  cat <<'EOF'
用法:
  bash install.sh [选项]

选项:
  --repo <url>         GitHub 私有仓库 HTTPS 地址
  --user <username>    GitHub 账号（用户名）
  --email <email>      Git 提交邮箱（默认 350018192@qq.com）
  --repo-dir <dir>     本地同步仓库目录（默认 ~/.gemini/antigravity/sync-repo）
  --pull               安装后自动执行 pull 拉取配置
  --no-pull            安装后暂不拉取配置
  --local-bootstrap    仅限第一台电脑尚无 GitHub 远端时，从当前本地目录安装插件
  -h, --help           显示帮助
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo) REPO_URL="${2:-}"; shift 2 ;;
    --user) GIT_USER="${2:-}"; shift 2 ;;
    --email) GIT_EMAIL="${2:-}"; shift 2 ;;
    --repo-dir) REPO_DIR="${2:-}"; shift 2 ;;
    --pull) AUTO_PULL="yes"; shift ;;
    --no-pull) AUTO_PULL="no"; shift ;;
    --local-bootstrap) LOCAL_BOOTSTRAP=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[错误] 未知参数: $1" >&2; usage; exit 1 ;;
  esac
done

# 1. 检查运行环境依赖
if ! command -v git >/dev/null 2>&1; then
  echo "[错误] 未检测到 git，请先安装 Git。" >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 node，请先安装 Node.js (>= 18)。" >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [[ "${NODE_MAJOR}" -lt 18 ]]; then
  echo "[错误] 需要 Node.js >= 18，当前版本: $(node -v)" >&2
  exit 1
fi

install_plugin_files() {
  local src_plugin_dir="$1"
  if [[ ! -f "${src_plugin_dir}/plugin.json" ]]; then
    echo "[错误] 找不到有效的插件清单: ${src_plugin_dir}/plugin.json" >&2
    exit 1
  fi
  mkdir -p "${PLUGIN_INSTALL_DIR}"
  rm -rf "${PLUGIN_INSTALL_DIR:?}/"*
  cp -R "${src_plugin_dir}/." "${PLUGIN_INSTALL_DIR}/"
  rm -rf "${PLUGIN_INSTALL_DIR}/node_modules"
  find "${PLUGIN_INSTALL_DIR}" -name ".DS_Store" -delete 2>/dev/null || true
  if [[ -f "${PLUGIN_INSTALL_DIR}/scripts/sync.mjs" ]]; then
    chmod +x "${PLUGIN_INSTALL_DIR}/scripts/sync.mjs"
  fi
}

write_secure_config() {
  local repo_dir_val="$1"
  local repo_url_val="$2"
  local email_val="$3"
  local user_val="$4"
  mkdir -p "${PLUGIN_DATA_DIR}"
  node -e '
    const fs = require("node:fs");
    const [outPath, repoDir, repoUrl, gitEmail, gitUser] = process.argv.slice(1);
    const data = {
      repoDir,
      repoUrl,
      gitEmail,
      gitUser,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(outPath, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    fs.chmodSync(outPath, 0o600);
  ' "${CONFIG_PATH}" "${repo_dir_val}" "${repo_url_val}" "${email_val}" "${user_val}"
}

# 模式 A: 第一台电脑本地初始化（不校验远端）
if [[ "${LOCAL_BOOTSTRAP}" -eq 1 ]]; then
  SOURCE_ROOT="${SCRIPT_DIR}"
  if [[ "${REPO_DIR}" != "${HOME}/.gemini/antigravity/sync-repo" ]] && [[ -d "${REPO_DIR}/plugin" ]]; then
    SOURCE_ROOT="${REPO_DIR}"
  else
    REPO_DIR="${SOURCE_ROOT}"
  fi

  install_plugin_files "${SOURCE_ROOT}/plugin"
  write_secure_config "${REPO_DIR}" "${REPO_URL}" "${GIT_EMAIL}" "${GIT_USER}"

  echo "本地引导安装完成:"
  echo "  插件目录: ${PLUGIN_INSTALL_DIR}"
  echo "  仓库目录: ${REPO_DIR}"
  echo "  配置文件: ${CONFIG_PATH}"
  exit 0
fi

# 模式 B: 正常安装 —— 强制要求输入 GitHub 账号与 PAT 密码并真实鉴权
echo "=================================================="
echo "  Antigravity 配置同步插件 (${PLUGIN_NAME}) 安装"
echo "=================================================="
echo "说明: GitHub 已禁止在命令行使用登录密码，密码请填写 Personal Access Token (PAT)。"
echo "      生成地址: https://github.com/settings/tokens (最小权限: Contents Read and write)"
echo ""

if [[ ! -t 0 ]]; then
  echo "[错误] 安装需要交互输入 GitHub 账号与密码 (PAT)，当前为非交互终端，已拒绝安装。" >&2
  exit 1
fi

if [[ -z "${GIT_USER}" ]]; then
  read -r -p "请输入 GitHub 账号 (用户名，邮箱 ${GIT_EMAIL} 对应的 GitHub 用户名): " GIT_USER
fi
if [[ -z "${GIT_USER}" ]]; then
  echo "[错误] GitHub 账号不能为空。" >&2
  exit 1
fi

if [[ -z "${REPO_URL}" ]]; then
  DEFAULT_URL="https://github.com/${GIT_USER}/${DEFAULT_REPO_NAME}.git"
  read -r -p "请输入私有仓库 HTTPS 地址 [${DEFAULT_URL}]: " INPUT_URL
  REPO_URL="${INPUT_URL:-${DEFAULT_URL}}"
fi

read -r -s -p "请输入 GitHub 密码 (Personal Access Token / PAT，输入不回显): " GIT_PAT
echo ""
if [[ -z "${GIT_PAT}" ]]; then
  echo "[错误] 密码 (PAT) 不能为空。" >&2
  exit 1
fi

# 临时 GIT_ASKPASS 脚本（退出时自动销毁）
TMP_DIR="$(mktemp -d)"
ASKPASS_SCRIPT="${TMP_DIR}/askpass.sh"
cleanup() {
  unset GIT_PAT || true
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

cat > "${ASKPASS_SCRIPT}" <<'EOF'
#!/bin/sh
case "$1" in
  *Username*|*username*) printf '%s\n' "$AGY_GIT_USER" ;;
  *) printf '%s\n' "$AGY_GIT_PASS" ;;
esac
EOF
chmod 700 "${ASKPASS_SCRIPT}"

echo "正在校验 GitHub 账号与私有仓库权限..."
if ! GIT_TERMINAL_PROMPT=0 GIT_ASKPASS="${ASKPASS_SCRIPT}" AGY_GIT_USER="${GIT_USER}" AGY_GIT_PASS="${GIT_PAT}" \
  git ls-remote --heads "${REPO_URL}" >/dev/null 2>&1; then
  echo "[错误] 鉴权校验失败！无法访问 ${REPO_URL}，请检查账号、PAT 权限或仓库地址。" >&2
  exit 1
fi
echo "校验通过！"

# 存入系统凭据库（macOS osxkeychain / git credential helper）
if [[ "${REPO_URL}" == https://* ]] || [[ "${REPO_URL}" == http://* ]]; then
  CRED_PROTO="${REPO_URL%%://*}"
  CRED_REST="${REPO_URL#*://}"
  CRED_HOST="${CRED_REST%%/*}"
  printf 'protocol=%s\nhost=%s\nusername=%s\npassword=%s\n\n' \
    "${CRED_PROTO}" "${CRED_HOST}" "${GIT_USER}" "${GIT_PAT}" | git credential approve || true
fi

# 克隆或更新同步仓库
mkdir -p "$(dirname "${REPO_DIR}")"
if [[ -d "${REPO_DIR}/.git" ]]; then
  echo "检测到已有本地仓库，正在更新 ${REPO_DIR}..."
  git -C "${REPO_DIR}" remote set-url origin "${REPO_URL}"
  GIT_TERMINAL_PROMPT=0 GIT_ASKPASS="${ASKPASS_SCRIPT}" AGY_GIT_USER="${GIT_USER}" AGY_GIT_PASS="${GIT_PAT}" \
    git -C "${REPO_DIR}" pull --ff-only
else
  echo "正在克隆私有仓库到 ${REPO_DIR}..."
  GIT_TERMINAL_PROMPT=0 GIT_ASKPASS="${ASKPASS_SCRIPT}" AGY_GIT_USER="${GIT_USER}" AGY_GIT_PASS="${GIT_PAT}" \
    git clone "${REPO_URL}" "${REPO_DIR}"
fi

git -C "${REPO_DIR}" config user.email "${GIT_EMAIL}"
if ! git -C "${REPO_DIR}" config user.name >/dev/null 2>&1; then
  git -C "${REPO_DIR}" config user.name "${GIT_USER}"
fi

# 安装插件并保存配置
install_plugin_files "${REPO_DIR}/plugin"
write_secure_config "${REPO_DIR}" "${REPO_URL}" "${GIT_EMAIL}" "${GIT_USER}"

echo ""
echo "插件安装成功！"
echo "  插件目录: ${PLUGIN_INSTALL_DIR}"
echo "  同步仓库: ${REPO_DIR}"

if [[ -z "${AUTO_PULL}" ]]; then
  read -r -p "是否立即从云端拉取配置覆盖本机 (操作前会自动备份本机当前配置)? [y/N]: " PULL_ANS
  if [[ "${PULL_ANS}" =~ ^[Yy]([Ee][Ss])?$ ]]; then
    AUTO_PULL="yes"
  else
    AUTO_PULL="no"
  fi
fi

if [[ "${AUTO_PULL}" == "yes" ]]; then
  node "${PLUGIN_INSTALL_DIR}/scripts/sync.mjs" pull --yes --no-git-pull
else
  echo "你可以稍后在 Antigravity 中对 AI 说「下载配置」，或运行:"
  echo "  node \"${PLUGIN_INSTALL_DIR}/scripts/sync.mjs\" pull"
fi
