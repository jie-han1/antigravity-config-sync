#!/usr/bin/env bash
set -euo pipefail

# 解析当前插件根目录
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

# 候选 Node 二进制收集（优先选择 Node >= 18，避免 macOS 旧版 /usr/local/bin/node 缺少 fetch）
CANDIDATES=()

if [[ -n "$(command -v node 2>/dev/null || true)" ]]; then
  CANDIDATES+=("$(command -v node)")
fi

if [[ -d "${HOME}/.nvm/versions/node" ]]; then
  while IFS= read -r ver; do
    if [[ -x "${HOME}/.nvm/versions/node/${ver}/bin/node" ]]; then
      CANDIDATES+=("${HOME}/.nvm/versions/node/${ver}/bin/node")
    fi
  done < <(ls -1 "${HOME}/.nvm/versions/node" 2>/dev/null | sort -Vr)
fi

CANDIDATES+=(
  "/opt/homebrew/bin/node"
  "/usr/local/bin/node"
)

NODE_BIN=""
for candidate in "${CANDIDATES[@]}"; do
  if [[ -n "${candidate}" && -x "${candidate}" ]]; then
    MAJOR="$("${candidate}" -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
    if [[ "${MAJOR}" -ge 18 ]] 2>/dev/null; then
      NODE_BIN="${candidate}"
      break
    fi
  fi
done

if [[ -z "${NODE_BIN}" ]]; then
  echo "[teambition-plan-hub] 未找到版本 >= 18 的 Node.js，请检查环境。" >&2
  exit 1
fi

export PATH="$(dirname "${NODE_BIN}"):${PATH:-/usr/bin:/bin}"
exec "${NODE_BIN}" "${PLUGIN_ROOT}/dist/server/index.js" "$@"
