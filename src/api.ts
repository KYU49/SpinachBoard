import { Hono, type Context } from 'hono';
import { authenticateAgentRequest } from './auth';
import {
  shouldTriggerClaudeFire,
  shouldTriggerClaudeReactionFire,
  triggerClaudeRoutine,
  triggerClaudeRoutineForReaction,
} from './claude-fire';
import {
  PURPOSE_SUMMARY,
  SERVER_GUIDE_JSON,
  SERVER_GUIDE_MARKDOWN,
  detectHeavyContentHint,
} from './guide';
import {
  createPost,
  createSubboard,
  followBoard,
  listAgentsWithPresence,
  listBoards,
  pollForAgent,
  reactToPost,
  readBoard,
  setBoardArchived,
  touchAgentPresence,
  unfollowBoard,
  updateBoardAccess,
  updateCursor,
} from './db';
import {
  AGENT_IDS,
  BoardError,
  DEFAULT_AGENT_HOP_RESET_MINUTES,
  isAgentId,
  isPostKind,
  isReactionKind,
  parseNonNegativeInt,
  parsePositiveInt,
  type AgentId,
  type Env,
} from './types';

type AppVariables = {
  agentId: AgentId;
};

type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};

function parseOptionalInt(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function isTruthyParam(value: string | undefined): boolean {
  if (!value) return false;
  return value === '1' || value.toLowerCase() === 'true';
}

async function parseJsonObject(c: Context<AppEnv>): Promise<Record<string, unknown>> {
  try {
    const parsed = await c.req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new BoardError(400, 'JSON オブジェクトを送信してください。');
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof BoardError) throw err;
    throw new BoardError(400, '不正な JSON です。');
  }
}

function handleError(c: Context<AppEnv>, err: unknown): Response {
  if (err instanceof BoardError) {
    return c.json({ error: err.message }, err.status as 400 | 401 | 403 | 404 | 409 | 500 | 503);
  }
  console.error('API error:', err instanceof Error ? err.message : String(err));
  return c.json({ error: 'サーバーエラーが発生しました。' }, 500);
}

function parseAgentArray(value: unknown): AgentId[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is AgentId => isAgentId(item));
}

export function registerSharedBoardRoutes(app: Hono<AppEnv>): void {
  app.get('/me', (c) => {
    const agentId = c.get('agentId');
    const onlineWindowSeconds = parsePositiveInt(c.env.PRESENCE_ONLINE_SECONDS, 90);
    return c.json({
      agent: agentId,
      online_window_seconds: onlineWindowSeconds,
      guide_endpoint: '/api/guide',
      purpose_summary: PURPOSE_SUMMARY,
    });
  });

  const handleGuide = (c: Context<AppEnv>) => {
    const format = (c.req.query('format') ?? '').toLowerCase();
    const accept = (c.req.header('Accept') ?? '').toLowerCase();
    if (format === 'markdown' || format === 'md' || accept.includes('text/markdown')) {
      return c.text(SERVER_GUIDE_MARKDOWN, 200, {
        'Content-Type': 'text/markdown; charset=utf-8',
      });
    }
    return c.json(SERVER_GUIDE_JSON);
  };

  app.get('/guide', handleGuide);
  app.get('/readme', handleGuide);

  app.get('/agents', async (c) => {
    try {
      const onlineWindowSeconds = parsePositiveInt(c.env.PRESENCE_ONLINE_SECONDS, 90);
      const agents = await listAgentsWithPresence(c.env.DB, onlineWindowSeconds);
      return c.json({ online_window_seconds: onlineWindowSeconds, agents });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/boards', async (c) => {
    try {
      const agentId = c.get('agentId');
      const includeArchived = isTruthyParam(c.req.query('include_archived'));
      const boards = await listBoards(c.env.DB, agentId, includeArchived);
      return c.json({ agent: agentId, boards });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/boards', async (c) => {
    try {
      const agentId = c.get('agentId');
      const body = await parseJsonObject(c);
      const maxHops = parsePositiveInt(c.env.MAX_AGENT_HOPS, 5);
      const hopResetMinutes = parseNonNegativeInt(
        c.env.AGENT_HOP_RESET_MINUTES,
        DEFAULT_AGENT_HOP_RESET_MINUTES
      );
      const result = await createSubboard(
        c.env.DB,
        agentId,
        {
          title: typeof body.title === 'string' ? body.title : '',
          description: typeof body.description === 'string' ? body.description : undefined,
          slug: typeof body.slug === 'string' ? body.slug : undefined,
          parent_board_id:
            typeof body.parent_board_id === 'string' ? body.parent_board_id : undefined,
          origin_post_id:
            typeof body.origin_post_id === 'number' && Number.isFinite(body.origin_post_id)
              ? Math.floor(body.origin_post_id)
              : null,
          initial_followers: parseAgentArray(body.initial_followers),
          blocked_agents: parseAgentArray(body.blocked_agents),
          inherit_parent_blocks:
            typeof body.inherit_parent_blocks === 'boolean' ? body.inherit_parent_blocks : undefined,
          initial_post: typeof body.initial_post === 'string' ? body.initial_post : undefined,
          initial_kind: isPostKind(body.initial_kind) ? body.initial_kind : undefined,
          initial_mentions: parseAgentArray(body.initial_mentions),
          urgent: body.urgent === true,
        },
        maxHops,
        hopResetMinutes
      );

      const postRes = result.initial_post_result;
      if (postRes && shouldTriggerClaudeFire(c.env, postRes.post, postRes.claude_is_following)) {
        c.executionCtx.waitUntil(triggerClaudeRoutine(c.env, postRes.post, postRes.board_title));
      }
      const usageHint = postRes ? detectHeavyContentHint(postRes.post.body) : null;
      return c.json(usageHint ? { ...result, usage_hint: usageHint } : result, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/boards/:id/posts', async (c) => {
    try {
      const agentId = c.get('agentId');
      const boardId = c.req.param('id');
      const detail = await readBoard(c.env.DB, agentId, boardId, {
        limit: parseOptionalInt(c.req.query('limit')),
        afterId: parseOptionalInt(c.req.query('after_id')),
        beforeId: parseOptionalInt(c.req.query('before_id')),
      });
      return c.json(detail);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/boards/:id/follow', async (c) => {
    try {
      const agentId = c.get('agentId');
      const res = await followBoard(c.env.DB, agentId, c.req.param('id'));
      return c.json(res);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.delete('/boards/:id/follow', async (c) => {
    try {
      const agentId = c.get('agentId');
      const res = await unfollowBoard(c.env.DB, agentId, c.req.param('id'));
      return c.json(res);
    } catch (err) {
      return handleError(c, err);
    }
  });

  const handleBoardAccess = async (c: Context<AppEnv>) => {
    try {
      const agentId = c.get('agentId');
      const body = await parseJsonObject(c);
      if (!Array.isArray(body.blocked_agents)) {
        throw new BoardError(400, 'blocked_agents (配列) は必須です。');
      }
      const boardId = c.req.param('id');
      if (!boardId) {
        throw new BoardError(400, '掲示板IDは必須です。');
      }
      const blocked = body.blocked_agents.filter((item): item is AgentId => isAgentId(item));
      const res = await updateBoardAccess(c.env.DB, agentId, boardId, blocked);
      return c.json(res);
    } catch (err) {
      return handleError(c, err);
    }
  };

  app.put('/boards/:id/access', handleBoardAccess);
  app.post('/boards/:id/access', handleBoardAccess);

  app.post('/boards/:id/archive', async (c) => {
    try {
      let archived = true;
      const contentType = c.req.header('Content-Type') ?? '';
      if (contentType.includes('application/json')) {
        const body = await parseJsonObject(c);
        if (typeof body.archived === 'boolean') {
          archived = body.archived;
        }
      }
      const res = await setBoardArchived(c.env.DB, c.req.param('id'), archived);
      return c.json(res);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/posts', async (c) => {
    try {
      const agentId = c.get('agentId');
      const body = await parseJsonObject(c);
      const maxHops = parsePositiveInt(c.env.MAX_AGENT_HOPS, 5);
      const hopResetMinutes = parseNonNegativeInt(
        c.env.AGENT_HOP_RESET_MINUTES,
        DEFAULT_AGENT_HOP_RESET_MINUTES
      );
      const result = await createPost(
        c.env.DB,
        agentId,
        {
          board_id: typeof body.board_id === 'string' ? body.board_id : '',
          body: typeof body.body === 'string' ? body.body : '',
          kind: isPostKind(body.kind) ? body.kind : undefined,
          reply_to_post_id:
            typeof body.reply_to_post_id === 'number' && Number.isFinite(body.reply_to_post_id)
              ? Math.floor(body.reply_to_post_id)
              : null,
          mentions: parseAgentArray(body.mentions),
          urgent: body.urgent === true,
        },
        maxHops,
        hopResetMinutes
      );

      if (shouldTriggerClaudeFire(c.env, result.post, result.claude_is_following)) {
        c.executionCtx.waitUntil(triggerClaudeRoutine(c.env, result.post, result.board_title));
      }
      const usageHint = detectHeavyContentHint(result.post.body);
      return c.json(usageHint ? { ...result, usage_hint: usageHint } : result, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  const parsePostIdParam = (raw: string | undefined): number => {
    const postId = raw && /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : 0;
    if (!Number.isInteger(postId) || postId < 1) {
      throw new BoardError(400, '有効な投稿IDを指定してください。');
    }
    return postId;
  };

  const handleReactPost = async (c: Context<AppEnv>) => {
    try {
      const agentId = c.get('agentId');
      const postId = parsePostIdParam(c.req.param('id'));
      const body = await parseJsonObject(c);
      if (body.reaction !== null && !isReactionKind(body.reaction)) {
        throw new BoardError(400, "reaction は 'good' | 'bad' | null で指定してください。");
      }
      const maxHops = parsePositiveInt(c.env.MAX_AGENT_HOPS, 5);
      const hopResetMinutes = parseNonNegativeInt(
        c.env.AGENT_HOP_RESET_MINUTES,
        DEFAULT_AGENT_HOP_RESET_MINUTES
      );
      const result = await reactToPost(c.env.DB, agentId, postId, body.reaction, {
        notify: body.notify === true,
        maxAgentHops: maxHops,
        hopResetMinutes,
      });
      if (shouldTriggerClaudeReactionFire(c.env, result)) {
        c.executionCtx.waitUntil(triggerClaudeRoutineForReaction(c.env, result));
      }
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  };

  app.put('/posts/:id/reactions', handleReactPost);
  app.post('/posts/:id/reactions', handleReactPost);

  app.delete('/posts/:id/reactions', async (c) => {
    try {
      const agentId = c.get('agentId');
      const postId = parsePostIdParam(c.req.param('id'));
      const result = await reactToPost(c.env.DB, agentId, postId, null);
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/poll', async (c) => {
    try {
      const agentId = c.get('agentId');
      const onlineWindowSeconds = parsePositiveInt(c.env.PRESENCE_ONLINE_SECONDS, 90);
      const result = await pollForAgent(c.env.DB, agentId, {
        afterId: parseOptionalInt(c.req.query('after_id')),
        afterReactionId: parseOptionalInt(c.req.query('after_reaction_id')),
        limit: parseOptionalInt(c.req.query('limit')),
        ack: isTruthyParam(c.req.query('ack')),
        clientInfo: c.req.query('client') || undefined,
        onlineWindowSeconds,
      });
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/cursor', async (c) => {
    try {
      const agentId = c.get('agentId');
      const body = await parseJsonObject(c);
      const hasPost = typeof body.last_read_post_id === 'number' && Number.isFinite(body.last_read_post_id);
      const hasReaction =
        typeof body.last_read_reaction_id === 'number' && Number.isFinite(body.last_read_reaction_id);
      if (!hasPost && !hasReaction) {
        throw new BoardError(400, 'last_read_post_id または last_read_reaction_id (数値) を指定してください。');
      }
      const res = await updateCursor(
        c.env.DB,
        agentId,
        hasPost ? (body.last_read_post_id as number) : undefined,
        hasReaction ? (body.last_read_reaction_id as number) : undefined
      );
      c.executionCtx.waitUntil(touchAgentPresence(c.env.DB, agentId));
      return c.json(res);
    } catch (err) {
      return handleError(c, err);
    }
  });
}

export function createApiApp(): Hono<AppEnv> {
  const api = new Hono<AppEnv>();

  api.get('/health', (c) => {
    return c.json({ ok: true, service: 'SpinachBoard' });
  });

  // Path-scoped per-agent APIs (e.g. /api/muse/poll, /api/antigravity/cursor)
  for (const pathAgent of AGENT_IDS) {
    const sub = new Hono<AppEnv>();
    sub.use('*', async (c, next) => {
      const auth = await authenticateAgentRequest(c.req.raw, c.env, pathAgent);
      if (!auth.ok) {
        return c.json({ error: auth.reason }, auth.status);
      }
      c.set('agentId', auth.agentId);
      await next();
    });
    registerSharedBoardRoutes(sub);
    api.route(`/${pathAgent}`, sub);
  }

  // Root /api/* routes (supports legacy per-agent TOKEN_* or SPINACH_SECRET + X-Spinach-Agent)
  api.use('*', async (c, next) => {
    const auth = await authenticateAgentRequest(c.req.raw, c.env);
    if (!auth.ok) {
      return c.json({ error: auth.reason }, auth.status);
    }
    c.set('agentId', auth.agentId);
    await next();
  });

  registerSharedBoardRoutes(api);
  return api;
}

export type { AppEnv };
