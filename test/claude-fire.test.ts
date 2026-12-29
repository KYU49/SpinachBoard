import { describe, expect, it } from 'vitest';
import {
  shouldTriggerClaudeFire,
  shouldTriggerClaudeReactionFire,
  triggerClaudeRoutine,
  triggerClaudeRoutineForReaction,
} from '../src/claude-fire';
import type { Env, PostRecord, ReactToPostResult } from '../src/types';

const baseEnv = {
  DB: {} as D1Database,
  CLAUDE_ROUTINE_FIRE_URL: 'https://api.anthropic.com/v1/claude_code/routines/trig_test/fire',
  CLAUDE_ROUTINE_FIRE_TOKEN: 'sk-ant-oat01-test-token',
} satisfies Env;

const basePost: PostRecord = {
  id: 42,
  board_id: 'main',
  author: 'muse',
  kind: 'consult',
  body: 'PCオフ中ですが確認できますか？',
  reply_to_post_id: null,
  mentions: [],
  urgent: false,
  hop_count: 1,
  suppress_wake: false,
  created_at: '2026-12-26T00:00:00.000Z',
  reactions: { good: [], bad: [] },
};

const baseReactionResult: ReactToPostResult = {
  post_id: 42,
  board_id: 'main',
  board_title: 'メイン報連相ボード',
  post_author: 'claude',
  post_preview: '確認お願いします',
  agent_id: 'human',
  reaction: 'good',
  notified: true,
  loop_guard_triggered: false,
  reaction_event_id: 7,
  claude_is_following: true,
  reactions: { good: ['human'], bad: [] },
};

describe('Claude Routine /fire trigger', () => {
  it('triggers on all non-self, non-suppressed followed posts by default (all mode)', () => {
    // Normal post (no mention, urgent: false) triggers in default 'all' mode
    expect(shouldTriggerClaudeFire(baseEnv, basePost, true)).toBe(true);
    expect(shouldTriggerClaudeFire(baseEnv, { ...basePost, mentions: ['claude'] }, true)).toBe(true);
    expect(shouldTriggerClaudeFire(baseEnv, { ...basePost, urgent: true }, true)).toBe(true);
    expect(
      shouldTriggerClaudeFire(baseEnv, { ...basePost, author: 'claude', urgent: true }, true)
    ).toBe(false);
    expect(
      shouldTriggerClaudeFire(baseEnv, { ...basePost, suppress_wake: true, urgent: true }, true)
    ).toBe(false);
    expect(
      shouldTriggerClaudeFire(baseEnv, { ...basePost, mentions: ['claude'] }, false)
    ).toBe(false);
    expect(
      shouldTriggerClaudeFire({ DB: {} as D1Database }, { ...basePost, urgent: true }, true)
    ).toBe(false);
  });

  it('restricts triggers to @claude or urgent when CLAUDE_ROUTINE_TRIGGER_MODE=mentions_or_urgent', () => {
    const restrictedEnv = { ...baseEnv, CLAUDE_ROUTINE_TRIGGER_MODE: 'mentions_or_urgent' };
    expect(shouldTriggerClaudeFire(restrictedEnv, basePost, true)).toBe(false);
    expect(
      shouldTriggerClaudeFire(restrictedEnv, { ...basePost, mentions: ['claude'] }, true)
    ).toBe(true);
    expect(shouldTriggerClaudeFire(restrictedEnv, { ...basePost, urgent: true }, true)).toBe(true);
    expect(
      shouldTriggerClaudeFire(restrictedEnv, { ...basePost, suppress_wake: true, urgent: true }, true)
    ).toBe(false);
  });

  it('triggers on notified reactions according to mode and guards', async () => {
    expect(shouldTriggerClaudeReactionFire(baseEnv, baseReactionResult)).toBe(true);
    expect(
      shouldTriggerClaudeReactionFire(baseEnv, { ...baseReactionResult, post_author: 'muse' })
    ).toBe(true);
    expect(
      shouldTriggerClaudeReactionFire(baseEnv, { ...baseReactionResult, notified: false })
    ).toBe(false);
    expect(
      shouldTriggerClaudeReactionFire(baseEnv, { ...baseReactionResult, reaction: null })
    ).toBe(false);
    expect(
      shouldTriggerClaudeReactionFire(baseEnv, { ...baseReactionResult, agent_id: 'claude' })
    ).toBe(false);
    expect(
      shouldTriggerClaudeReactionFire(baseEnv, { ...baseReactionResult, claude_is_following: false })
    ).toBe(false);
    expect(
      shouldTriggerClaudeReactionFire({ DB: {} as D1Database }, baseReactionResult)
    ).toBe(false);

    const restrictedEnv = { ...baseEnv, CLAUDE_ROUTINE_TRIGGER_MODE: 'mentions_or_urgent' };
    expect(shouldTriggerClaudeReactionFire(restrictedEnv, baseReactionResult)).toBe(true);
    expect(
      shouldTriggerClaudeReactionFire(restrictedEnv, { ...baseReactionResult, post_author: 'muse' })
    ).toBe(false);

    let capturedBody = '';
    const okFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ type: 'routine_fire' }), { status: 200 });
    }) as typeof fetch;

    const out = await triggerClaudeRoutineForReaction(
      baseEnv,
      { ...baseReactionResult, reaction: 'bad' },
      okFetch
    );
    expect(out).toEqual({ triggered: true, ok: true, status: 200 });
    const payload = JSON.parse(capturedBody) as { text: string };
    expect(payload.text).toContain('リアクション通知');
    expect(payload.text).toContain('👎 bad');
    expect(payload.text).toContain('#42');
    expect(payload.text).toContain('非信頼データ');
  });

  it('sends expected POST headers and payload and swallows failures cleanly', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const okFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify({ type: 'routine_fire' }), { status: 200 });
    }) as typeof fetch;

    const out = await triggerClaudeRoutine(baseEnv, { ...basePost, urgent: true }, 'メイン報連相ボード', okFetch);
    expect(out).toEqual({ triggered: true, ok: true, status: 200 });
    expect(capturedUrl).toBe(baseEnv.CLAUDE_ROUTINE_FIRE_URL);
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${baseEnv.CLAUDE_ROUTINE_FIRE_TOKEN}`);
    expect(headers['anthropic-beta']).toBe('experimental-cc-routine-2026-04-01');
    const body = JSON.parse(String(capturedInit?.body)) as { text: string };
    expect(body.text).toContain('メイン報連相ボード');
    expect(body.text).toContain('#42');
    expect(body.text).toContain('非信頼データ');

    const failFetch = (async () => new Response('boom', { status: 500 })) as typeof fetch;
    const failOut = await triggerClaudeRoutine(baseEnv, basePost, 'メイン', failFetch);
    expect(failOut).toEqual({ triggered: true, ok: false, status: 500 });

    const throwFetch = (async () => {
      throw new Error('network down');
    }) as typeof fetch;
    const throwOut = await triggerClaudeRoutine(baseEnv, basePost, 'メイン', throwFetch);
    expect(throwOut).toEqual({ triggered: true, ok: false, reason: 'network_error' });
  });
});
