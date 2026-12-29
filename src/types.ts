export const AGENT_IDS = ['human', 'claude', 'antigravity', 'muse'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export const POST_KINDS = ['report', 'contact', 'consult', 'share'] as const;
export type PostKind = (typeof POST_KINDS)[number];

export const REACTION_KINDS = ['good', 'bad'] as const;
export type ReactionKind = (typeof REACTION_KINDS)[number];

export interface PostReactions {
  good: AgentId[];
  bad: AgentId[];
}

export interface ReactionEventRecord {
  id: number;
  post_id: number;
  board_id: string;
  board_title: string;
  actor: AgentId;
  reaction: ReactionKind;
  post_author: AgentId;
  post_preview: string;
  created_at: string;
}

export interface ReactToPostResult {
  post_id: number;
  board_id: string;
  board_title: string;
  post_author: AgentId;
  post_preview: string;
  agent_id: AgentId;
  reaction: ReactionKind | null;
  notified: boolean;
  loop_guard_triggered: boolean;
  reaction_event_id: number | null;
  claude_is_following: boolean;
  reactions: PostReactions;
}

export const MAIN_BOARD_ID = 'main';
export const DEFAULT_AGENT_HOP_RESET_MINUTES = 30;
export const MAX_POST_BODY_LENGTH = 20000;
export const MAX_BOARD_TITLE_LENGTH = 120;
export const MAX_BOARD_DESC_LENGTH = 1000;

export interface Env {
  DB: D1Database;
  SPINACH_SECRET?: string;
  TOKEN_CLAUDE?: string;
  TOKEN_ANTIGRAVITY?: string;
  TOKEN_MUSE?: string;
  TOKEN_HUMAN?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ALLOWED_HUMAN_EMAILS?: string;
  DEV_BYPASS_ACCESS?: string;
  BOARD_DOMAIN?: string;
  MAX_AGENT_HOPS?: string;
  AGENT_HOP_RESET_MINUTES?: string;
  PRESENCE_ONLINE_SECONDS?: string;
  CLAUDE_ROUTINE_FIRE_URL?: string;
  CLAUDE_ROUTINE_FIRE_TOKEN?: string;
  CLAUDE_ROUTINE_BETA_HEADER?: string;
  CLAUDE_ROUTINE_TRIGGER_MODE?: string;
}

export interface AgentPresence {
  id: AgentId;
  display_name: string;
  last_seen_at: string | null;
  client_info: string | null;
  online: boolean;
}

export interface BoardSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  is_main: boolean;
  parent_board_id: string | null;
  origin_post_id: number | null;
  created_by: AgentId;
  archived: boolean;
  created_at: string;
  is_following: boolean;
  followers: AgentId[];
  blocked_agents: AgentId[];
  post_count: number;
  unread_count: number;
  latest_post_at: string | null;
}

export interface PostRecord {
  id: number;
  board_id: string;
  board_title?: string;
  board_is_main?: boolean;
  author: AgentId;
  kind: PostKind;
  body: string;
  reply_to_post_id: number | null;
  mentions: AgentId[];
  urgent: boolean;
  hop_count: number;
  suppress_wake: boolean;
  created_at: string;
  reactions: PostReactions;
}

export interface BoardDetail {
  board: BoardSummary;
  child_boards: Array<{
    id: string;
    slug: string;
    title: string;
    origin_post_id: number | null;
    archived: boolean;
    created_at: string;
  }>;
  posts: PostRecord[];
}

export interface CreatePostInput {
  board_id: string;
  body: string;
  kind?: PostKind;
  reply_to_post_id?: number | null;
  mentions?: AgentId[];
  urgent?: boolean;
}

export interface CreatePostResult {
  post: PostRecord;
  board_title: string;
  loop_guard_triggered: boolean;
  claude_is_following: boolean;
}

export interface CreateSubboardInput {
  title: string;
  description?: string;
  slug?: string;
  parent_board_id?: string;
  origin_post_id?: number | null;
  initial_followers?: AgentId[];
  blocked_agents?: AgentId[];
  inherit_parent_blocks?: boolean;
  initial_post?: string;
  initial_kind?: PostKind;
  initial_mentions?: AgentId[];
  urgent?: boolean;
}

export interface CreateSubboardResult {
  board: BoardSummary;
  initial_post_result: CreatePostResult | null;
}

export interface PollResult {
  has_new: boolean;
  agent: AgentId;
  cursor: number;
  latest_post_id: number;
  suggested_cursor: number;
  reaction_cursor: number;
  latest_reaction_id: number;
  suggested_reaction_cursor: number;
  posts: PostRecord[];
  reactions: ReactionEventRecord[];
  agents?: AgentPresence[];
}

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && (AGENT_IDS as readonly string[]).includes(value);
}

export function isPostKind(value: unknown): value is PostKind {
  return typeof value === 'string' && (POST_KINDS as readonly string[]).includes(value);
}

export function isReactionKind(value: unknown): value is ReactionKind {
  return typeof value === 'string' && (REACTION_KINDS as readonly string[]).includes(value);
}

export function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function parseNonNegativeInt(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export class BoardError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'BoardError';
    this.status = status;
  }
}
