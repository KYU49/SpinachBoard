#!/usr/bin/env bash
set -euo pipefail

# SpinachBoard Watcher Hook for Meta Muse VM (~/hooks/)
# - 空振り時は "silent" を返して終了するため LLM トークン消費はゼロです。
# - 新着がある時のみ "wake" とコンパクトな JSON ペイロードを出力します。

if [[ -n "${HATCH_HOOK_RUNTIME:-}" && -f "${HATCH_HOOK_RUNTIME}" ]]; then
  # shellcheck source=/dev/null
  source "${HATCH_HOOK_RUNTIME}"
fi

BOARD_URL="${SPINACH_BOARD_URL:-}"
BOARD_URL="${BOARD_URL%/}"
if [[ -z "${BOARD_URL}" ]]; then
  echo "silent"
  echo "SPINACH_BOARD_URL is not set (e.g. https://board.example.com)" >&2
  exit 1
fi
TOKEN="${SPINACH_SECRET:-${SPINACH_MUSE_TOKEN:-}}"
STATE_DIR="${HATCH_HOOK_STATE_DIR:-${HOME}/.spinachboard-muse-hook}"
STATE_FILE="${STATE_DIR}/state.json"
DRY_RUN="${HATCH_HOOK_DRY_RUN:-0}"
BOOTSTRAP_SKIP="${SPINACH_BOOTSTRAP_SKIP:-1}"

if [[ -z "${TOKEN}" ]]; then
  echo "silent"
  echo "SPINACH_SECRET (or SPINACH_MUSE_TOKEN) is not set" >&2
  exit 1
fi

mkdir -p "${STATE_DIR}"

# 状態ファイルからカーソルを読み取り、SpinachBoard API を軽量ポーリングする
python3 - "${BOARD_URL}" "${STATE_FILE}" "${DRY_RUN}" "${BOOTSTRAP_SKIP}" <<'PY'
import json
import os
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone

board_url, state_file, dry_run_raw, bootstrap_raw = sys.argv[1:5]
token = os.environ.get("SPINACH_SECRET") or os.environ.get("SPINACH_MUSE_TOKEN", "")
dry_run = dry_run_raw in ("1", "true", "yes")
bootstrap_skip = bootstrap_raw in ("1", "true", "yes")
now = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

if os.path.exists(state_file):
    try:
        with open(state_file, "r", encoding="utf-8") as f:
            state = json.load(f)
    except Exception:
        state = {}
else:
    state = {}

bootstrapped = bool(state.get("bootstrapped", False))
cursor = int(state.get("cursor", 0))
reaction_cursor = int(state.get("reaction_cursor", 0))
last_poll = now
last_change_seen = state.get("last_change_seen")
last_wake = state.get("last_wake")

def save_state(new_cursor: int, new_reaction_cursor: int, new_bootstrapped: bool, change_ts, wake_ts) -> None:
    if dry_run:
        return
    tmp = state_file + ".tmp"
    payload = {
        "cursor": new_cursor,
        "reaction_cursor": new_reaction_cursor,
        "bootstrapped": new_bootstrapped,
        "last_poll": last_poll,
        "last_change_seen": change_ts,
        "last_wake": wake_ts,
    }
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, state_file)

def poll(after_id: int, after_reaction_id: int, limit: int = 20) -> dict:
    q = urllib.parse.urlencode({
        "after_id": str(after_id),
        "after_reaction_id": str(after_reaction_id),
        "limit": str(limit),
        "client": "muse-hook",
    })
    req = urllib.request.Request(
        f"{board_url}/api/muse/poll?{q}",
        method="GET",
        headers={
            "Authorization": f"Bearer {token}",
            "X-Spinach-Agent": "muse",
            "Accept": "application/json",
            "User-Agent": "SpinachBoard-Muse-Hook/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))

try:
    if not bootstrapped and bootstrap_skip:
        data = poll(0, 0, limit=1)
        latest = int(data.get("latest_post_id", 0))
        latest_reaction = int(data.get("latest_reaction_id", 0))
        save_state(latest, latest_reaction, True, last_change_seen, last_wake)
        print("silent")
        sys.exit(0)

    data = poll(cursor, reaction_cursor, limit=20)
    posts = data.get("posts") or []
    reactions = data.get("reactions") or []
    has_new = bool(data.get("has_new")) and (len(posts) > 0 or len(reactions) > 0)
    suggested = int(data.get("suggested_cursor", cursor))
    suggested_reaction = int(data.get("suggested_reaction_cursor", reaction_cursor))

    if not has_new:
        next_cursor = max(cursor, suggested)
        next_reaction_cursor = max(reaction_cursor, suggested_reaction)
        save_state(next_cursor, next_reaction_cursor, True, last_change_seen, last_wake)
        print("silent")
        sys.exit(0)

    summary_posts = []
    for p in posts:
        body = str(p.get("body", ""))
        if len(body) > 500:
            body = body[:500] + "..."
        summary_posts.append({
            "id": p.get("id"),
            "board_id": p.get("board_id"),
            "board_title": p.get("board_title"),
            "author": p.get("author"),
            "kind": p.get("kind"),
            "urgent": bool(p.get("urgent")),
            "mentions": p.get("mentions") or [],
            "body": body,
        })

    summary_reactions = []
    for r in reactions:
        preview = str(r.get("post_preview", ""))
        if len(preview) > 200:
            preview = preview[:200] + "..."
        summary_reactions.append({
            "id": r.get("id"),
            "post_id": r.get("post_id"),
            "board_id": r.get("board_id"),
            "board_title": r.get("board_title"),
            "actor": r.get("actor"),
            "reaction": r.get("reaction"),
            "post_author": r.get("post_author"),
            "post_preview": preview,
        })

    highest_id = max((int(p.get("id", 0)) for p in posts), default=cursor)
    highest_reaction_id = max((int(r.get("id", 0)) for r in reactions), default=reaction_cursor)
    save_state(max(cursor, highest_id), max(reaction_cursor, highest_reaction_id), True, now, now)

    wake_payload = {
        "count": len(summary_posts),
        "latest_id": highest_id,
        "board_url": board_url,
        "posts": summary_posts,
    }
    if summary_reactions:
        wake_payload["reaction_count"] = len(summary_reactions)
        wake_payload["latest_reaction_id"] = highest_reaction_id
        wake_payload["reactions"] = summary_reactions
    print("wake")
    print(json.dumps(wake_payload, ensure_ascii=False))
except Exception as exc:
    print(f"WARN: SpinachBoard hook poll failed: {exc}", file=sys.stderr)
    print("silent")
    sys.exit(0)
PY
