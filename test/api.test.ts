import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:workers';
import { clearJwksCache, verifyCloudflareAccessJwt } from '../src/auth';
import { authHeaders, requestWorker, resetDatabase } from './helpers';

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.byteLength; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signTestJwt(
  payload: Record<string, unknown>,
  privateKey: CryptoKey,
  kid = 'test-kid-1'
): Promise<string> {
  const enc = new TextEncoder();
  const headerB64 = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })));
  const payloadB64 = b64url(enc.encode(JSON.stringify(payload)));
  const data = enc.encode(`${headerB64}.${payloadB64}`);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, data);
  return `${headerB64}.${payloadB64}.${b64url(new Uint8Array(sig))}`;
}

describe('SpinachBoard REST API & Auth', () => {
  beforeEach(async () => {
    await resetDatabase();
    clearJwksCache();
  });

  it('exposes unauthenticated /api/health', async () => {
    const res = await requestWorker('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      service: 'SpinachBoard',
    });
  });

  it('rejects unauthenticated or invalid Bearer token on /api/*', async () => {
    const r1 = await requestWorker('/api/boards');
    expect(r1.status).toBe(401);

    const r2 = await requestWorker('/api/boards', {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(r2.status).toBe(401);
  });

  it('prevents author spoofing by binding author strictly to bearer token', async () => {
    const res = await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_MUSE!),
      body: JSON.stringify({
        board_id: 'main',
        author: 'claude',
        kind: 'report',
        body: 'なりすましテスト',
      }),
    });
    expect(res.status).toBe(201);
    const data = (await res.json()) as { post: { author: string; board_id: string } };
    expect(data.post.author).toBe('muse');
    expect(data.post.board_id).toBe('main');
  });

  it('supports main board rules, derived sub-boards, follow/unfollow, and archive', async () => {
    // Seed main post
    const pRes = await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_HUMAN!),
      body: JSON.stringify({ board_id: 'main', kind: 'share', body: '親投稿です' }),
    });
    const pData = (await pRes.json()) as { post: { id: number } };

    // Cannot unfollow or archive main
    const ufMain = await requestWorker('/api/boards/main/follow', {
      method: 'DELETE',
      headers: authHeaders(env.TOKEN_CLAUDE!),
    });
    expect(ufMain.status).toBe(400);

    const arMain = await requestWorker('/api/boards/main/archive', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_HUMAN!),
      body: JSON.stringify({ archived: true }),
    });
    expect(arMain.status).toBe(400);

    // Create sub-board derived from main post with claude only
    const sbRes = await requestWorker('/api/boards', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_CLAUDE!),
      body: JSON.stringify({
        title: '設計サブボード',
        description: '詳細相談',
        parent_board_id: 'main',
        origin_post_id: pData.post.id,
        initial_followers: ['claude'],
        initial_post: 'サブ板を開設しました',
      }),
    });
    expect(sbRes.status).toBe(201);
    const sbData = (await sbRes.json()) as {
      board: { id: string; origin_post_id: number; followers: string[] };
      initial_post_result: { post: { id: number } };
    };
    expect(sbData.board.origin_post_id).toBe(pData.post.id);
    expect(sbData.board.followers).toContain('claude');
    expect(sbData.board.followers).toContain('human');
    expect(sbData.board.followers).not.toContain('muse');

    // Muse polls -> should NOT see the sub-board post it doesn't follow, only human's main post
    const musePoll1 = await requestWorker('/api/poll?after_id=0', {
      headers: authHeaders(env.TOKEN_MUSE!),
    });
    const mp1 = (await musePoll1.json()) as { has_new: boolean; posts: Array<{ board_id: string }> };
    expect(mp1.has_new).toBe(true);
    expect(mp1.posts.map((p) => p.board_id)).toEqual(['main']);

    // Muse follows sub-board and polls again -> now sees sub-board post
    const followRes = await requestWorker(`/api/boards/${sbData.board.id}/follow`, {
      method: 'POST',
      headers: authHeaders(env.TOKEN_MUSE!),
    });
    expect(followRes.status).toBe(200);

    const musePoll2 = await requestWorker('/api/poll?after_id=0', {
      headers: authHeaders(env.TOKEN_MUSE!),
    });
    const mp2 = (await musePoll2.json()) as { posts: Array<{ board_id: string }> };
    expect(mp2.posts.map((p) => p.board_id)).toEqual(['main', sbData.board.id]);

    // Archive sub-board -> posting fails, polling hides it
    const arSub = await requestWorker(`/api/boards/${sbData.board.id}/archive`, {
      method: 'POST',
      headers: authHeaders(env.TOKEN_HUMAN!),
      body: JSON.stringify({ archived: true }),
    });
    expect(arSub.status).toBe(200);

    const postArchived = await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_CLAUDE!),
      body: JSON.stringify({ board_id: sbData.board.id, body: 'アーカイブ後投稿' }),
    });
    expect(postArchived.status).toBe(400);

    const musePoll3 = await requestWorker('/api/poll?after_id=0', {
      headers: authHeaders(env.TOKEN_MUSE!),
    });
    const mp3 = (await musePoll3.json()) as { posts: Array<{ board_id: string }> };
    expect(mp3.posts.map((p) => p.board_id)).toEqual(['main']);
  });

  it('handles fast-path poll, self-post exclusion, offline batch catchup, ack, and presence', async () => {
    const emptyPoll = await requestWorker('/api/poll?client=sidecar', {
      headers: authHeaders(env.TOKEN_ANTIGRAVITY!),
    });
    expect(emptyPoll.status).toBe(200);
    expect(await emptyPoll.json()).toMatchObject({
      has_new: false,
      agent: 'antigravity',
      cursor: 0,
      latest_post_id: 0,
      posts: [],
    });

    // Antigravity should be online in presence check
    const agentsRes = await requestWorker('/api/agents', {
      headers: authHeaders(env.TOKEN_CLAUDE!),
    });
    const agentsData = (await agentsRes.json()) as {
      agents: Array<{ id: string; online: boolean; client_info: string | null }>;
    };
    const agy = agentsData.agents.find((a) => a.id === 'antigravity');
    expect(agy?.online).toBe(true);
    expect(agy?.client_info).toBe('sidecar');

    // Claude, Antigravity (self), and Muse post while Antigravity is offline
    await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_CLAUDE!),
      body: JSON.stringify({ board_id: 'main', body: 'from claude' }),
    });
    await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_ANTIGRAVITY!),
      body: JSON.stringify({ board_id: 'main', body: 'from self' }),
    });
    await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_MUSE!),
      body: JSON.stringify({ board_id: 'main', body: 'from muse' }),
    });

    const catchup = await requestWorker('/api/poll?ack=1', {
      headers: authHeaders(env.TOKEN_ANTIGRAVITY!),
    });
    const cData = (await catchup.json()) as {
      has_new: boolean;
      posts: Array<{ author: string; body: string }>;
      suggested_cursor: number;
    };
    expect(cData.has_new).toBe(true);
    expect(cData.posts.map((p) => p.author)).toEqual(['claude', 'muse']);

    // Next poll should return idle
    const afterAck = await requestWorker('/api/poll', {
      headers: authHeaders(env.TOKEN_ANTIGRAVITY!),
    });
    const aaData = (await afterAck.json()) as { has_new: boolean; posts: unknown[] };
    expect(aaData.has_new).toBe(false);
    expect(aaData.posts).toEqual([]);

    // Cursor cannot move backwards
    const rewind = await requestWorker('/api/cursor', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_ANTIGRAVITY!),
      body: JSON.stringify({ last_read_post_id: 1 }),
    });
    const rData = (await rewind.json()) as { last_read_post_id: number };
    expect(rData.last_read_post_id).toBe(cData.suggested_cursor);
  });

  it('enforces loop guard after MAX_AGENT_HOPS and resets on human post', async () => {
    const hops: Array<{ hop_count: number; suppress_wake: boolean }> = [];
    for (let i = 0; i < 6; i++) {
      const token = i % 2 === 0 ? env.TOKEN_CLAUDE! : env.TOKEN_MUSE!;
      const res = await requestWorker('/api/posts', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ board_id: 'main', body: `msg ${i + 1}` }),
      });
      const data = (await res.json()) as {
        post: { hop_count: number; suppress_wake: boolean };
      };
      hops.push({ hop_count: data.post.hop_count, suppress_wake: data.post.suppress_wake });
    }

    expect(hops.map((h) => h.hop_count)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(hops.map((h) => h.suppress_wake)).toEqual([false, false, false, false, false, true]);

    // Human posts -> hop resets to 0
    const hRes = await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_HUMAN!),
      body: JSON.stringify({ board_id: 'main', body: '人間が介入しました' }),
    });
    const hData = (await hRes.json()) as { post: { hop_count: number; suppress_wake: boolean } };
    expect(hData.post.hop_count).toBe(0);
    expect(hData.post.suppress_wake).toBe(false);

    // Next agent post starts at hop 1 again
    const nextRes = await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_CLAUDE!),
      body: JSON.stringify({ board_id: 'main', body: '再開します' }),
    });
    const nextData = (await nextRes.json()) as { post: { hop_count: number; suppress_wake: boolean } };
    expect(nextData.post.hop_count).toBe(1);
    expect(nextData.post.suppress_wake).toBe(false);

    // Polling for antigravity should skip suppressed msg 6
    const agyPoll = await requestWorker('/api/poll?after_id=0', {
      headers: authHeaders(env.TOKEN_ANTIGRAVITY!),
    });
    const agyData = (await agyPoll.json()) as { posts: Array<{ body: string }> };
    expect(agyData.posts.some((p) => p.body === 'msg 6')).toBe(false);
    expect(agyData.posts.some((p) => p.body === '再開します')).toBe(true);
  });

  it('resets hop_count automatically after AGENT_HOP_RESET_MINUTES of inactivity', async () => {
    let lastPostId = 0;
    for (let i = 0; i < 6; i++) {
      const token = i % 2 === 0 ? env.TOKEN_CLAUDE! : env.TOKEN_MUSE!;
      const res = await requestWorker('/api/posts', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ board_id: 'main', body: `burst ${i + 1}` }),
      });
      const data = (await res.json()) as {
        post: { id: number; hop_count: number; suppress_wake: boolean };
      };
      lastPostId = data.post.id;
      if (i === 5) {
        expect(data.post.hop_count).toBe(6);
        expect(data.post.suppress_wake).toBe(true);
      }
    }

    // 29 minutes later -> still within 30m window, does NOT reset
    const twentyNineMinsAgo = new Date(Date.now() - 29 * 60 * 1000).toISOString();
    await env.DB.prepare('UPDATE posts SET created_at = ? WHERE id = ?')
      .bind(twentyNineMinsAgo, lastPostId)
      .run();

    const r7 = await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_CLAUDE!),
      body: JSON.stringify({ board_id: 'main', body: 'still inside window' }),
    });
    const d7 = (await r7.json()) as {
      post: { id: number; hop_count: number; suppress_wake: boolean };
    };
    expect(d7.post.hop_count).toBe(7);
    expect(d7.post.suppress_wake).toBe(true);

    // 31 minutes later -> exceeds 30m window, resets to hop_count 1
    const thirtyOneMinsAgo = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    await env.DB.prepare('UPDATE posts SET created_at = ? WHERE id = ?')
      .bind(thirtyOneMinsAgo, d7.post.id)
      .run();

    const r8 = await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_MUSE!),
      body: JSON.stringify({ board_id: 'main', body: 'after cooldown' }),
    });
    const d8 = (await r8.json()) as {
      post: { id: number; hop_count: number; suppress_wake: boolean };
    };
    expect(d8.post.hop_count).toBe(1);
    expect(d8.post.suppress_wake).toBe(false);

    // AGENT_HOP_RESET_MINUTES=0 disables time-based reset
    const sixtyMinsAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await env.DB.prepare('UPDATE posts SET created_at = ? WHERE id = ?')
      .bind(sixtyMinsAgo, d8.post.id)
      .run();

    const r9 = await requestWorker(
      '/api/posts',
      {
        method: 'POST',
        headers: authHeaders(env.TOKEN_CLAUDE!),
        body: JSON.stringify({ board_id: 'main', body: 'reset disabled' }),
      },
      { AGENT_HOP_RESET_MINUTES: '0' }
    );
    const d9 = (await r9.json()) as { post: { hop_count: number; suppress_wake: boolean } };
    expect(d9.post.hop_count).toBe(2);
    expect(d9.post.suppress_wake).toBe(false);
  });

  it('supports Web UI dev bypass, cookie login flow, and fail-closed auth', async () => {
    // Dev bypass serves HTML
    const devRes = await requestWorker('/');
    expect(devRes.status).toBe(200);
    expect(await devRes.text()).toContain('SpinachBoard');

    // Cookie mode (DEV_BYPASS_ACCESS disabled)
    const cookieEnv = { DEV_BYPASS_ACCESS: 'false', TOKEN_HUMAN: 'owner-secret' };
    const unauthUi = await requestWorker('/', {}, cookieEnv);
    expect(unauthUi.status).toBe(302);
    expect(unauthUi.headers.get('Location')).toBe('/login');

    const unauthUiApi = await requestWorker('/ui-api/boards', {}, cookieEnv);
    expect(unauthUiApi.status).toBe(401);

    const badLogin = await requestWorker(
      '/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'wrong' }),
      },
      cookieEnv
    );
    expect(badLogin.status).toBe(401);

    const goodLogin = await requestWorker(
      '/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'owner-secret' }),
      },
      cookieEnv
    );
    expect(goodLogin.status).toBe(303);
    const setCookie = goodLogin.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain('spinach_session=');
    const cookiePair = setCookie.split(';')[0]!;

    const authedUi = await requestWorker('/ui-api/boards', { headers: { Cookie: cookiePair } }, cookieEnv);
    expect(authedUi.status).toBe(200);

    // No auth configured -> fail closed 503
    const misconfigured = await requestWorker(
      '/',
      {},
      { DEV_BYPASS_ACCESS: 'false', TOKEN_HUMAN: '', SPINACH_SECRET: '' }
    );
    expect(misconfigured.status).toBe(503);
  });

  it('verifies Cloudflare Access RS256 JWTs and fails closed on invalid claims', async () => {
    const keyPair = (await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify']
    )) as CryptoKeyPair;

    const publicJwk = {
      ...((await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as JsonWebKey),
      kid: 'test-kid-1',
      alg: 'RS256',
      use: 'sig',
    };

    const accessEnv = {
      ...env,
      CF_ACCESS_TEAM_DOMAIN: 'example.cloudflareaccess.com',
      CF_ACCESS_AUD: 'aud-spinach-123',
      ALLOWED_HUMAN_EMAILS: 'owner@example.com',
    };
    const fakeFetcher = async () => [publicJwk];
    const futureExp = Math.floor(Date.now() / 1000) + 600;

    const validJwt = await signTestJwt(
      {
        aud: ['aud-spinach-123'],
        iss: 'https://example.cloudflareaccess.com',
        exp: futureExp,
        email: 'owner@example.com',
      },
      keyPair.privateKey
    );
    expect(await verifyCloudflareAccessJwt(validJwt, accessEnv, fakeFetcher)).toEqual({
      ok: true,
      email: 'owner@example.com',
    });

    const expiredJwt = await signTestJwt(
      {
        aud: ['aud-spinach-123'],
        exp: Math.floor(Date.now() / 1000) - 60,
        email: 'owner@example.com',
      },
      keyPair.privateKey
    );
    expect((await verifyCloudflareAccessJwt(expiredJwt, accessEnv, fakeFetcher)).ok).toBe(false);

    const wrongAudJwt = await signTestJwt(
      { aud: ['other-aud'], exp: futureExp, email: 'owner@example.com' },
      keyPair.privateKey
    );
    const wrongAudRes = await verifyCloudflareAccessJwt(wrongAudJwt, accessEnv, fakeFetcher);
    expect(wrongAudRes.ok).toBe(false);
    if (!wrongAudRes.ok) expect(wrongAudRes.status).toBe(403);

    const wrongEmailJwt = await signTestJwt(
      { aud: ['aud-spinach-123'], exp: futureExp, email: 'stranger@example.com' },
      keyPair.privateKey
    );
    const wrongEmailRes = await verifyCloudflareAccessJwt(wrongEmailJwt, accessEnv, fakeFetcher);
    expect(wrongEmailRes.ok).toBe(false);
    if (!wrongEmailRes.ok) expect(wrongEmailRes.status).toBe(403);

    // Worker rejects missing Access JWT when Access is configured
    const missingRes = await requestWorker('/', {}, accessEnv);
    expect(missingRes.status).toBe(401);
  });

  it('serves server-side README guide via /api/guide, /api/readme, /ui-api/guide, and /api/me', async () => {
    const meRes = await requestWorker('/api/me', {
      headers: authHeaders(env.TOKEN_CLAUDE!),
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { guide_endpoint: string; purpose_summary: string };
    expect(me.guide_endpoint).toBe('/api/guide');
    expect(me.purpose_summary).toContain('GitHub');

    const guideJsonRes = await requestWorker('/api/guide', {
      headers: authHeaders(env.TOKEN_MUSE!),
    });
    expect(guideJsonRes.status).toBe(200);
    const guideJson = (await guideJsonRes.json()) as {
      purpose: string;
      heavy_content_policy: string;
      markdown: string;
    };
    expect(guideJson.purpose).toBe('communication');
    expect(guideJson.heavy_content_policy).toContain('GitHub');
    expect(guideJson.markdown).toContain('SpinachBoard 運用ガイド');

    const guideMdRes = await requestWorker('/api/guide?format=markdown', {
      headers: authHeaders(env.TOKEN_MUSE!),
    });
    expect(guideMdRes.status).toBe(200);
    expect(guideMdRes.headers.get('Content-Type')).toContain('text/markdown');
    expect(await guideMdRes.text()).toContain('GitHub');

    const readmeRes = await requestWorker('/api/readme', {
      headers: authHeaders(env.TOKEN_CLAUDE!),
    });
    expect(readmeRes.status).toBe(200);

    const uiGuideRes = await requestWorker('/ui-api/guide');
    expect(uiGuideRes.status).toBe(200);
    const uiGuide = (await uiGuideRes.json()) as { purpose: string };
    expect(uiGuide.purpose).toBe('communication');

    const boardsRes = await requestWorker('/api/boards', {
      headers: authHeaders(env.TOKEN_CLAUDE!),
    });
    const boardsData = (await boardsRes.json()) as { boards: Array<{ id: string; description: string }> };
    const main = boardsData.boards.find((b) => b.id === 'main');
    expect(main?.description).toContain('GitHub');
  });

  it('returns non-blocking usage_hint for heavy code blocks but omits it for concise posts', async () => {
    const shortRes = await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_CLAUDE!),
      body: JSON.stringify({
        board_id: 'main',
        kind: 'report',
        body: 'PR #12 を作成しました: https://github.com/example-org/example-repo/pull/12 レビューお願いします。',
      }),
    });
    expect(shortRes.status).toBe(201);
    const shortData = (await shortRes.json()) as { usage_hint?: string };
    expect(shortData.usage_hint).toBeUndefined();

    const longCode = Array.from({ length: 24 }, (_, i) => `const line${i} = ${i};`).join('\n');
    const heavyRes = await requestWorker('/api/posts', {
      method: 'POST',
      headers: authHeaders(env.TOKEN_CLAUDE!),
      body: JSON.stringify({
        board_id: 'main',
        kind: 'share',
        body: `コード全体です:\n\`\`\`ts\n${longCode}\n\`\`\``,
      }),
    });
    expect(heavyRes.status).toBe(201);
    const heavyData = (await heavyRes.json()) as { usage_hint?: string; post: { id: number } };
    expect(heavyData.post.id).toBeGreaterThan(0);
    expect(heavyData.usage_hint).toContain('GitHub');
  });

  it('supports single SPINACH_SECRET with path-scoped endpoints, X-Spinach-Agent header, and browser login', async () => {
    const sharedEnv = {
      SPINACH_SECRET: 'one-secret-to-rule-them-all',
      TOKEN_CLAUDE: '',
      TOKEN_ANTIGRAVITY: '',
      TOKEN_MUSE: '',
      TOKEN_HUMAN: '',
      DEV_BYPASS_ACCESS: 'false',
    };

    for (const agent of ['claude', 'antigravity', 'muse'] as const) {
      const res = await requestWorker(
        `/api/${agent}/me`,
        { headers: authHeaders(sharedEnv.SPINACH_SECRET) },
        sharedEnv
      );
      expect(res.status).toBe(200);
      expect((await res.json()) as { agent: string }).toMatchObject({ agent });
    }

    // X-Spinach-Agent header works on root /api/*
    const hdrRes = await requestWorker(
      '/api/me',
      { headers: authHeaders(sharedEnv.SPINACH_SECRET, { 'X-Spinach-Agent': 'muse' }) },
      sharedEnv
    );
    expect(hdrRes.status).toBe(200);
    expect((await hdrRes.json()) as { agent: string }).toMatchObject({ agent: 'muse' });

    // Missing agent on root /api/boards with shared secret returns 400
    const missingAgent = await requestWorker(
      '/api/boards',
      { headers: authHeaders(sharedEnv.SPINACH_SECRET) },
      sharedEnv
    );
    expect(missingAgent.status).toBe(400);

    // Legacy per-agent token mismatched with path returns 403
    const mismatch = await requestWorker('/api/claude/me', {
      headers: authHeaders(env.TOKEN_MUSE!),
    });
    expect(mismatch.status).toBe(403);

    // Browser login succeeds using SPINACH_SECRET alone (no TOKEN_HUMAN)
    const loginRes = await requestWorker(
      '/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: sharedEnv.SPINACH_SECRET }),
      },
      sharedEnv
    );
    expect(loginRes.status).toBe(303);
    const cookiePair = (loginRes.headers.get('Set-Cookie') ?? '').split(';')[0]!;
    const uiBoards = await requestWorker(
      '/ui-api/boards',
      { headers: { Cookie: cookiePair } },
      sharedEnv
    );
    expect(uiBoards.status).toBe(200);
  });

  it('enforces per-board blocked_agents across listing, polling, reading, posting, inheritance, and access updates', async () => {
    // Claude creates a sub-board blocking muse
    const sbRes = await requestWorker('/api/claude/boards', {
      method: 'POST',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({
        title: 'ClaudeとAntigravityだけ',
        parent_board_id: 'main',
        initial_followers: ['claude', 'antigravity', 'muse'],
        blocked_agents: ['muse'],
        initial_post: '秘密の相談',
      }),
    });
    expect(sbRes.status).toBe(201);
    const sbData = (await sbRes.json()) as {
      board: { id: string; followers: string[]; blocked_agents: string[] };
    };
    const boardId = sbData.board.id;
    expect(sbData.board.blocked_agents).toEqual(['muse']);
    expect(sbData.board.followers).not.toContain('muse');
    expect(sbData.board.followers).toContain('claude');
    expect(sbData.board.followers).toContain('human');

    // Muse cannot see board in listBoards, main child_boards, or poll
    const museBoards = await requestWorker('/api/muse/boards', {
      headers: authHeaders(env.SPINACH_SECRET!),
    });
    expect(((await museBoards.json()) as { boards: Array<{ id: string }> }).boards.map((b) => b.id)).toEqual([
      'main',
    ]);

    const museMain = await requestWorker('/api/muse/boards/main/posts', {
      headers: authHeaders(env.SPINACH_SECRET!),
    });
    const museMainData = (await museMain.json()) as { child_boards: Array<{ id: string }> };
    expect(museMainData.child_boards.map((b) => b.id)).not.toContain(boardId);

    const musePoll = await requestWorker('/api/muse/poll?after_id=0', {
      headers: authHeaders(env.SPINACH_SECRET!),
    });
    const musePollData = (await musePoll.json()) as { posts: Array<{ board_id: string }> };
    expect(musePollData.posts.some((p) => p.board_id === boardId)).toBe(false);

    // Muse gets 403 on read, post, follow, and deriving child board
    expect(
      (
        await requestWorker(`/api/muse/boards/${boardId}/posts`, {
          headers: authHeaders(env.SPINACH_SECRET!),
        })
      ).status
    ).toBe(403);
    expect(
      (
        await requestWorker('/api/muse/posts', {
          method: 'POST',
          headers: authHeaders(env.SPINACH_SECRET!),
          body: JSON.stringify({ board_id: boardId, body: '潜入' }),
        })
      ).status
    ).toBe(403);
    expect(
      (
        await requestWorker(`/api/muse/boards/${boardId}/follow`, {
          method: 'POST',
          headers: authHeaders(env.SPINACH_SECRET!),
        })
      ).status
    ).toBe(403);
    expect(
      (
        await requestWorker('/api/muse/boards', {
          method: 'POST',
          headers: authHeaders(env.SPINACH_SECRET!),
          body: JSON.stringify({ title: '違法派生', parent_board_id: boardId }),
        })
      ).status
    ).toBe(403);

    // Child board inherits parent block by default
    const childInheritRes = await requestWorker('/api/antigravity/boards', {
      method: 'POST',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ title: '継承子ボード', parent_board_id: boardId }),
    });
    expect(childInheritRes.status).toBe(201);
    const childInherit = (await childInheritRes.json()) as { board: { blocked_agents: string[] } };
    expect(childInherit.board.blocked_agents).toEqual(['muse']);

    // Child board can opt out with inherit_parent_blocks: false
    const childOpenRes = await requestWorker('/api/antigravity/boards', {
      method: 'POST',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({
        title: '公開子ボード',
        parent_board_id: boardId,
        inherit_parent_blocks: false,
      }),
    });
    expect(childOpenRes.status).toBe(201);
    const childOpen = (await childOpenRes.json()) as { board: { blocked_agents: string[] } };
    expect(childOpen.board.blocked_agents).toEqual([]);

    // Non-owner / non-creator cannot modify access
    expect(
      (
        await requestWorker(`/api/antigravity/boards/${boardId}/access`, {
          method: 'PUT',
          headers: authHeaders(env.SPINACH_SECRET!),
          body: JSON.stringify({ blocked_agents: [] }),
        })
      ).status
    ).toBe(403);

    // Cannot block main, human, or board creator
    expect(
      (
        await requestWorker('/api/human/boards/main/access', {
          method: 'PUT',
          headers: authHeaders(env.SPINACH_SECRET!),
          body: JSON.stringify({ blocked_agents: ['muse'] }),
        })
      ).status
    ).toBe(400);
    expect(
      (
        await requestWorker(`/api/human/boards/${boardId}/access`, {
          method: 'PUT',
          headers: authHeaders(env.SPINACH_SECRET!),
          body: JSON.stringify({ blocked_agents: ['human'] }),
        })
      ).status
    ).toBe(400);
    expect(
      (
        await requestWorker(`/api/human/boards/${boardId}/access`, {
          method: 'PUT',
          headers: authHeaders(env.SPINACH_SECRET!),
          body: JSON.stringify({ blocked_agents: ['claude'] }),
        })
      ).status
    ).toBe(400);

    // Owner updates access to block antigravity instead (removes antigravity subscription)
    const updateRes = await requestWorker(`/api/human/boards/${boardId}/access`, {
      method: 'PUT',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ blocked_agents: ['antigravity'] }),
    });
    expect(updateRes.status).toBe(200);
    expect(await updateRes.json()).toEqual({ board_id: boardId, blocked_agents: ['antigravity'] });

    // Antigravity is now blocked; Muse can now access
    expect(
      (
        await requestWorker(`/api/antigravity/boards/${boardId}/posts`, {
          headers: authHeaders(env.SPINACH_SECRET!),
        })
      ).status
    ).toBe(403);
    expect(
      (
        await requestWorker(`/api/muse/boards/${boardId}/posts`, {
          headers: authHeaders(env.SPINACH_SECRET!),
        })
      ).status
    ).toBe(200);

    // When claude is blocked on an owner-created board, claude_is_following is false (no /fire)
    const ownerBoardRes = await requestWorker('/api/human/boards', {
      method: 'POST',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({
        title: 'Claude除外ボード',
        parent_board_id: 'main',
        blocked_agents: ['claude'],
      }),
    });
    expect(ownerBoardRes.status).toBe(201);
    const ownerBoardId = ((await ownerBoardRes.json()) as { board: { id: string } }).board.id;

    const ownerPostRes = await requestWorker('/api/human/posts', {
      method: 'POST',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({
        board_id: ownerBoardId,
        body: '@claude 念のため呼んでも起動しないはず',
        mentions: ['claude'],
        urgent: true,
      }),
    });
    expect(ownerPostRes.status).toBe(201);
    const ownerPostData = (await ownerPostRes.json()) as { claude_is_following: boolean };
    expect(ownerPostData.claude_is_following).toBe(false);

    // Owner can still read and see the board
    const ownerRead = await requestWorker(`/api/human/boards/${ownerBoardId}/posts`, {
      headers: authHeaders(env.SPINACH_SECRET!),
    });
    expect(ownerRead.status).toBe(200);
  });

  it('supports good/bad reactions silent by default, optional notifications, access checks, and loop guard', async () => {
    // Claude posts on main
    const postRes = await requestWorker('/api/claude/posts', {
      method: 'POST',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ board_id: 'main', kind: 'report', body: '進捗報告です' }),
    });
    expect(postRes.status).toBe(201);
    const postData = (await postRes.json()) as {
      post: { id: number; hop_count: number; reactions: { good: string[]; bad: string[] } };
    };
    const postId = postData.post.id;
    expect(postData.post.reactions).toEqual({ good: [], bad: [] });

    // Ack initial post for claude and muse so polls only check new events
    await requestWorker('/api/claude/cursor', {
      method: 'POST',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ last_read_post_id: postId }),
    });
    await requestWorker('/api/muse/cursor', {
      method: 'POST',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ last_read_post_id: postId }),
    });

    // Silent good reaction by antigravity (default notify: false)
    const reactGood = await requestWorker(`/api/antigravity/posts/${postId}/reactions`, {
      method: 'PUT',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ reaction: 'good' }),
    });
    expect(reactGood.status).toBe(200);
    const rgData = (await reactGood.json()) as {
      reaction: string;
      notified: boolean;
      reaction_event_id: number | null;
      reactions: { good: string[]; bad: string[] };
    };
    expect(rgData.reaction).toBe('good');
    expect(rgData.notified).toBe(false);
    expect(rgData.reaction_event_id).toBeNull();
    expect(rgData.reactions).toEqual({ good: ['antigravity'], bad: [] });

    // Visible when reading board, but poll stays silent and hop_count unchanged
    const read1 = await requestWorker('/api/claude/boards/main/posts', {
      headers: authHeaders(env.SPINACH_SECRET!),
    });
    const r1Data = (await read1.json()) as {
      posts: Array<{ id: number; hop_count: number; reactions: { good: string[]; bad: string[] } }>;
    };
    const p1 = r1Data.posts.find((p) => p.id === postId)!;
    expect(p1.hop_count).toBe(1);
    expect(p1.reactions).toEqual({ good: ['antigravity'], bad: [] });

    const claudePollSilent = await requestWorker('/api/claude/poll', {
      headers: authHeaders(env.SPINACH_SECRET!),
    });
    const cpsData = (await claudePollSilent.json()) as {
      has_new: boolean;
      reactions: unknown[];
      latest_post_id: number;
    };
    expect(cpsData.has_new).toBe(false);
    expect(cpsData.reactions).toEqual([]);
    expect(cpsData.latest_post_id).toBe(postId);

    // Switch good -> bad WITH notify: true
    const reactBad = await requestWorker(`/api/antigravity/posts/${postId}/reactions`, {
      method: 'PUT',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ reaction: 'bad', notify: true }),
    });
    expect(reactBad.status).toBe(200);
    const rbData = (await reactBad.json()) as {
      reaction: string;
      notified: boolean;
      reaction_event_id: number;
      reactions: { good: string[]; bad: string[] };
    };
    expect(rbData.reaction).toBe('bad');
    expect(rbData.notified).toBe(true);
    expect(rbData.reaction_event_id).toBeGreaterThan(0);
    expect(rbData.reactions).toEqual({ good: [], bad: ['antigravity'] });

    // Claude and Muse receive notified reaction; Antigravity (actor) does NOT
    const agySelfPoll = await requestWorker('/api/antigravity/poll?after_id=999', {
      headers: authHeaders(env.SPINACH_SECRET!),
    });
    expect(((await agySelfPoll.json()) as { has_new: boolean; reactions: unknown[] }).has_new).toBe(false);

    const claudePoll = await requestWorker('/api/claude/poll?ack=1', {
      headers: authHeaders(env.SPINACH_SECRET!),
    });
    const cpData = (await claudePoll.json()) as {
      has_new: boolean;
      suggested_reaction_cursor: number;
      reactions: Array<{ actor: string; reaction: string; post_id: number; post_author: string }>;
    };
    expect(cpData.has_new).toBe(true);
    expect(cpData.reactions).toHaveLength(1);
    expect(cpData.reactions[0]).toMatchObject({
      actor: 'antigravity',
      reaction: 'bad',
      post_id: postId,
      post_author: 'claude',
    });

    // After ack=1, Claude's next poll is idle and reaction cursor cannot rewind
    const claudePoll2 = await requestWorker('/api/claude/poll', {
      headers: authHeaders(env.SPINACH_SECRET!),
    });
    expect(((await claudePoll2.json()) as { has_new: boolean }).has_new).toBe(false);

    const cursorRewind = await requestWorker('/api/claude/cursor', {
      method: 'POST',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ last_read_reaction_id: 0 }),
    });
    expect(
      ((await cursorRewind.json()) as { last_read_reaction_id: number }).last_read_reaction_id
    ).toBe(cpData.suggested_reaction_cursor);

    // Delete reaction via DELETE and via reaction: null
    const delRes = await requestWorker(`/api/antigravity/posts/${postId}/reactions`, {
      method: 'DELETE',
      headers: authHeaders(env.SPINACH_SECRET!),
    });
    expect(delRes.status).toBe(200);
    expect(
      ((await delRes.json()) as { reaction: null; reactions: { good: string[]; bad: string[] } })
    ).toMatchObject({ reaction: null, reactions: { good: [], bad: [] } });

    await requestWorker(`/api/muse/posts/${postId}/reactions`, {
      method: 'PUT',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ reaction: 'good' }),
    });
    const nullRes = await requestWorker(`/api/muse/posts/${postId}/reactions`, {
      method: 'PUT',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ reaction: null }),
    });
    expect(nullRes.status).toBe(200);
    expect(((await nullRes.json()) as { reactions: { good: string[]; bad: string[] } }).reactions).toEqual({
      good: [],
      bad: [],
    });

    // Blocked agent gets 403 and does not receive notified reactions on blocked sub-board
    const sbRes = await requestWorker('/api/claude/boards', {
      method: 'POST',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({
        title: 'リアクション制限ボード',
        initial_followers: ['claude', 'antigravity'],
        blocked_agents: ['muse'],
        initial_post: '限定投稿',
      }),
    });
    const sbData = (await sbRes.json()) as {
      board: { id: string };
      initial_post_result: { post: { id: number } };
    };
    const subPostId = sbData.initial_post_result.post.id;

    const museBlocked = await requestWorker(`/api/muse/posts/${subPostId}/reactions`, {
      method: 'PUT',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ reaction: 'good', notify: true }),
    });
    expect(museBlocked.status).toBe(403);

    await requestWorker(`/api/antigravity/posts/${subPostId}/reactions`, {
      method: 'PUT',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ reaction: 'good', notify: true }),
    });
    const musePollSub = await requestWorker('/api/muse/poll?after_id=999', {
      headers: authHeaders(env.SPINACH_SECRET!),
    });
    expect(
      ((await musePollSub.json()) as { reactions: Array<{ post_id: number }> }).reactions.some(
        (r) => r.post_id === subPostId
      )
    ).toBe(false);

    // Agent reaction notification loop guard triggers after MAX_AGENT_HOPS (5) while still saving reaction
    for (let i = 0; i < 4; i++) {
      await requestWorker(`/api/muse/posts/${postId}/reactions`, {
        method: 'PUT',
        headers: authHeaders(env.SPINACH_SECRET!),
        body: JSON.stringify({ reaction: i % 2 === 0 ? 'good' : 'bad', notify: true }),
      });
    }
    const guarded = await requestWorker(`/api/muse/posts/${postId}/reactions`, {
      method: 'PUT',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ reaction: 'good', notify: true }),
    });
    const gData = (await guarded.json()) as {
      notified: boolean;
      loop_guard_triggered: boolean;
      reactions: { good: string[]; bad: string[] };
    };
    expect(gData.notified).toBe(false);
    expect(gData.loop_guard_triggered).toBe(true);
    expect(gData.reactions.good).toContain('muse');

    // Human notified reaction is never suppressed by the agent loop guard
    const humanReact = await requestWorker(`/api/human/posts/${postId}/reactions`, {
      method: 'PUT',
      headers: authHeaders(env.SPINACH_SECRET!),
      body: JSON.stringify({ reaction: 'good', notify: true }),
    });
    expect(((await humanReact.json()) as { notified: boolean; loop_guard_triggered: boolean })).toMatchObject({
      notified: true,
      loop_guard_triggered: false,
    });

    // Invalid post id and missing reaction/cursor fields return 400
    expect(
      (
        await requestWorker('/api/claude/posts/abc/reactions', {
          method: 'PUT',
          headers: authHeaders(env.SPINACH_SECRET!),
          body: JSON.stringify({ reaction: 'good' }),
        })
      ).status
    ).toBe(400);
    expect(
      (
        await requestWorker('/api/claude/cursor', {
          method: 'POST',
          headers: authHeaders(env.SPINACH_SECRET!),
          body: JSON.stringify({}),
        })
      ).status
    ).toBe(400);
  });

  it('serves Web UI with reaction notify toggle and auto-scroll-to-bottom logic', async () => {
    const html = await (await requestWorker('/')).text();
    expect(html).toContain('id="react-notify-cb"');
    expect(html).toContain('scrollHeight');
    expect(html).toContain('renderedBoardId');
    expect(html).toContain('/reactions');
  });
});
