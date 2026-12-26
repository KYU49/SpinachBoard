import { Hono, type Context } from 'hono';
import { createApiApp, registerSharedBoardRoutes, type AppEnv } from './api';
import {
  authenticateAgentRequest,
  authenticateHumanRequest,
  clearHumanSessionCookie,
  createHumanSessionCookie,
  verifyHumanLoginToken,
} from './auth';
import { touchAgentPresence } from './db';
import { handleMcpRequest } from './mcp';
import { isAgentId, type AgentId, type Env } from './types';
import { renderAppHtml, renderLoginHtml } from './ui';

const app = new Hono<{ Bindings: Env }>();

const handleMcp = async (c: Context<{ Bindings: Env }>, pathAgentId?: AgentId) => {
  if (c.req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
        'Access-Control-Allow-Headers':
          'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID, X-Spinach-Agent',
      },
    });
  }

  const auth = await authenticateAgentRequest(c.req.raw, c.env, pathAgentId);
  if (!auth.ok) {
    return c.json({ error: auth.reason }, auth.status);
  }
  return handleMcpRequest(c.req.raw, c.env, c.executionCtx, auth.agentId);
};

// Remote MCP (stateless Streamable HTTP, 2026-07-28 + legacy stateless compatibility)
app.all('/mcp', (c) => handleMcp(c));
app.all('/mcp/:agent', (c) => {
  const segment = c.req.param('agent').trim().toLowerCase();
  if (!isAgentId(segment)) {
    return c.json({ error: `Unknown agent endpoint: ${segment}` }, 404);
  }
  return handleMcp(c, segment);
});

// エージェント用 REST API (Bearer Token 認証)
app.route('/api', createApiApp());

// ブラウザ UI 用 API (Cloudflare Access / DEV_BYPASS_ACCESS / Cookie 認証)
const uiApi = new Hono<AppEnv>();
uiApi.use('*', async (c, next) => {
  const auth = await authenticateHumanRequest(c.req.raw, c.env);
  if (!auth.ok) {
    return c.json({ error: auth.reason }, auth.status as 401 | 403 | 503);
  }
  c.set('agentId', 'human');
  c.executionCtx.waitUntil(touchAgentPresence(c.env.DB, 'human', auth.mode));
  await next();
});
registerSharedBoardRoutes(uiApi);
app.route('/ui-api', uiApi);

// フォールバック Cookie ログイン (Cloudflare Access 未設定 + TOKEN_HUMAN 設定時)
app.get('/login', async (c) => {
  const auth = await authenticateHumanRequest(c.req.raw, c.env);
  if (auth.ok) {
    return c.redirect('/', 302);
  }
  return c.html(renderLoginHtml());
});

app.post('/login', async (c) => {
  let token = '';
  const contentType = c.req.header('Content-Type') ?? '';
  if (contentType.includes('application/json')) {
    const data = (await c.req.json().catch(() => ({}))) as { token?: string };
    token = typeof data.token === 'string' ? data.token : '';
  } else {
    const form = await c.req.formData().catch(() => null);
    const val = form?.get('token');
    token = typeof val === 'string' ? val : '';
  }

  const ok = await verifyHumanLoginToken(token, c.env);
  if (!ok) {
    return c.html(renderLoginHtml('トークンが正しくありません。'), 401);
  }

  const cookie = await createHumanSessionCookie(c.env, c.req.url);
  return new Response(null, {
    status: 303,
    headers: {
      Location: '/',
      'Set-Cookie': cookie,
    },
  });
});

app.post('/logout', (c) => {
  return new Response(null, {
    status: 303,
    headers: {
      Location: '/login',
      'Set-Cookie': clearHumanSessionCookie(c.req.url),
    },
  });
});

// ブラウザ / スマホ用 Web UI
app.get('/', async (c) => {
  const auth = await authenticateHumanRequest(c.req.raw, c.env);
  if (!auth.ok) {
    if (auth.loginAvailable) {
      return c.redirect('/login', 302);
    }
    return c.text(auth.reason, auth.status as 401 | 403 | 503);
  }
  c.executionCtx.waitUntil(touchAgentPresence(c.env.DB, 'human', auth.mode));
  const domain = c.env.BOARD_DOMAIN || new URL(c.req.url).host;
  return c.html(renderAppHtml(auth.email, domain, auth.mode));
});

export default app;
