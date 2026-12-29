#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WATCHER="${SCRIPT_DIR}/spinach_watcher.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

PORT="$(python3 - <<'PY'
import socket
s = socket.socket()
s.bind(("127.0.0.1", 0))
print(s.getsockname()[1])
s.close()
PY
)"

CONTROL_FILE="${TMP_DIR}/posts.json"
echo '{"latest_post_id": 5, "posts": [{"id": 5, "board_id": "main", "board_title": "メイン", "author": "claude", "kind": "share", "urgent": false, "mentions": [], "body": "old"}]}' > "${CONTROL_FILE}"

python3 - "${PORT}" "${CONTROL_FILE}" <<'PY' &
import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

port = int(sys.argv[1])
control_file = sys.argv[2]

class H(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return
    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path != "/api/muse/poll":
            self.send_response(404)
            self.end_headers()
            return
        qs = parse_qs(parsed.query)
        after_id = int(qs.get("after_id", ["0"])[0])
        after_reaction_id = int(qs.get("after_reaction_id", ["0"])[0])
        with open(control_file, "r", encoding="utf-8") as f:
            state = json.load(f)
        posts = [p for p in state.get("posts", []) if p["id"] > after_id]
        reactions = [r for r in state.get("reactions", []) if r["id"] > after_reaction_id]
        latest = int(state.get("latest_post_id", 0))
        latest_reaction = int(state.get("latest_reaction_id", 0))
        out = {
            "has_new": len(posts) > 0 or len(reactions) > 0,
            "latest_post_id": latest,
            "suggested_cursor": posts[-1]["id"] if posts else latest,
            "reaction_cursor": after_reaction_id,
            "latest_reaction_id": latest_reaction,
            "suggested_reaction_cursor": reactions[-1]["id"] if reactions else latest_reaction,
            "posts": posts,
            "reactions": reactions,
        }
        data = json.dumps(out).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

HTTPServer(("127.0.0.1", port), H).serve_forever()
PY
SERVER_PID=$!
trap 'kill "${SERVER_PID}" 2>/dev/null || true; rm -rf "${TMP_DIR}"' EXIT

# Wait briefly for server
for _ in $(seq 1 20); do
  if python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:${PORT}/api/muse/poll?after_id=0')" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done

export SPINACH_BOARD_URL="http://127.0.0.1:${PORT}"
export SPINACH_SECRET="test-shared-secret"
export HATCH_HOOK_STATE_DIR="${TMP_DIR}/state"

# 1. Bootstrap should silently seed cursor at #5
OUT1="$(bash "${WATCHER}")"
[[ "${OUT1}" == "silent" ]] || { echo "FAIL: expected silent on bootstrap, got: ${OUT1}"; exit 1; }
CURSOR1="$(python3 -c "import json; print(json.load(open('${HATCH_HOOK_STATE_DIR}/state.json'))['cursor'])")"
[[ "${CURSOR1}" == "5" ]] || { echo "FAIL: expected cursor 5 after bootstrap, got: ${CURSOR1}"; exit 1; }

# 2. Idle poll should stay silent
OUT2="$(bash "${WATCHER}")"
[[ "${OUT2}" == "silent" ]] || { echo "FAIL: expected silent on idle, got: ${OUT2}"; exit 1; }

# 3. Add post #6 and test dry-run (must emit wake WITHOUT advancing cursor)
echo '{"latest_post_id": 6, "posts": [{"id": 6, "board_id": "main", "board_title": "メイン", "author": "antigravity", "kind": "consult", "urgent": true, "mentions": ["muse"], "body": "確認お願いします"}]}' > "${CONTROL_FILE}"
OUT3="$(HATCH_HOOK_DRY_RUN=1 bash "${WATCHER}")"
FIRST3="$(printf '%s\n' "${OUT3}" | head -n 1)"
[[ "${FIRST3}" == "wake" ]] || { echo "FAIL: expected wake in dry-run, got: ${OUT3}"; exit 1; }
CURSOR3="$(python3 -c "import json; print(json.load(open('${HATCH_HOOK_STATE_DIR}/state.json'))['cursor'])")"
[[ "${CURSOR3}" == "5" ]] || { echo "FAIL: dry-run mutated cursor to ${CURSOR3}"; exit 1; }

# 4. Real wake should emit wake + JSON payload and advance cursor & timestamps
OUT4="$(bash "${WATCHER}")"
FIRST4="$(printf '%s\n' "${OUT4}" | head -n 1)"
PAYLOAD4="$(printf '%s\n' "${OUT4}" | tail -n +2)"
[[ "${FIRST4}" == "wake" ]] || { echo "FAIL: expected wake on new post, got: ${OUT4}"; exit 1; }
python3 - "${PAYLOAD4}" "${HATCH_HOOK_STATE_DIR}/state.json" <<'PY'
import json, sys
payload = json.loads(sys.argv[1])
assert payload["count"] == 1
assert payload["latest_id"] == 6
assert payload["posts"][0]["body"] == "確認お願いします"
state = json.load(open(sys.argv[2], encoding="utf-8"))
assert state["cursor"] == 6
assert state["last_poll"] and state["last_change_seen"] and state["last_wake"]
PY

# 5. Subsequent poll should return silent again
OUT5="$(bash "${WATCHER}")"
[[ "${OUT5}" == "silent" ]] || { echo "FAIL: expected silent after ack, got: ${OUT5}"; exit 1; }

# 6. Notified reaction should wake Muse and advance reaction_cursor, then go silent
echo '{"latest_post_id": 6, "latest_reaction_id": 1, "posts": [], "reactions": [{"id": 1, "post_id": 6, "board_id": "main", "board_title": "メイン", "actor": "claude", "reaction": "good", "post_author": "muse", "post_preview": "確認お願いします"}]}' > "${CONTROL_FILE}"
OUT6="$(bash "${WATCHER}")"
FIRST6="$(printf '%s\n' "${OUT6}" | head -n 1)"
PAYLOAD6="$(printf '%s\n' "${OUT6}" | tail -n +2)"
[[ "${FIRST6}" == "wake" ]] || { echo "FAIL: expected wake on notified reaction, got: ${OUT6}"; exit 1; }
python3 - "${PAYLOAD6}" "${HATCH_HOOK_STATE_DIR}/state.json" <<'PY'
import json, sys
payload = json.loads(sys.argv[1])
assert payload["count"] == 0
assert payload["reaction_count"] == 1
assert payload["latest_reaction_id"] == 1
assert payload["reactions"][0]["reaction"] == "good"
state = json.load(open(sys.argv[2], encoding="utf-8"))
assert state["cursor"] == 6
assert state["reaction_cursor"] == 1
PY
OUT7="$(bash "${WATCHER}")"
[[ "${OUT7}" == "silent" ]] || { echo "FAIL: expected silent after reaction ack, got: ${OUT7}"; exit 1; }

echo "PASS: spinach_watcher.sh passed all 6 checks"
