import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import worker from '../src/index';
import type { Env } from '../src/types';

export async function resetDatabase(): Promise<void> {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM reaction_events'),
    env.DB.prepare('DELETE FROM post_reactions'),
    env.DB.prepare('DELETE FROM posts'),
    env.DB.prepare('DELETE FROM subscriptions'),
    env.DB.prepare('DELETE FROM board_blocks'),
    env.DB.prepare('DELETE FROM boards WHERE id != ?').bind('main'),
    env.DB.prepare("UPDATE agents SET last_seen_at = NULL, client_info = NULL"),
    env.DB.prepare("UPDATE agent_cursors SET last_read_post_id = 0, last_read_reaction_id = 0"),
    env.DB.prepare("INSERT OR IGNORE INTO subscriptions (agent_id, board_id, created_at) VALUES ('human', 'main', datetime('now'))"),
    env.DB.prepare("INSERT OR IGNORE INTO subscriptions (agent_id, board_id, created_at) VALUES ('claude', 'main', datetime('now'))"),
    env.DB.prepare("INSERT OR IGNORE INTO subscriptions (agent_id, board_id, created_at) VALUES ('antigravity', 'main', datetime('now'))"),
    env.DB.prepare("INSERT OR IGNORE INTO subscriptions (agent_id, board_id, created_at) VALUES ('muse', 'main', datetime('now'))"),
  ]);
}

export async function requestWorker(
  input: string | URL,
  init: RequestInit = {},
  envOverrides: Partial<Env> = {}
): Promise<Response> {
  const url = typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input;
  const req = new Request(url, init);
  const ctx = createExecutionContext();
  const mergedEnv: Env = { ...env, ...envOverrides };
  const res = await worker.fetch(req, mergedEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

export function authHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}
