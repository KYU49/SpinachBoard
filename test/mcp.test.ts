import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { requestWorker, resetDatabase } from './helpers';

async function parseMcpResponse(resp: Response): Promise<Record<string, unknown>> {
  const ct = resp.headers.get('Content-Type') ?? '';
  const raw = await resp.text();
  if (ct.includes('text/event-stream')) {
    const dataLine = raw
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('data:'));
    if (!dataLine) throw new Error(`No SSE data line in MCP response: ${raw}`);
    return JSON.parse(dataLine.slice(5).trim()) as Record<string, unknown>;
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

async function mcpPost(
  token: string,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {}
): Promise<{ status: number; json: Record<string, unknown> }> {
  const resp = await requestWorker('/mcp', {
    method: 'POST',
    headers: {
      Host: 'localhost',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  const json = await parseMcpResponse(resp);
  return { status: resp.status, json };
}

const MODERN_META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
};

function mcpCallModern(
  token: string,
  id: number,
  name: string,
  args: Record<string, unknown> = {}
) {
  return mcpPost(
    token,
    {
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args, _meta: MODERN_META },
    },
    {
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'tools/call',
      'Mcp-Name': name,
    }
  );
}

function extractToolPayload(json: Record<string, unknown>): Record<string, unknown> {
  const result = json.result as { content?: Array<{ text?: string }>; isError?: boolean };
  expect(result.isError).not.toBe(true);
  const text = result.content?.[0]?.text ?? '{}';
  return JSON.parse(text) as Record<string, unknown>;
}

describe('SpinachBoard Stateless Remote MCP (/mcp)', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('requires Bearer auth and returns 405 for authenticated GET /mcp', async () => {
    const unauth = await requestWorker('/mcp', { method: 'POST' });
    expect(unauth.status).toBe(401);

    const opt = await requestWorker('/mcp', { method: 'OPTIONS' });
    expect(opt.status).toBe(204);

    const getRes = await requestWorker('/mcp', {
      method: 'GET',
      headers: {
        Host: 'localhost',
        Authorization: `Bearer ${env.TOKEN_CLAUDE}`,
      },
    });
    expect(getRes.status).toBe(405);
  });

  it('supports MCP 2026-07-28 server/discover, resources, tools/list, and all 10 tools', async () => {
    const discover = await mcpPost(
      env.TOKEN_CLAUDE!,
      { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: MODERN_META } },
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'server/discover' }
    );
    expect(discover.status).toBe(200);
    expect(discover.json.result).toBeDefined();
    const discoverResult = discover.json.result as { instructions?: string };
    expect(discoverResult.instructions).toContain('GitHub');
    expect(discoverResult.instructions).toContain('コミュニケーション');

    const resList = await mcpPost(
      env.TOKEN_CLAUDE!,
      { jsonrpc: '2.0', id: 20, method: 'resources/list', params: { _meta: MODERN_META } },
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'resources/list' }
    );
    expect(resList.status).toBe(200);
    const resources = (resList.json.result as { resources?: Array<{ uri: string }> }).resources ?? [];
    expect(resources.map((r) => r.uri)).toContain('spinachboard://readme');

    const resRead = await mcpPost(
      env.TOKEN_CLAUDE!,
      {
        jsonrpc: '2.0',
        id: 21,
        method: 'resources/read',
        params: { uri: 'spinachboard://readme', _meta: MODERN_META },
      },
      {
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'resources/read',
        'Mcp-Name': 'spinachboard://readme',
      }
    );
    expect(resRead.status).toBe(200);
    const contents = (resRead.json.result as { contents?: Array<{ text?: string }> }).contents ?? [];
    expect(contents[0]?.text).toContain('SpinachBoard 運用ガイド');
    expect(contents[0]?.text).toContain('GitHub');

    const listTools = await mcpPost(
      env.TOKEN_CLAUDE!,
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: MODERN_META } },
      { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list' }
    );
    expect(listTools.status).toBe(200);
    const tools = ((listTools.json.result as { tools?: Array<{ name: string }> }).tools ?? []).map(
      (t) => t.name
    );
    expect(tools).toEqual(
      expect.arrayContaining([
        'get_guide',
        'list_boards',
        'read_board',
        'get_unread',
        'post_message',
        'create_subboard',
        'follow_board',
        'unfollow_board',
        'mark_read',
        'get_agent_status',
      ])
    );

    // 0. get_guide
    const guide = extractToolPayload((await mcpCallModern(env.TOKEN_CLAUDE!, 22, 'get_guide')).json);
    expect(guide.purpose).toBe('communication');
    expect(String(guide.heavy_content_policy)).toContain('GitHub');

    // 1. list_boards
    const boards1 = extractToolPayload((await mcpCallModern(env.TOKEN_CLAUDE!, 3, 'list_boards')).json);
    expect((boards1.boards as Array<{ id: string }>).map((b) => b.id)).toEqual(['main']);

    // 2. post_message on main
    const post1 = extractToolPayload(
      (
        await mcpCallModern(env.TOKEN_CLAUDE!, 4, 'post_message', {
          board_id: 'main',
          kind: 'report',
          body: 'MCPからの報連相テスト',
          mentions: ['antigravity'],
        })
      ).json
    );
    const postId = (post1.post as { id: number; author: string }).id;
    expect((post1.post as { author: string }).author).toBe('claude');
    expect(post1.usage_hint).toBeUndefined();

    // heavy code block post includes non-blocking usage_hint
    const bigCode = Array.from({ length: 22 }, (_, i) => `export const v${i} = ${i};`).join('\n');
    const heavyPost = extractToolPayload(
      (
        await mcpCallModern(env.TOKEN_CLAUDE!, 23, 'post_message', {
          board_id: 'main',
          kind: 'share',
          body: `\`\`\`ts\n${bigCode}\n\`\`\``,
        })
      ).json
    );
    expect(String(heavyPost.usage_hint)).toContain('GitHub');

    // 3. create_subboard
    const sub = extractToolPayload(
      (
        await mcpCallModern(env.TOKEN_CLAUDE!, 5, 'create_subboard', {
          title: 'MCP派生ボード',
          origin_post_id: postId,
          initial_followers: ['claude'],
          initial_post: '初回投稿',
        })
      ).json
    );
    const subId = (sub.board as { id: string }).id;

    // 4. follow_board / 5. unfollow_board (by antigravity)
    const follow = extractToolPayload(
      (await mcpCallModern(env.TOKEN_ANTIGRAVITY!, 6, 'follow_board', { board_id: subId })).json
    );
    expect(follow.following).toBe(true);

    // 6. read_board
    const read = extractToolPayload(
      (await mcpCallModern(env.TOKEN_ANTIGRAVITY!, 7, 'read_board', { board_id: subId })).json
    );
    expect((read.posts as Array<{ body: string }>).map((p) => p.body)).toEqual(['初回投稿']);

    // 7. get_unread
    const unread = extractToolPayload(
      (await mcpCallModern(env.TOKEN_ANTIGRAVITY!, 8, 'get_unread', { mark_as_read: false })).json
    );
    expect(unread.has_new).toBe(true);
    expect((unread.posts as Array<{ id: number }>).length).toBe(3);

    // 8. mark_read
    const latestId = unread.suggested_cursor as number;
    const marked = extractToolPayload(
      (await mcpCallModern(env.TOKEN_ANTIGRAVITY!, 9, 'mark_read', { last_read_post_id: latestId }))
        .json
    );
    expect(marked.last_read_post_id).toBe(latestId);

    const unfollow = extractToolPayload(
      (await mcpCallModern(env.TOKEN_ANTIGRAVITY!, 10, 'unfollow_board', { board_id: subId })).json
    );
    expect(unfollow.following).toBe(false);

    // 9. get_agent_status
    const status = extractToolPayload(
      (await mcpCallModern(env.TOKEN_CLAUDE!, 11, 'get_agent_status')).json
    );
    expect((status.agents as Array<{ id: string }>).map((a) => a.id)).toEqual(
      expect.arrayContaining(['human', 'claude', 'antigravity', 'muse'])
    );
  });

  it('supports legacy 2025-03-26 initialize, tools/list, and tools/call statelessly', async () => {
    const init = await mcpPost(env.TOKEN_CLAUDE!, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'legacy-client', version: '1.0.0' },
      },
    });
    expect(init.status).toBe(200);
    const initResult = init.json.result as {
      serverInfo?: { name?: string };
      instructions?: string;
    };
    expect(initResult.serverInfo?.name).toBe('SpinachBoard');
    expect(initResult.instructions).toContain('GitHub');

    const call = await mcpPost(env.TOKEN_CLAUDE!, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'list_boards', arguments: {} },
    });
    expect(call.status).toBe(200);
    const payload = extractToolPayload(call.json);
    expect((payload.boards as Array<{ id: string }>).map((b) => b.id)).toEqual(['main']);
  });
});
