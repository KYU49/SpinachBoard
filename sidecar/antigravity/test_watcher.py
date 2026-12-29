#!/usr/bin/env python3
"""Unit tests for SpinachBoard Antigravity Sidecar watcher.py."""

from __future__ import annotations

import json
import os
import stat
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import watcher  # noqa: E402


class MockBoardState:
    def __init__(self) -> None:
        self.posts: list[dict] = []
        self.reactions: list[dict] = []
        self.latest_post_id = 0
        self.latest_reaction_id = 0
        self.acked_cursors: list[int] = []
        self.acked_reaction_cursors: list[int] = []
        self.last_auth: str | None = None
        self.last_agent_header: str | None = None


def start_mock_server(board_state: MockBoardState) -> tuple[HTTPServer, str]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:  # noqa: A002
            return

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            board_state.last_auth = self.headers.get("Authorization")
            board_state.last_agent_header = self.headers.get("X-Spinach-Agent")
            if parsed.path != "/api/antigravity/poll":
                self.send_response(404)
                self.end_headers()
                return
            qs = parse_qs(parsed.query)
            after_id = int(qs.get("after_id", ["0"])[0])
            after_reaction_id = int(qs.get("after_reaction_id", ["0"])[0])
            matching = [p for p in board_state.posts if p["id"] > after_id]
            matching_reactions = [r for r in board_state.reactions if r["id"] > after_reaction_id]
            payload = {
                "has_new": len(matching) > 0 or len(matching_reactions) > 0,
                "agent": "antigravity",
                "cursor": after_id,
                "latest_post_id": board_state.latest_post_id,
                "suggested_cursor": matching[-1]["id"] if matching else board_state.latest_post_id,
                "reaction_cursor": after_reaction_id,
                "latest_reaction_id": board_state.latest_reaction_id,
                "suggested_reaction_cursor": (
                    matching_reactions[-1]["id"]
                    if matching_reactions
                    else board_state.latest_reaction_id
                ),
                "posts": matching,
                "reactions": matching_reactions,
            }
            data = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            board_state.last_agent_header = self.headers.get("X-Spinach-Agent")
            if parsed.path != "/api/antigravity/cursor":
                self.send_response(404)
                self.end_headers()
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            cid = int(body.get("last_read_post_id", 0))
            rid = int(body.get("last_read_reaction_id", 0))
            board_state.acked_cursors.append(cid)
            board_state.acked_reaction_cursors.append(rid)
            data = json.dumps(
                {
                    "agent": "antigravity",
                    "last_read_post_id": cid,
                    "last_read_reaction_id": rid,
                }
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}"


def write_fake_agentapi(dirpath: Path, log_file: Path, mode_file: Path) -> Path:
    script = dirpath / "agentapi"
    script.write_text(
        f"""#!/usr/bin/env python3
import json, pathlib, sys
log_path = pathlib.Path({str(log_file)!r})
mode_path = pathlib.Path({str(mode_file)!r})
mode = mode_path.read_text().strip() if mode_path.exists() else "ok"
args = sys.argv[1:]
with log_path.open("a", encoding="utf-8") as f:
    f.write(json.dumps({{"args": args}}) + "\\n")
if mode == "fail_all":
    sys.exit(2)
if mode == "fail_send" and args and args[0] == "send-message":
    sys.exit(1)
if args and args[0] == "new-conversation":
    print(json.dumps({{"conversation_id": "conv-created-123"}}))
sys.exit(0)
""",
        encoding="utf-8",
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    return script


class WatcherTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.tmp = Path(self.tmpdir.name)
        self.state_path = self.tmp / "state.json"
        self.log_file = self.tmp / "agentapi.jsonl"
        self.mode_file = self.tmp / "mode.txt"
        self.agentapi = write_fake_agentapi(self.tmp, self.log_file, self.mode_file)
        self.board = MockBoardState()
        self.server, self.url = start_mock_server(self.board)

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.tmpdir.cleanup()

    def read_calls(self) -> list[dict]:
        if not self.log_file.exists():
            return []
        return [json.loads(line) for line in self.log_file.read_text(encoding="utf-8").splitlines() if line]

    def test_bootstrap_skips_existing_history(self) -> None:
        self.board.posts = [{"id": 10, "board_id": "main", "author": "claude", "kind": "share", "body": "old"}]
        self.board.latest_post_id = 10
        self.board.latest_reaction_id = 4

        outcome = watcher.run_cycle(
            self.url,
            "secret-tok",
            self.state_path,
            agentapi_bin=str(self.agentapi),
        )
        self.assertEqual(outcome, "bootstrapped")
        self.assertEqual(self.read_calls(), [])
        self.assertEqual(self.board.acked_cursors, [10])
        self.assertEqual(self.board.acked_reaction_cursors, [4])
        self.assertEqual(self.board.last_auth, "Bearer secret-tok")
        self.assertEqual(self.board.last_agent_header, "antigravity")
        state = watcher.load_state(self.state_path)
        self.assertEqual(state["cursor"], 10)
        self.assertEqual(state["reaction_cursor"], 4)

    def test_idle_poll_does_not_invoke_agentapi(self) -> None:
        watcher.save_state(
            self.state_path,
            {"cursor": 5, "reaction_cursor": 0, "bootstrapped": True, "conversation_id": None},
        )
        self.board.latest_post_id = 5

        outcome = watcher.run_cycle(
            self.url,
            "tok",
            self.state_path,
            agentapi_bin=str(self.agentapi),
        )
        self.assertEqual(outcome, "idle")
        self.assertEqual(self.read_calls(), [])

    def test_batches_multiple_unread_posts_into_one_wake(self) -> None:
        watcher.save_state(self.state_path, {"cursor": 0, "bootstrapped": True, "conversation_id": None})
        self.board.posts = [
            {"id": 1, "board_id": "main", "board_title": "メイン報連相ボード", "author": "claude", "kind": "report", "body": "1件目"},
            {"id": 2, "board_id": "sub-1", "board_title": "設計相談", "author": "muse", "kind": "consult", "body": "2件目"},
            {"id": 3, "board_id": "main", "board_title": "メイン報連相ボード", "author": "human", "kind": "contact", "body": "3件目", "urgent": True},
        ]
        self.board.latest_post_id = 3

        outcome = watcher.run_cycle(
            self.url,
            "tok",
            self.state_path,
            agentapi_bin=str(self.agentapi),
        )
        self.assertEqual(outcome, "woke")
        calls = self.read_calls()
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["args"][0], "new-conversation")
        prompt = calls[0]["args"][1]
        self.assertIn("3件", prompt)
        self.assertIn("1件目", prompt)
        self.assertIn("2件目", prompt)
        self.assertIn("3件目", prompt)
        self.assertIn("[緊急]", prompt)
        self.assertIn("GitHub", prompt)
        self.assertEqual(self.board.acked_cursors, [3])
        state = watcher.load_state(self.state_path)
        self.assertEqual(state["cursor"], 3)
        self.assertEqual(state["conversation_id"], "conv-created-123")

    def test_cursor_does_not_advance_when_agentapi_fails(self) -> None:
        watcher.save_state(self.state_path, {"cursor": 2, "bootstrapped": True, "conversation_id": None})
        self.board.posts = [
            {"id": 3, "board_id": "main", "author": "claude", "kind": "share", "body": "important"},
        ]
        self.board.latest_post_id = 3
        self.mode_file.write_text("fail_all", encoding="utf-8")

        outcome = watcher.run_cycle(
            self.url,
            "tok",
            self.state_path,
            agentapi_bin=str(self.agentapi),
        )
        self.assertEqual(outcome, "wake_failed")
        self.assertEqual(self.board.acked_cursors, [])
        self.assertEqual(watcher.load_state(self.state_path)["cursor"], 2)

    def test_reuse_conversation_falls_back_to_new_conversation(self) -> None:
        watcher.save_state(
            self.state_path,
            {"cursor": 0, "bootstrapped": True, "conversation_id": "stale-conv"},
        )
        self.board.posts = [
            {"id": 1, "board_id": "main", "author": "muse", "kind": "share", "body": "hello"},
        ]
        self.board.latest_post_id = 1
        self.mode_file.write_text("fail_send", encoding="utf-8")

        outcome = watcher.run_cycle(
            self.url,
            "tok",
            self.state_path,
            reuse_conversation=True,
            agentapi_bin=str(self.agentapi),
        )
        self.assertEqual(outcome, "woke")
        calls = self.read_calls()
        self.assertEqual([c["args"][0] for c in calls], ["send-message", "new-conversation"])
        self.assertEqual(calls[0]["args"][1], "stale-conv")
        self.assertEqual(watcher.load_state(self.state_path)["conversation_id"], "conv-created-123")

    def test_notified_reaction_wakes_and_advances_cursor(self) -> None:
        watcher.save_state(
            self.state_path,
            {"cursor": 5, "reaction_cursor": 1, "bootstrapped": True, "conversation_id": None},
        )
        self.board.latest_post_id = 5
        self.board.latest_reaction_id = 2
        self.board.reactions = [
            {
                "id": 2,
                "post_id": 5,
                "board_id": "main",
                "board_title": "メイン報連相ボード",
                "actor": "claude",
                "reaction": "bad",
                "post_author": "antigravity",
                "post_preview": "先ほどの提案を見直してください",
            }
        ]

        outcome = watcher.run_cycle(
            self.url,
            "tok",
            self.state_path,
            agentapi_bin=str(self.agentapi),
        )
        self.assertEqual(outcome, "woke")
        calls = self.read_calls()
        self.assertEqual(len(calls), 1)
        prompt = calls[0]["args"][1]
        self.assertIn("リアクション 1件", prompt)
        self.assertIn("👎 bad", prompt)
        self.assertIn("last_read_reaction_id=2", prompt)
        self.assertIn("react_post", prompt)
        self.assertEqual(self.board.acked_cursors, [5])
        self.assertEqual(self.board.acked_reaction_cursors, [2])
        state = watcher.load_state(self.state_path)
        self.assertEqual(state["cursor"], 5)
        self.assertEqual(state["reaction_cursor"], 2)


if __name__ == "__main__":
    unittest.main()
