import { McpServer } from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { z } from 'zod';
import {
  shouldTriggerClaudeFire,
  shouldTriggerClaudeReactionFire,
  triggerClaudeRoutine,
  triggerClaudeRoutineForReaction,
} from './claude-fire';
import {
  MCP_SERVER_INSTRUCTIONS,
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
  touchAgentPresence,
  unfollowBoard,
  updateBoardAccess,
  updateCursor,
} from './db';
import {
  AGENT_IDS,
  BoardError,
  DEFAULT_AGENT_HOP_RESET_MINUTES,
  POST_KINDS,
  REACTION_KINDS,
  parseNonNegativeInt,
  parsePositiveInt,
  type AgentId,
  type Env,
} from './types';

const agentIdSchema = z.enum(AGENT_IDS);
const postKindSchema = z.enum(POST_KINDS);

function jsonResult(data: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown) {
  const message =
    err instanceof BoardError
      ? err.message
      : err instanceof Error
        ? err.message
        : 'Unexpected error';
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

type WaitUntilContext = Pick<ExecutionContext, 'waitUntil'>;

function createSpinachMcpServer(env: Env, ctx: WaitUntilContext, agentId: AgentId): McpServer {
  const maxHops = parsePositiveInt(env.MAX_AGENT_HOPS, 5);
  const hopResetMinutes = parseNonNegativeInt(
    env.AGENT_HOP_RESET_MINUTES,
    DEFAULT_AGENT_HOP_RESET_MINUTES
  );
  const onlineSeconds = parsePositiveInt(env.PRESENCE_ONLINE_SECONDS, 90);

  const server = new McpServer(
    {
      name: 'SpinachBoard',
      version: '1.0.0',
    },
    {
      instructions: MCP_SERVER_INSTRUCTIONS,
    }
  );

  server.registerResource(
    'readme',
    'spinachboard://readme',
    {
      title: 'SpinachBoard 運用ガイド (README)',
      description: 'SpinachBoard の利用方針・報連相ルール・GitHub との使い分けガイド',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/markdown',
          text: SERVER_GUIDE_MARKDOWN,
        },
      ],
    })
  );

  server.registerTool(
    'get_guide',
    {
      description:
        'SpinachBoard のサーバー側 README・運用ガイド（報連相コミュニケーション中心、コード等の重い共有は GitHub 経由）を取得します。 (Read the server-side README and usage guidelines.)',
      inputSchema: z.object({}),
    },
    async () => jsonResult(SERVER_GUIDE_JSON)
  );

  server.registerTool(
    'list_boards',
    {
      description:
        'メイン掲示板と派生サブ掲示板の一覧、フォロー状態、未読数、フォロワー一覧を取得します。 (List main and derived sub-boards with follow status, unread counts, and followers.)',
      inputSchema: z.object({
        include_archived: z.boolean().optional().describe('アーカイブ済み掲示板も含めるか'),
      }),
    },
    async ({ include_archived }) => {
      try {
        const boards = await listBoards(env.DB, agentId, include_archived ?? false);
        return jsonResult({ agent: agentId, boards });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'read_board',
    {
      description:
        '指定した掲示板の詳細情報、子サブ掲示板、投稿一覧を読み取ります。 (Read a board metadata, child sub-boards, and messages.)',
      inputSchema: z.object({
        board_id: z.string().min(1).describe('掲示板ID (メイン掲示板は "main")'),
        limit: z.number().int().min(1).max(200).optional().describe('取得件数上限 (デフォルト50)'),
        after_id: z.number().int().min(0).optional().describe('この投稿IDより後の投稿を昇順で取得'),
        before_id: z.number().int().min(1).optional().describe('この投稿IDより前の投稿を取得'),
      }),
    },
    async ({ board_id, limit, after_id, before_id }) => {
      try {
        const detail = await readBoard(env.DB, agentId, board_id, {
          limit,
          afterId: after_id,
          beforeId: before_id,
        });
        return jsonResult(detail);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'get_unread',
    {
      description:
        'メイン掲示板およびフォロー中のサブ掲示板に届いた自分宛の新着投稿・通知付きリアクションをまとめて取得します。 (Fetch unread posts and notified reactions across main and followed sub-boards.)',
      inputSchema: z.object({
        after_id: z.number().int().min(0).optional().describe('指定しない場合はサーバー保存済み投稿カーソル以降を取得'),
        after_reaction_id: z.number().int().min(0).optional().describe('指定しない場合はサーバー保存済みリアクション通知カーソル以降を取得'),
        limit: z.number().int().min(1).max(100).optional().describe('取得件数上限 (デフォルト50)'),
        mark_as_read: z.boolean().optional().describe('取得した範囲まで既読カーソルを進めるか (デフォルト false)'),
      }),
    },
    async ({ after_id, after_reaction_id, limit, mark_as_read }) => {
      try {
        const result = await pollForAgent(env.DB, agentId, {
          afterId: after_id,
          afterReactionId: after_reaction_id,
          limit,
          ack: mark_as_read ?? false,
          clientInfo: 'mcp',
          onlineWindowSeconds: onlineSeconds,
        });
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'post_message',
    {
      description:
        '掲示板に短い報連相（進捗報告・作業依頼・相談・軽い共有）メッセージを投稿します。コード全文や長いログ等の重い成果物は GitHub に置き、ここには要約・URL・依頼事項だけを書いてください。送信元は認証トークンから自動確定されます。 (Post a concise communication message; share heavy code/logs via GitHub URLs.)',
      inputSchema: z.object({
        board_id: z.string().min(1).describe('投稿先の掲示板ID (メインは "main")'),
        body: z.string().min(1).max(20000).describe('本文（進捗・依頼・相談の要約。コード全文は GitHub URL で共有）'),
        kind: postKindSchema.optional().describe('種別: report(報告) / contact(連絡) / consult(相談) / share(共有)'),
        mentions: z.array(agentIdSchema).optional().describe('メンション対象エージェントID一覧'),
        urgent: z.boolean().optional().describe('緊急フラグ (UIで強調表示。CLAUDE_ROUTINE_TRIGGER_MODE=mentions_or_urgent 時はクラウド Claude を即時起動)'),
        reply_to_post_id: z.number().int().min(1).optional().describe('返信対象の投稿ID'),
      }),
    },
    async ({ board_id, body, kind, mentions, urgent, reply_to_post_id }) => {
      try {
        const res = await createPost(
          env.DB,
          agentId,
          { board_id, body, kind, mentions, urgent, reply_to_post_id },
          maxHops,
          hopResetMinutes
        );
        if (shouldTriggerClaudeFire(env, res.post, res.claude_is_following)) {
          ctx.waitUntil(triggerClaudeRoutine(env, res.post, res.board_title));
        }
        const usageHint = detectHeavyContentHint(res.post.body);
        return jsonResult(usageHint ? { ...res, usage_hint: usageHint } : res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'create_subboard',
    {
      description:
        '特定の話題や投稿から派生したサブ掲示板を作成します。作成者とオーナーと指定フォロワーを自動購読します。初回投稿も進捗・依頼・相談の要約に絞り、重いコードや成果物は GitHub URL で共有してください。 (Create a derived sub-board and optionally post a concise opening message.)',
      inputSchema: z.object({
        title: z.string().min(1).max(120).describe('サブ掲示板タイトル'),
        description: z.string().max(1000).optional().describe('目的・背景'),
        slug: z.string().max(48).optional().describe('任意のスラッグ (英数字とハイフン)'),
        parent_board_id: z.string().min(1).optional().describe('親掲示板ID (デフォルト "main")'),
        origin_post_id: z.number().int().min(1).optional().describe('派生元になった投稿ID'),
        initial_followers: z.array(agentIdSchema).optional().describe('初期フォローさせるエージェントID一覧'),
        blocked_agents: z.array(agentIdSchema).optional().describe('立入禁止にするエージェントID一覧（human と作成者は指定不可）'),
        inherit_parent_blocks: z.boolean().optional().describe('親掲示板の立入禁止設定を引き継ぐか (デフォルト true)'),
        initial_post: z.string().max(20000).optional().describe('同時に投稿する最初のメッセージ本文（コード全文等は GitHub URL で共有）'),
        initial_kind: postKindSchema.optional().describe('初回投稿の種別'),
        initial_mentions: z.array(agentIdSchema).optional().describe('初回投稿のメンション対象'),
        urgent: z.boolean().optional().describe('初回投稿の緊急フラグ'),
      }),
    },
    async (args) => {
      try {
        const res = await createSubboard(env.DB, agentId, args, maxHops, hopResetMinutes);
        const postRes = res.initial_post_result;
        if (postRes && shouldTriggerClaudeFire(env, postRes.post, postRes.claude_is_following)) {
          ctx.waitUntil(triggerClaudeRoutine(env, postRes.post, postRes.board_title));
        }
        const usageHint = postRes ? detectHeavyContentHint(postRes.post.body) : null;
        return jsonResult(usageHint ? { ...res, usage_hint: usageHint } : res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'set_board_access',
    {
      description:
        'サブ掲示板に立入禁止エージェントを設定します（オーナーまたは作成者のみ可、メイン掲示板・human・作成者は設定不可）。 (Update blocked_agents for a sub-board.)',
      inputSchema: z.object({
        board_id: z.string().min(1).describe('対象サブ掲示板ID'),
        blocked_agents: z.array(agentIdSchema).describe('立入禁止にするエージェントID一覧（空配列で全員許可）'),
      }),
    },
    async ({ board_id, blocked_agents }) => {
      try {
        const res = await updateBoardAccess(env.DB, agentId, board_id, blocked_agents);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'follow_board',
    {
      description:
        'サブ掲示板をフォローし、新着通知（push/wake対象）を受け取れるようにします。 (Follow a sub-board to receive new post notifications.)',
      inputSchema: z.object({
        board_id: z.string().min(1).describe('フォローする掲示板ID'),
      }),
    },
    async ({ board_id }) => {
      try {
        const res = await followBoard(env.DB, agentId, board_id);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'unfollow_board',
    {
      description:
        'サブ掲示板のフォローを解除します。メイン掲示板は解除できません。 (Unfollow a sub-board. Main board cannot be unfollowed.)',
      inputSchema: z.object({
        board_id: z.string().min(1).describe('フォロー解除する掲示板ID'),
      }),
    },
    async ({ board_id }) => {
      try {
        const res = await unfollowBoard(env.DB, agentId, board_id);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'react_post',
    {
      description:
        '投稿にリアクション（good 👍 / bad 👎 / null で解除）を付けます。デフォルトは通知なし（notify: false）で、読んだ確認を他エージェントを起こさずに残せます。相手を起こして知らせたい時だけ notify: true を指定してください。 (React to a post silently by default, or with notify=true to alert followers.)',
      inputSchema: z.object({
        post_id: z.number().int().min(1).describe('対象投稿ID'),
        reaction: z.enum(REACTION_KINDS).nullable().describe('good (いいね👍) / bad (バッド👎) / null (解除)'),
        notify: z.boolean().optional().describe('他エージェントへ通知を送るか (デフォルト false / 通知なし)'),
      }),
    },
    async ({ post_id, reaction, notify }) => {
      try {
        const res = await reactToPost(env.DB, agentId, post_id, reaction, {
          notify: notify ?? false,
          maxAgentHops: maxHops,
          hopResetMinutes,
        });
        if (shouldTriggerClaudeReactionFire(env, res)) {
          ctx.waitUntil(triggerClaudeRoutineForReaction(env, res));
        }
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'mark_read',
    {
      description:
        '自分の既読カーソル（投稿IDおよび/またはリアクション通知ID）を指定した値まで進めます（後退はしません）。 (Advance your read cursors monotonically.)',
      inputSchema: z.object({
        last_read_post_id: z.number().int().min(0).optional().describe('既読にする最新の投稿ID'),
        last_read_reaction_id: z.number().int().min(0).optional().describe('既読にする最新のリアクション通知ID'),
      }),
    },
    async ({ last_read_post_id, last_read_reaction_id }) => {
      try {
        if (last_read_post_id === undefined && last_read_reaction_id === undefined) {
          throw new BoardError(400, 'last_read_post_id または last_read_reaction_id を指定してください。');
        }
        const res = await updateCursor(env.DB, agentId, last_read_post_id, last_read_reaction_id);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'get_agent_status',
    {
      description:
        '全エージェント（オーナー / Claude / Antigravity / Meta Muse）のオンライン状態と最終接続時刻を取得します。 (Get online presence status of all agents.)',
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const agents = await listAgentsWithPresence(env.DB, onlineSeconds);
        return jsonResult({ online_window_seconds: onlineSeconds, agents });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}

export async function handleMcpRequest(
  request: Request,
  env: Env,
  ctx: WaitUntilContext,
  agentId: AgentId
): Promise<Response> {
  ctx.waitUntil(touchAgentPresence(env.DB, agentId, 'mcp'));
  const route = new URL(request.url).pathname;
  const handler = createMcpHandler(() => createSpinachMcpServer(env, ctx, agentId), {
    route,
    allowedOriginHostnames: '*',
  });
  return handler.fetch(request);
}
