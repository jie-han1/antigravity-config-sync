#!/usr/bin/python3
"""Stop hook verifying that top-level Antigravity conversations have a Simplified Chinese title."""

import json
import os
import re
import sys
import urllib.request

CJK_RE = re.compile(r"[\u4e00-\u9fff]")


def emit(obj: dict) -> int:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))
    sys.stdout.flush()
    return 0


def main() -> int:
    try:
        raw = sys.stdin.read()
        data = json.loads(raw) if raw.strip() else {}
    except Exception:
        return emit({})

    if not isinstance(data, dict):
        return emit({})

    if data.get("terminationReason") != "NO_TOOL_CALL":
        return emit({})

    if bool(data.get("continuationActive")):
        return emit({})

    conv_id = (data.get("conversationId") or "").strip()
    if not conv_id:
        return emit({})

    artifact_dir = (data.get("artifactDirectoryPath") or "").strip()
    scratch_dir = os.path.join(artifact_dir, "scratch") if artifact_dir else ""
    done_marker = os.path.join(scratch_dir, ".zh_title_done") if scratch_dir else ""

    if done_marker and os.path.exists(done_marker):
        return emit({})

    addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip()
    token = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "").strip()
    api_reachable = False

    if addr and token:
        try:
            url = f"http://{addr}/product.v1.ConversationService/GetConversation"
            req_body = json.dumps({"conversationId": conv_id}).encode("utf-8")
            req = urllib.request.Request(
                url,
                data=req_body,
                headers={
                    "Content-Type": "application/json",
                    "Connect-Protocol-Version": "1",
                    "x-antigravity-csrf-token": token,
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=2) as resp:
                resp_data = json.loads(resp.read().decode("utf-8"))
            api_reachable = True
            conv = resp_data.get("conversation", resp_data) if isinstance(resp_data, dict) else {}
            if (conv.get("metadata") or {}).get("parentConversationId"):
                return emit({})
            existing = ((conv.get("annotations") or {}).get("title") or "").strip()
            if existing and CJK_RE.search(existing):
                if done_marker:
                    try:
                        os.makedirs(scratch_dir, exist_ok=True)
                        with open(done_marker, "w", encoding="utf-8") as f:
                            f.write(existing)
                    except OSError:
                        pass
                return emit({})
        except Exception:
            return emit({})

    if not scratch_dir:
        return emit({})

    state_file = os.path.join(scratch_dir, ".zh_title_hook_state.json")
    prompts = 0
    try:
        if os.path.exists(state_file):
            with open(state_file, "r", encoding="utf-8") as f:
                state = json.load(f)
                if isinstance(state, dict):
                    prompts = int(state.get("prompts", 0))
    except Exception:
        prompts = 0

    max_attempts = 2 if api_reachable else 1
    if prompts >= max_attempts:
        return emit({})

    try:
        os.makedirs(scratch_dir, exist_ok=True)
        with open(state_file, "w", encoding="utf-8") as f:
            json.dump({"prompts": prompts + 1}, f)
    except OSError:
        return emit({})

    return emit(
        {
            "decision": "continue",
            "reason": (
                "检测到当前对话尚未设置简体中文标题（annotations.title 为空或不含中文）。"
                "请立即使用 run_command（设置 BypassSandbox: true）运行 "
                "`{{AGY_HOME}}/.local/bin/set-conversation-title \"<6到20字简体中文摘要标题>\"` "
                "设置当前对话标题，设置完成后简短结束本轮回复即可。"
            ),
        }
    )


if __name__ == "__main__":
    sys.exit(main())
