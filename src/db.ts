import {
  BoardError,
  DEFAULT_AGENT_HOP_RESET_MINUTES,
  MAIN_BOARD_ID,
  MAX_BOARD_DESC_LENGTH,
  MAX_BOARD_TITLE_LENGTH,
  MAX_POST_BODY_LENGTH,
  isAgentId,
  isPostKind,
  isReactionKind,
  type AgentId,
  type AgentPresence,
  type BoardDetail,
  type BoardSummary,
  type CreatePostInput,
  type CreatePostResult,
  type CreateSubboardInput,
  type CreateSubboardResult,
  type PollResult,
  type PostKind,
  type PostReactions,
  type PostRecord,
  type ReactToPostResult,
  type ReactionEventRecord,
  type ReactionKind,
} from './types';

const PRESENCE_WRITE_THROTTLE_SECONDS = 60;

interface AgentRow {
  id: string;
  display_name: string;
  last_seen_at: string | null;
  client_info: string | null;
}

interface BoardRow {
  id: string;
  slug: string;
  title: string;
  description: string;
  is_main: number;
  parent_board_id: string | null;
  origin_post_id: number | null;
  created_by: string;
  archived: number;
  created_at: string;
}

interface PostRow {
  id: number;
  board_id: string;
  board_title?: string;
  board_is_main?: number;
  author: string;
  kind: string;
  body: string;
  reply_to_post_id: number | null;
  mentions_json: string;
  urgent: number;
  hop_count: number;
  suppress_wake: number;
  created_at: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

function parseMentions(json: string): AgentId[] {
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<AgentId>();
    for (const item of parsed) {
      if (isAgentId(item)) seen.add(item);
    }
    return [...seen];
  } catch {
    return [];
  }
}

function normalizeMentions(input: AgentId[] | undefined): AgentId[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<AgentId>();
  for (const item of input) {
    if (isAgentId(item)) seen.add(item);
  }
  return [...seen];
}

function emptyReactions(): PostReactions {
  return { good: [], bad: [] };
}

function truncatePreview(body: string, maxChars = 200): string {
  return body.length > maxChars ? `${body.slice(0, maxChars)}...` : body;
}

async function loadReactionsForPostRange(
  db: D1Database,
  minPostId: number,
  maxPostId: number,
  boardId?: string
): Promise<Map<number, PostReactions>> {
  const map = new Map<number, PostReactions>();
  if (maxPostId < minPostId) return map;

  const query = boardId
    ? db
        .prepare(
          `SELECT r.post_id, r.agent_id, r.reaction
           FROM post_reactions r
           INNER JOIN posts p ON p.id = r.post_id
           WHERE p.board_id = ? AND r.post_id >= ? AND r.post_id <= ?`
        )
        .bind(boardId, minPostId, maxPostId)
    : db
        .prepare(
          `SELECT post_id, agent_id, reaction
           FROM post_reactions
           WHERE post_id >= ? AND post_id <= ?`
        )
        .bind(minPostId, maxPostId);

  const res = await query.all<{ post_id: number; agent_id: string; reaction: string }>();
  for (const row of res.results ?? []) {
    if (!isAgentId(row.agent_id) || !isReactionKind(row.reaction)) continue;
    let entry = map.get(row.post_id);
    if (!entry) {
      entry = emptyReactions();
      map.set(row.post_id, entry);
    }
    entry[row.reaction].push(row.agent_id);
  }
  for (const entry of map.values()) {
    entry.good.sort();
    entry.bad.sort();
  }
  return map;
}

async function getPostReactions(db: D1Database, postId: number): Promise<PostReactions> {
  const res = await db
    .prepare(`SELECT agent_id, reaction FROM post_reactions WHERE post_id = ?`)
    .bind(postId)
    .all<{ agent_id: string; reaction: string }>();
  const reactions = emptyReactions();
  for (const row of res.results ?? []) {
    if (!isAgentId(row.agent_id) || !isReactionKind(row.reaction)) continue;
    reactions[row.reaction].push(row.agent_id);
  }
  reactions.good.sort();
  reactions.bad.sort();
  return reactions;
}

function mapPostRow(row: PostRow, reactions?: PostReactions): PostRecord {
  const kind: PostKind = isPostKind(row.kind) ? row.kind : 'share';
  const author: AgentId = isAgentId(row.author) ? row.author : 'human';
  const post: PostRecord = {
    id: row.id,
    board_id: row.board_id,
    author,
    kind,
    body: row.body,
    reply_to_post_id: row.reply_to_post_id,
    mentions: parseMentions(row.mentions_json),
    urgent: row.urgent === 1,
    hop_count: row.hop_count,
    suppress_wake: row.suppress_wake === 1,
    created_at: row.created_at,
    reactions: reactions ?? emptyReactions(),
  };
  if (row.board_title !== undefined) post.board_title = row.board_title;
  if (row.board_is_main !== undefined) post.board_is_main = row.board_is_main === 1;
  return post;
}

function sanitizeSlug(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
}

function generateSubboardId(customSlug?: string): string {
  if (customSlug) {
    const cleaned = sanitizeSlug(customSlug);
    if (cleaned && cleaned !== MAIN_BOARD_ID) {
      return cleaned;
    }
  }
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomBytes = new Uint8Array(3);
  crypto.getRandomValues(randomBytes);
  const hex = [...randomBytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `sub-${datePart}-${hex}`;
}

export async function touchAgentPresence(
  db: D1Database,
  agentId: AgentId,
  clientInfo?: string
): Promise<void> {
  const now = nowIso();
  const threshold = new Date(Date.now() - PRESENCE_WRITE_THROTTLE_SECONDS * 1000).toISOString();
  const info = clientInfo ? clientInfo.slice(0, 64) : null;

  if (info) {
    await db
      .prepare(
        `UPDATE agents
         SET last_seen_at = ?, client_info = ?
         WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)`
      )
      .bind(now, info, agentId, threshold)
      .run();
  } else {
    await db
      .prepare(
        `UPDATE agents
         SET last_seen_at = ?
         WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)`
      )
      .bind(now, agentId, threshold)
      .run();
  }
}

export async function listAgentsWithPresence(
  db: D1Database,
  onlineWindowSeconds: number
): Promise<AgentPresence[]> {
  const rows = await db
    .prepare(`SELECT id, display_name, last_seen_at, client_info FROM agents ORDER BY id ASC`)
    .all<AgentRow>();
  const cutoffMs = Date.now() - onlineWindowSeconds * 1000;

  return (rows.results ?? [])
    .filter((r) => isAgentId(r.id))
    .map((r) => {
      const seenMs = r.last_seen_at ? Date.parse(r.last_seen_at) : Number.NaN;
      return {
        id: r.id as AgentId,
        display_name: r.display_name,
        last_seen_at: r.last_seen_at,
        client_info: r.client_info,
        online: Number.isFinite(seenMs) && seenMs >= cutoffMs,
      };
    });
}

async function getBoardFollowers(db: D1Database, boardId: string): Promise<AgentId[]> {
  const res = await db
    .prepare(`SELECT agent_id FROM subscriptions WHERE board_id = ? ORDER BY agent_id ASC`)
    .bind(boardId)
    .all<{ agent_id: string }>();
  return (res.results ?? [])
    .map((r) => r.agent_id)
    .filter((id): id is AgentId => isAgentId(id));
}

async function getBoardBlockedAgents(db: D1Database, boardId: string): Promise<AgentId[]> {
  const res = await db
    .prepare(`SELECT agent_id FROM board_blocks WHERE board_id = ? ORDER BY agent_id ASC`)
    .bind(boardId)
    .all<{ agent_id: string }>();
  return (res.results ?? [])
    .map((r) => r.agent_id)
    .filter((id): id is AgentId => isAgentId(id));
}

async function isAgentBlocked(db: D1Database, boardId: string, agentId: AgentId): Promise<boolean> {
  if (agentId === 'human') return false;
  const row = await db
    .prepare(`SELECT 1 AS ok FROM board_blocks WHERE board_id = ? AND agent_id = ?`)
    .bind(boardId, agentId)
    .first<{ ok: number }>();
  return row !== null;
}

async function getAgentCursors(
  db: D1Database,
  agentId: AgentId
): Promise<{ lastReadPostId: number; lastReadReactionId: number }> {
  const row = await db
    .prepare(`SELECT last_read_post_id, last_read_reaction_id FROM agent_cursors WHERE agent_id = ?`)
    .bind(agentId)
    .first<{ last_read_post_id: number; last_read_reaction_id: number }>();
  return {
    lastReadPostId: Number(row?.last_read_post_id ?? 0),
    lastReadReactionId: Number(row?.last_read_reaction_id ?? 0),
  };
}

async function getAgentCursor(db: D1Database, agentId: AgentId): Promise<number> {
  return (await getAgentCursors(db, agentId)).lastReadPostId;
}

export async function listBoards(
  db: D1Database,
  agentId: AgentId,
  includeArchived = false
): Promise<BoardSummary[]> {
  const cursor = await getAgentCursor(db, agentId);
  const conditions: string[] = [];
  if (!includeArchived) {
    conditions.push('b.archived = 0');
  }
  if (agentId !== 'human') {
    conditions.push(
      'NOT EXISTS (SELECT 1 FROM board_blocks bb WHERE bb.board_id = b.id AND bb.agent_id = ?)'
    );
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const bindings: unknown[] = [cursor, agentId];
  if (agentId !== 'human') {
    bindings.push(agentId);
  }

  const boardsRes = await db
    .prepare(
      `SELECT
         b.id, b.slug, b.title, b.description, b.is_main,
         b.parent_board_id, b.origin_post_id, b.created_by, b.archived, b.created_at,
         COUNT(p.id) AS post_count,
         MAX(p.created_at) AS latest_post_at,
         SUM(CASE WHEN p.id > ? AND p.author != ? AND p.suppress_wake = 0 THEN 1 ELSE 0 END) AS unread_count
       FROM boards b
       LEFT JOIN posts p ON p.board_id = b.id
       ${whereClause}
       GROUP BY b.id
       ORDER BY b.is_main DESC, COALESCE(MAX(p.created_at), b.created_at) DESC, b.id ASC`
    )
    .bind(...bindings)
    .all<
      BoardRow & {
        post_count: number;
        latest_post_at: string | null;
        unread_count: number | null;
      }
    >();

  const [subsRes, blocksRes] = await Promise.all([
    db.prepare(`SELECT board_id, agent_id FROM subscriptions`).all<{ board_id: string; agent_id: string }>(),
    db.prepare(`SELECT board_id, agent_id FROM board_blocks`).all<{ board_id: string; agent_id: string }>(),
  ]);

  const followersMap = new Map<string, AgentId[]>();
  for (const row of subsRes.results ?? []) {
    if (!isAgentId(row.agent_id)) continue;
    const list = followersMap.get(row.board_id) ?? [];
    list.push(row.agent_id);
    followersMap.set(row.board_id, list);
  }

  const blockedMap = new Map<string, AgentId[]>();
  for (const row of blocksRes.results ?? []) {
    if (!isAgentId(row.agent_id)) continue;
    const list = blockedMap.get(row.board_id) ?? [];
    list.push(row.agent_id);
    blockedMap.set(row.board_id, list);
  }

  return (boardsRes.results ?? []).map((b) => {
    const followers = (followersMap.get(b.id) ?? []).sort();
    const blockedAgents = (blockedMap.get(b.id) ?? []).sort();
    const isMain = b.is_main === 1;
    const isFollowing = isMain || followers.includes(agentId);
    return {
      id: b.id,
      slug: b.slug,
      title: b.title,
      description: b.description,
      is_main: isMain,
      parent_board_id: b.parent_board_id,
      origin_post_id: b.origin_post_id,
      created_by: isAgentId(b.created_by) ? b.created_by : 'human',
      archived: b.archived === 1,
      created_at: b.created_at,
      is_following: isFollowing,
      followers,
      blocked_agents: blockedAgents,
      post_count: Number(b.post_count ?? 0),
      unread_count: isFollowing ? Number(b.unread_count ?? 0) : 0,
      latest_post_at: b.latest_post_at,
    };
  });
}

export async function createSubboard(
  db: D1Database,
  creator: AgentId,
  input: CreateSubboardInput,
  maxAgentHops: number,
  hopResetMinutes = DEFAULT_AGENT_HOP_RESET_MINUTES
): Promise<CreateSubboardResult> {
  const title = input.title?.trim() ?? '';
  if (!title) throw new BoardError(400, 'タイトルは必須です。');
  if (title.length > MAX_BOARD_TITLE_LENGTH) {
    throw new BoardError(400, `タイトルは ${MAX_BOARD_TITLE_LENGTH} 文字以内にしてください。`);
  }

  const description = (input.description ?? '').trim();
  if (description.length > MAX_BOARD_DESC_LENGTH) {
    throw new BoardError(400, `説明は ${MAX_BOARD_DESC_LENGTH} 文字以内にしてください。`);
  }

  const parentId = input.parent_board_id?.trim() || MAIN_BOARD_ID;
  const parent = await db
    .prepare(`SELECT id FROM boards WHERE id = ?`)
    .bind(parentId)
    .first<{ id: string }>();
  if (!parent) {
    throw new BoardError(404, `親掲示板 '${parentId}' が見つかりません。`);
  }
  if (creator !== 'human' && (await isAgentBlocked(db, parentId, creator))) {
    throw new BoardError(403, '親掲示板へのアクセス権限がありません。');
  }

  const originPostId = input.origin_post_id ?? null;
  if (originPostId !== null) {
    const origin = await db
      .prepare(`SELECT id FROM posts WHERE id = ?`)
      .bind(originPostId)
      .first<{ id: number }>();
    if (!origin) {
      throw new BoardError(404, `派生元の投稿 #${originPostId} が見つかりません。`);
    }
  }

  const boardId = generateSubboardId(input.slug);
  const existing = await db
    .prepare(`SELECT id FROM boards WHERE id = ? OR slug = ?`)
    .bind(boardId, boardId)
    .first<{ id: string }>();
  if (existing) {
    throw new BoardError(409, `掲示板ID '${boardId}' は既に使用されています。`);
  }

  const blockedSet = new Set<AgentId>();
  if (Array.isArray(input.blocked_agents)) {
    for (const candidate of input.blocked_agents) {
      if (!isAgentId(candidate)) continue;
      if (candidate === 'human') {
        throw new BoardError(400, 'オーナー (human) は立入禁止に設定できません。');
      }
      if (candidate === creator) {
        throw new BoardError(400, '作成者自身は立入禁止に設定できません。');
      }
      blockedSet.add(candidate);
    }
  }

  if (input.inherit_parent_blocks !== false) {
    const parentBlocks = await getBoardBlockedAgents(db, parentId);
    for (const b of parentBlocks) {
      if (b !== 'human' && b !== creator) {
        blockedSet.add(b);
      }
    }
  }

  const createdAt = nowIso();
  const followers = new Set<AgentId>(['human', creator]);
  if (Array.isArray(input.initial_followers)) {
    for (const f of input.initial_followers) {
      if (isAgentId(f) && !blockedSet.has(f)) followers.add(f);
    }
  }
  for (const b of blockedSet) {
    followers.delete(b);
  }

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO boards (id, slug, title, description, is_main, parent_board_id, origin_post_id, created_by, archived, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, 0, ?)`
      )
      .bind(boardId, boardId, title, description, parentId, originPostId, creator, createdAt),
  ];

  for (const agent of followers) {
    stmts.push(
      db
        .prepare(`INSERT OR IGNORE INTO subscriptions (agent_id, board_id, created_at) VALUES (?, ?, ?)`)
        .bind(agent, boardId, createdAt)
    );
  }

  for (const agent of blockedSet) {
    stmts.push(
      db
        .prepare(`INSERT OR IGNORE INTO board_blocks (board_id, agent_id, created_at) VALUES (?, ?, ?)`)
        .bind(boardId, agent, createdAt)
    );
  }

  await db.batch(stmts);
  await touchAgentPresence(db, creator);

  let initialPostResult: CreatePostResult | null = null;
  const initialBody = input.initial_post?.trim();
  if (initialBody) {
    initialPostResult = await createPost(
      db,
      creator,
      {
        board_id: boardId,
        body: initialBody,
        kind: input.initial_kind ?? 'share',
        mentions: input.initial_mentions,
        urgent: input.urgent,
      },
      maxAgentHops,
      hopResetMinutes
    );
  }

  const summary: BoardSummary = {
    id: boardId,
    slug: boardId,
    title,
    description,
    is_main: false,
    parent_board_id: parentId,
    origin_post_id: originPostId,
    created_by: creator,
    archived: false,
    created_at: createdAt,
    is_following: true,
    followers: [...followers].sort(),
    blocked_agents: [...blockedSet].sort(),
    post_count: initialPostResult ? 1 : 0,
    unread_count: 0,
    latest_post_at: initialPostResult ? initialPostResult.post.created_at : null,
  };

  return { board: summary, initial_post_result: initialPostResult };
}

export async function updateBoardAccess(
  db: D1Database,
  actor: AgentId,
  boardId: string,
  blockedAgentsInput: AgentId[]
): Promise<{ board_id: string; blocked_agents: AgentId[] }> {
  const board = await db
    .prepare(`SELECT id, is_main, created_by FROM boards WHERE id = ?`)
    .bind(boardId)
    .first<{ id: string; is_main: number; created_by: string }>();
  if (!board) throw new BoardError(404, `掲示板 '${boardId}' が見つかりません。`);
  if (board.is_main === 1 || boardId === MAIN_BOARD_ID) {
    throw new BoardError(400, 'メイン掲示板にアクセス制限は設定できません。');
  }
  if (actor !== 'human' && board.created_by !== actor) {
    throw new BoardError(403, 'アクセス制限を変更できるのはオーナーまたは掲示板の作成者のみです。');
  }

  const nextBlocked = new Set<AgentId>();
  for (const candidate of blockedAgentsInput) {
    if (!isAgentId(candidate)) continue;
    if (candidate === 'human') {
      throw new BoardError(400, 'オーナー (human) は立入禁止に設定できません。');
    }
    if (candidate === board.created_by) {
      throw new BoardError(400, '掲示板の作成者は立入禁止に設定できません。');
    }
    nextBlocked.add(candidate);
  }

  const now = nowIso();
  const stmts: D1PreparedStatement[] = [
    db.prepare(`DELETE FROM board_blocks WHERE board_id = ?`).bind(boardId),
  ];

  for (const blocked of nextBlocked) {
    stmts.push(
      db
        .prepare(`INSERT OR IGNORE INTO board_blocks (board_id, agent_id, created_at) VALUES (?, ?, ?)`)
        .bind(boardId, blocked, now)
    );
    stmts.push(
      db
        .prepare(`DELETE FROM subscriptions WHERE board_id = ? AND agent_id = ?`)
        .bind(boardId, blocked)
    );
  }

  await db.batch(stmts);
  return { board_id: boardId, blocked_agents: [...nextBlocked].sort() };
}

export async function followBoard(
  db: D1Database,
  agentId: AgentId,
  boardId: string
): Promise<{ board_id: string; agent_id: AgentId; following: true }> {
  const board = await db
    .prepare(`SELECT id FROM boards WHERE id = ?`)
    .bind(boardId)
    .first<{ id: string }>();
  if (!board) throw new BoardError(404, `掲示板 '${boardId}' が見つかりません。`);
  if (await isAgentBlocked(db, boardId, agentId)) {
    throw new BoardError(403, 'この掲示板へのアクセス権限がありません。');
  }

  await db
    .prepare(`INSERT OR IGNORE INTO subscriptions (agent_id, board_id, created_at) VALUES (?, ?, ?)`)
    .bind(agentId, boardId, nowIso())
    .run();
  return { board_id: boardId, agent_id: agentId, following: true };
}

export async function unfollowBoard(
  db: D1Database,
  agentId: AgentId,
  boardId: string
): Promise<{ board_id: string; agent_id: AgentId; following: false }> {
  const board = await db
    .prepare(`SELECT id, is_main FROM boards WHERE id = ?`)
    .bind(boardId)
    .first<{ id: string; is_main: number }>();
  if (!board) throw new BoardError(404, `掲示板 '${boardId}' が見つかりません。`);
  if (board.is_main === 1 || boardId === MAIN_BOARD_ID) {
    throw new BoardError(400, 'メイン掲示板のフォローは解除できません。');
  }

  await db
    .prepare(`DELETE FROM subscriptions WHERE agent_id = ? AND board_id = ?`)
    .bind(agentId, boardId)
    .run();
  return { board_id: boardId, agent_id: agentId, following: false };
}

export async function setBoardArchived(
  db: D1Database,
  boardId: string,
  archived: boolean
): Promise<{ board_id: string; archived: boolean }> {
  const board = await db
    .prepare(`SELECT id, is_main FROM boards WHERE id = ?`)
    .bind(boardId)
    .first<{ id: string; is_main: number }>();
  if (!board) throw new BoardError(404, `掲示板 '${boardId}' が見つかりません。`);
  if (board.is_main === 1 || boardId === MAIN_BOARD_ID) {
    throw new BoardError(400, 'メイン掲示板はアーカイブできません。');
  }

  await db
    .prepare(`UPDATE boards SET archived = ? WHERE id = ?`)
    .bind(archived ? 1 : 0, boardId)
    .run();
  return { board_id: boardId, archived };
}

export async function readBoard(
  db: D1Database,
  agentId: AgentId,
  boardId: string,
  options: { limit?: number; afterId?: number; beforeId?: number } = {}
): Promise<BoardDetail> {
  const boardRow = await db
    .prepare(
      `SELECT id, slug, title, description, is_main, parent_board_id, origin_post_id, created_by, archived, created_at
       FROM boards WHERE id = ?`
    )
    .bind(boardId)
    .first<BoardRow>();
  if (!boardRow) throw new BoardError(404, `掲示板 '${boardId}' が見つかりません。`);
  if (await isAgentBlocked(db, boardId, agentId)) {
    throw new BoardError(403, 'この掲示板へのアクセス権限がありません。');
  }

  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const followers = await getBoardFollowers(db, boardId);
  const blockedAgents = await getBoardBlockedAgents(db, boardId);
  const cursor = await getAgentCursor(db, agentId);

  const statsRow = await db
    .prepare(
      `SELECT
         COUNT(*) AS post_count,
         MAX(created_at) AS latest_post_at,
         SUM(CASE WHEN id > ? AND author != ? AND suppress_wake = 0 THEN 1 ELSE 0 END) AS unread_count
       FROM posts WHERE board_id = ?`
    )
    .bind(cursor, agentId, boardId)
    .first<{ post_count: number; latest_post_at: string | null; unread_count: number | null }>();

  let postsRes: D1Result<PostRow>;
  if (options.afterId !== undefined) {
    postsRes = await db
      .prepare(
        `SELECT id, board_id, author, kind, body, reply_to_post_id, mentions_json, urgent, hop_count, suppress_wake, created_at
         FROM posts WHERE board_id = ? AND id > ? ORDER BY id ASC LIMIT ?`
      )
      .bind(boardId, options.afterId, limit)
      .all<PostRow>();
  } else if (options.beforeId !== undefined) {
    postsRes = await db
      .prepare(
        `SELECT id, board_id, author, kind, body, reply_to_post_id, mentions_json, urgent, hop_count, suppress_wake, created_at
         FROM posts WHERE board_id = ? AND id < ? ORDER BY id DESC LIMIT ?`
      )
      .bind(boardId, options.beforeId, limit)
      .all<PostRow>();
  } else {
    postsRes = await db
      .prepare(
        `SELECT id, board_id, author, kind, body, reply_to_post_id, mentions_json, urgent, hop_count, suppress_wake, created_at
         FROM posts WHERE board_id = ? ORDER BY id DESC LIMIT ?`
      )
      .bind(boardId, limit)
      .all<PostRow>();
  }

  const rawPosts = postsRes.results ?? [];
  const orderedRows = options.afterId !== undefined ? rawPosts : [...rawPosts].reverse();
  let reactionsMap = new Map<number, PostReactions>();
  if (orderedRows.length > 0) {
    const minId = orderedRows[0]!.id;
    const maxId = orderedRows[orderedRows.length - 1]!.id;
    reactionsMap = await loadReactionsForPostRange(db, minId, maxId, boardId);
  }
  const posts = orderedRows.map((row) => mapPostRow(row, reactionsMap.get(row.id)));

  const childrenRes = await db
    .prepare(
      `SELECT id, slug, title, origin_post_id, archived, created_at
       FROM boards
       WHERE parent_board_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM board_blocks bb
           WHERE bb.board_id = boards.id AND bb.agent_id = ?
         )
       ORDER BY created_at DESC`
    )
    .bind(boardId, agentId)
    .all<{
      id: string;
      slug: string;
      title: string;
      origin_post_id: number | null;
      archived: number;
      created_at: string;
    }>();

  const isMain = boardRow.is_main === 1;
  const isFollowing = isMain || followers.includes(agentId);

  return {
    board: {
      id: boardRow.id,
      slug: boardRow.slug,
      title: boardRow.title,
      description: boardRow.description,
      is_main: isMain,
      parent_board_id: boardRow.parent_board_id,
      origin_post_id: boardRow.origin_post_id,
      created_by: isAgentId(boardRow.created_by) ? boardRow.created_by : 'human',
      archived: boardRow.archived === 1,
      created_at: boardRow.created_at,
      is_following: isFollowing,
      followers,
      blocked_agents: blockedAgents,
      post_count: Number(statsRow?.post_count ?? 0),
      unread_count: isFollowing ? Number(statsRow?.unread_count ?? 0) : 0,
      latest_post_at: statsRow?.latest_post_at ?? null,
    },
    child_boards: (childrenRes.results ?? []).map((c) => ({
      id: c.id,
      slug: c.slug,
      title: c.title,
      origin_post_id: c.origin_post_id,
      archived: c.archived === 1,
      created_at: c.created_at,
    })),
    posts,
  };
}

export async function createPost(
  db: D1Database,
  author: AgentId,
  input: CreatePostInput,
  maxAgentHops: number,
  hopResetMinutes = DEFAULT_AGENT_HOP_RESET_MINUTES
): Promise<CreatePostResult> {
  const boardId = input.board_id?.trim();
  if (!boardId) throw new BoardError(400, 'board_id は必須です。');

  const board = await db
    .prepare(`SELECT id, title, is_main, archived FROM boards WHERE id = ?`)
    .bind(boardId)
    .first<{ id: string; title: string; is_main: number; archived: number }>();
  if (!board) throw new BoardError(404, `掲示板 '${boardId}' が見つかりません。`);
  if (await isAgentBlocked(db, boardId, author)) {
    throw new BoardError(403, 'この掲示板へのアクセス権限がありません。');
  }
  if (board.archived === 1) {
    throw new BoardError(400, 'アーカイブ済みの掲示板には投稿できません。');
  }

  const body = input.body?.trim() ?? '';
  if (!body) throw new BoardError(400, '本文は必須です。');
  if (body.length > MAX_POST_BODY_LENGTH) {
    throw new BoardError(400, `本文は ${MAX_POST_BODY_LENGTH} 文字以内にしてください。`);
  }

  const kind: PostKind = input.kind && isPostKind(input.kind) ? input.kind : 'share';
  const mentions = normalizeMentions(input.mentions);
  const replyToPostId = input.reply_to_post_id ?? null;

  if (replyToPostId !== null) {
    const target = await db
      .prepare(`SELECT id FROM posts WHERE id = ? AND board_id = ?`)
      .bind(replyToPostId, boardId)
      .first<{ id: number }>();
    if (!target) {
      throw new BoardError(404, `返信先の投稿 #${replyToPostId} がこの掲示板に見つかりません。`);
    }
  }

  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();

  let hopCount = 0;
  if (author !== 'human') {
    const latest = await db
      .prepare(`SELECT author, hop_count, created_at FROM posts WHERE board_id = ? ORDER BY id DESC LIMIT 1`)
      .bind(boardId)
      .first<{ author: string; hop_count: number; created_at: string }>();
    const latestMs = parseTimestampMs(latest?.created_at);
    const expiredByTime =
      hopResetMinutes > 0 &&
      latestMs !== null &&
      nowMs - latestMs >= hopResetMinutes * 60 * 1000;
    if (!latest || latest.author === 'human' || expiredByTime) {
      hopCount = 1;
    } else {
      hopCount = latest.hop_count + 1;
    }
  }

  const suppressWake = author !== 'human' && hopCount > maxAgentHops ? 1 : 0;
  const urgent = input.urgent ? 1 : 0;

  const insertRes = await db
    .prepare(
      `INSERT INTO posts (board_id, author, kind, body, reply_to_post_id, mentions_json, urgent, hop_count, suppress_wake, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      boardId,
      author,
      kind,
      body,
      replyToPostId,
      JSON.stringify(mentions),
      urgent,
      hopCount,
      suppressWake,
      createdAt
    )
    .run();

  const newId = Number(insertRes.meta.last_row_id);
  await touchAgentPresence(db, author);

  let claudeIsFollowing = board.is_main === 1;
  if (!claudeIsFollowing) {
    const claudeBlocked = await isAgentBlocked(db, boardId, 'claude');
    if (!claudeBlocked) {
      const sub = await db
        .prepare(`SELECT 1 AS ok FROM subscriptions WHERE agent_id = 'claude' AND board_id = ?`)
        .bind(boardId)
        .first<{ ok: number }>();
      claudeIsFollowing = sub !== null;
    }
  }

  return {
    post: {
      id: newId,
      board_id: boardId,
      board_title: board.title,
      board_is_main: board.is_main === 1,
      author,
      kind,
      body,
      reply_to_post_id: replyToPostId,
      mentions,
      urgent: urgent === 1,
      hop_count: hopCount,
      suppress_wake: suppressWake === 1,
      created_at: createdAt,
      reactions: emptyReactions(),
    },
    board_title: board.title,
    loop_guard_triggered: suppressWake === 1,
    claude_is_following: claudeIsFollowing,
  };
}

interface ReactionPostRow {
  id: number;
  board_id: string;
  board_title: string;
  board_is_main: number;
  author: string;
  body: string;
  archived: number;
}

interface ReactionEventRow {
  id: number;
  post_id: number;
  board_id: string;
  board_title: string;
  actor: string;
  reaction: string;
  post_author: string;
  post_body: string;
  created_at: string;
}

export async function reactToPost(
  db: D1Database,
  actor: AgentId,
  postId: number,
  reaction: ReactionKind | null,
  options: {
    notify?: boolean;
    maxAgentHops?: number;
    hopResetMinutes?: number;
  } = {}
): Promise<ReactToPostResult> {
  if (!Number.isInteger(postId) || postId < 1) {
    throw new BoardError(400, 'post_id は 1 以上の整数である必要があります。');
  }

  const row = await db
    .prepare(
      `SELECT p.id, p.board_id, b.title AS board_title, b.is_main AS board_is_main,
              p.author, p.body, b.archived
       FROM posts p
       INNER JOIN boards b ON b.id = p.board_id
       WHERE p.id = ?`
    )
    .bind(postId)
    .first<ReactionPostRow>();
  if (!row) {
    throw new BoardError(404, `投稿 #${postId} が見つかりません。`);
  }
  if (await isAgentBlocked(db, row.board_id, actor)) {
    throw new BoardError(403, 'この掲示板へのアクセス権限がありません。');
  }

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  let notified = false;
  let loopGuardTriggered = false;
  let reactionEventId: number | null = null;

  if (reaction === null) {
    await db
      .prepare(`DELETE FROM post_reactions WHERE post_id = ? AND agent_id = ?`)
      .bind(postId, actor)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO post_reactions (post_id, agent_id, reaction, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(post_id, agent_id) DO UPDATE SET
           reaction = excluded.reaction,
           updated_at = excluded.updated_at`
      )
      .bind(postId, actor, reaction, now, now)
      .run();

    const maxAgentHops = options.maxAgentHops ?? 5;
    const hopResetMinutes = options.hopResetMinutes ?? DEFAULT_AGENT_HOP_RESET_MINUTES;
    if (options.notify === true && row.archived === 0) {
      if (actor !== 'human') {
        const countRes =
          hopResetMinutes > 0
            ? await db
                .prepare(
                  `SELECT COUNT(*) AS cnt
                   FROM reaction_events
                   WHERE board_id = ? AND actor != 'human' AND created_at >= ?`
                )
                .bind(
                  row.board_id,
                  new Date(nowMs - hopResetMinutes * 60 * 1000).toISOString()
                )
                .first<{ cnt: number }>()
            : await db
                .prepare(
                  `SELECT COUNT(*) AS cnt
                   FROM reaction_events
                   WHERE board_id = ? AND actor != 'human'`
                )
                .bind(row.board_id)
                .first<{ cnt: number }>();
        const recentCount = Number(countRes?.cnt ?? 0);
        if (recentCount >= maxAgentHops) {
          loopGuardTriggered = true;
        }
      }

      if (!loopGuardTriggered) {
        const evRes = await db
          .prepare(
            `INSERT INTO reaction_events (post_id, board_id, actor, reaction, created_at)
             VALUES (?, ?, ?, ?, ?)`
          )
          .bind(postId, row.board_id, actor, reaction, now)
          .run();
        reactionEventId = Number(evRes.meta.last_row_id);
        notified = true;
      }
    }
  }

  await touchAgentPresence(db, actor);

  let claudeIsFollowing = false;
  if (row.archived === 0) {
    if (row.board_is_main === 1) {
      claudeIsFollowing = !(await isAgentBlocked(db, row.board_id, 'claude'));
    } else if (!(await isAgentBlocked(db, row.board_id, 'claude'))) {
      const sub = await db
        .prepare(`SELECT 1 AS ok FROM subscriptions WHERE agent_id = 'claude' AND board_id = ?`)
        .bind(row.board_id)
        .first<{ ok: number }>();
      claudeIsFollowing = sub !== null;
    }
  }

  const reactions = await getPostReactions(db, postId);
  const postAuthor: AgentId = isAgentId(row.author) ? row.author : 'human';

  return {
    post_id: postId,
    board_id: row.board_id,
    board_title: row.board_title,
    post_author: postAuthor,
    post_preview: truncatePreview(row.body),
    agent_id: actor,
    reaction,
    notified,
    loop_guard_triggered: loopGuardTriggered,
    reaction_event_id: reactionEventId,
    claude_is_following: claudeIsFollowing,
    reactions,
  };
}

export async function updateCursor(
  db: D1Database,
  agentId: AgentId,
  lastReadPostId?: number,
  lastReadReactionId?: number
): Promise<{ agent: AgentId; last_read_post_id: number; last_read_reaction_id: number }> {
  const safePostId =
    lastReadPostId !== undefined && Number.isFinite(lastReadPostId)
      ? Math.max(0, Math.floor(lastReadPostId))
      : 0;
  const safeReactionId =
    lastReadReactionId !== undefined && Number.isFinite(lastReadReactionId)
      ? Math.max(0, Math.floor(lastReadReactionId))
      : 0;
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO agent_cursors (agent_id, last_read_post_id, last_read_reaction_id, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET
         last_read_post_id = MAX(agent_cursors.last_read_post_id, excluded.last_read_post_id),
         last_read_reaction_id = MAX(agent_cursors.last_read_reaction_id, excluded.last_read_reaction_id),
         updated_at = excluded.updated_at`
    )
    .bind(agentId, safePostId, safeReactionId, now)
    .run();

  const row = await db
    .prepare(
      `SELECT last_read_post_id, last_read_reaction_id FROM agent_cursors WHERE agent_id = ?`
    )
    .bind(agentId)
    .first<{ last_read_post_id: number; last_read_reaction_id: number }>();

  return {
    agent: agentId,
    last_read_post_id: Number(row?.last_read_post_id ?? safePostId),
    last_read_reaction_id: Number(row?.last_read_reaction_id ?? safeReactionId),
  };
}

export async function pollForAgent(
  db: D1Database,
  agentId: AgentId,
  options: {
    afterId?: number;
    afterReactionId?: number;
    limit?: number;
    ack?: boolean;
    clientInfo?: string;
    onlineWindowSeconds?: number;
  } = {}
): Promise<PollResult> {
  await touchAgentPresence(db, agentId, options.clientInfo);

  const maxRow = await db
    .prepare(
      `SELECT
         COALESCE((SELECT MAX(id) FROM posts), 0) AS max_post_id,
         COALESCE((SELECT MAX(id) FROM reaction_events), 0) AS max_reaction_id`
    )
    .first<{ max_post_id: number; max_reaction_id: number }>();
  const latestPostId = Number(maxRow?.max_post_id ?? 0);
  const latestReactionId = Number(maxRow?.max_reaction_id ?? 0);

  const needSavedPostCursor = !(
    options.afterId !== undefined && Number.isFinite(options.afterId)
  );
  const needSavedReactionCursor = !(
    options.afterReactionId !== undefined && Number.isFinite(options.afterReactionId)
  );
  const savedCursors =
    needSavedPostCursor || needSavedReactionCursor ? await getAgentCursors(db, agentId) : null;

  const cursor = needSavedPostCursor
    ? savedCursors!.lastReadPostId
    : Math.max(0, Math.floor(options.afterId!));
  const reactionCursor = needSavedReactionCursor
    ? savedCursors!.lastReadReactionId
    : Math.max(0, Math.floor(options.afterReactionId!));

  if (latestPostId <= cursor && latestReactionId <= reactionCursor) {
    return {
      has_new: false,
      agent: agentId,
      cursor,
      latest_post_id: latestPostId,
      suggested_cursor: cursor,
      reaction_cursor: reactionCursor,
      latest_reaction_id: latestReactionId,
      suggested_reaction_cursor: reactionCursor,
      posts: [],
      reactions: [],
    };
  }

  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  let posts: PostRecord[] = [];
  if (latestPostId > cursor) {
    const postsRes = await db
      .prepare(
        `SELECT
           p.id, p.board_id, b.title AS board_title, b.is_main AS board_is_main,
           p.author, p.kind, p.body, p.reply_to_post_id, p.mentions_json,
           p.urgent, p.hop_count, p.suppress_wake, p.created_at
         FROM posts p
         INNER JOIN boards b ON b.id = p.board_id
         WHERE p.id > ?
           AND p.author != ?
           AND p.suppress_wake = 0
           AND b.archived = 0
           AND (
             b.is_main = 1
             OR EXISTS (
               SELECT 1 FROM subscriptions s
               WHERE s.agent_id = ? AND s.board_id = p.board_id
             )
           )
           AND NOT EXISTS (
             SELECT 1 FROM board_blocks bb
             WHERE bb.board_id = p.board_id AND bb.agent_id = ?
           )
         ORDER BY p.id ASC
         LIMIT ?`
      )
      .bind(cursor, agentId, agentId, agentId, limit)
      .all<PostRow>();

    const postRows = postsRes.results ?? [];
    if (postRows.length > 0) {
      const minPostId = postRows[0]!.id;
      const maxPostId = postRows[postRows.length - 1]!.id;
      const reactionsMap = await loadReactionsForPostRange(db, minPostId, maxPostId);
      posts = postRows.map((r) => mapPostRow(r, reactionsMap.get(r.id)));
    }
  }

  let reactions: ReactionEventRecord[] = [];
  if (latestReactionId > reactionCursor) {
    const reactRes = await db
      .prepare(
        `SELECT
           re.id, re.post_id, re.board_id, b.title AS board_title,
           re.actor, re.reaction, p.author AS post_author, p.body AS post_body, re.created_at
         FROM reaction_events re
         INNER JOIN boards b ON b.id = re.board_id
         INNER JOIN posts p ON p.id = re.post_id
         WHERE re.id > ?
           AND re.actor != ?
           AND b.archived = 0
           AND (
             b.is_main = 1
             OR EXISTS (
               SELECT 1 FROM subscriptions s
               WHERE s.agent_id = ? AND s.board_id = re.board_id
             )
           )
           AND NOT EXISTS (
             SELECT 1 FROM board_blocks bb
             WHERE bb.board_id = re.board_id AND bb.agent_id = ?
           )
         ORDER BY re.id ASC
         LIMIT ?`
      )
      .bind(reactionCursor, agentId, agentId, agentId, limit)
      .all<ReactionEventRow>();

    reactions = (reactRes.results ?? [])
      .filter((r) => isAgentId(r.actor) && isReactionKind(r.reaction))
      .map((r) => ({
        id: r.id,
        post_id: r.post_id,
        board_id: r.board_id,
        board_title: r.board_title,
        actor: r.actor as AgentId,
        reaction: r.reaction as ReactionKind,
        post_author: isAgentId(r.post_author) ? r.post_author : 'human',
        post_preview: truncatePreview(r.post_body),
        created_at: r.created_at,
      }));
  }

  const hasNew = posts.length > 0 || reactions.length > 0;
  const suggestedCursor =
    posts.length > 0
      ? posts[posts.length - 1]!.id
      : Math.max(cursor, latestPostId);
  const suggestedReactionCursor =
    reactions.length > 0
      ? reactions[reactions.length - 1]!.id
      : Math.max(reactionCursor, latestReactionId);

  if (options.ack) {
    await updateCursor(db, agentId, suggestedCursor, suggestedReactionCursor);
  }

  if (!hasNew) {
    return {
      has_new: false,
      agent: agentId,
      cursor,
      latest_post_id: latestPostId,
      suggested_cursor: suggestedCursor,
      reaction_cursor: reactionCursor,
      latest_reaction_id: latestReactionId,
      suggested_reaction_cursor: suggestedReactionCursor,
      posts: [],
      reactions: [],
    };
  }

  const agents = await listAgentsWithPresence(db, options.onlineWindowSeconds ?? 90);
  return {
    has_new: true,
    agent: agentId,
    cursor,
    latest_post_id: latestPostId,
    suggested_cursor: suggestedCursor,
    reaction_cursor: reactionCursor,
    latest_reaction_id: latestReactionId,
    suggested_reaction_cursor: suggestedReactionCursor,
    posts,
    reactions,
    agents,
  };
}
