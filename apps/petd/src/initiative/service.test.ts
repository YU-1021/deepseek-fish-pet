/**
 * InitiativeService 测试：什么时候该主动开口、冷却/上限/夜间安静、手动开口与失败兜底。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../kernel/config.js';
import type { ChatService } from '../chat/service.js';
import { InitiativeService, inQuietHours } from './service.js';

type FakeChat = Pick<ChatService, 'proactive' | 'lastActivityAt'>;

function makeChat(lastActivityAt: number, opts: { fail?: boolean } = {}): { chat: FakeChat; calls: Array<Record<string, unknown>> } {
  const calls: Array<Record<string, unknown>> = [];
  const chat: FakeChat = {
    lastActivityAt: () => lastActivityAt,
    proactive: async (input) => {
      calls.push(input as Record<string, unknown>);
      if (opts.fail) throw new Error('模型抽风了');
      return {
        session: { id: 's-1' } as never,
        assistantMessage: { role: 'assistant', content: '嗨，我来找你聊天啦。', ts: '2026-01-01T00:00:00.000Z' },
        reply: { text: '嗨，我来找你聊天啦。', model: 'fake', usage: { totalTokens: 3 } } as never,
        tools: [],
        speech: null,
      };
    },
  };
  return { chat, calls };
}

function makeService(overrides: {
  lastActivityAt?: number;
  cfg?: Partial<typeof DEFAULT_CONFIG.initiative>;
  now?: () => number;
  idle?: number;
  paused?: boolean;
  chatFail?: boolean;
} = {}) {
  let clock = overrides.now ? overrides.now() : new Date(2026, 5, 1, 12, 0, 0).getTime();
  const { chat, calls } = makeChat(overrides.lastActivityAt ?? clock - 20 * 60_000, { fail: overrides.chatFail === true });
  const events: string[] = [];
  const service = new InitiativeService({
    config: () => ({ ...DEFAULT_CONFIG.initiative, enabled: true, ...overrides.cfg }),
    chat,
    idleProvider: () => overrides.idle ?? -1,
    paused: () => overrides.paused === true,
    publish: (event) => events.push(event),
    armTimers: false,
    now: () => clock,
  });
  return {
    service,
    calls,
    events,
    setClock: (at: number) => {
      clock = at;
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

test('总开关关闭：一次都不开口', async () => {
  const { service, calls } = makeService({ cfg: { enabled: false } });
  const r = await service.tick();
  assert.equal(r.spoken, false);
  assert.equal(r.reason, 'disabled');
  assert.equal(calls.length, 0);
});

test('主人刚说过话（安静不够久）不开口', async () => {
  const h = makeService({ lastActivityAt: Date.now() });
  const r = await h.service.tick();
  assert.equal(r.reason, 'not-idle');
  assert.equal(h.calls.length, 0);
});

test('安静够久：开口一次，发 initiative.spoke，计数与最近时间更新', async () => {
  const h = makeService();
  const r = await h.service.tick();
  assert.equal(r.spoken, true);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.events, ['initiative.spoke']);
  const status = h.service.status();
  assert.equal(status.counters.spoken, 1);
  assert.equal(status.spokeLastHour, 1);
  assert.ok(status.lastSpokeAt !== null);
});

test('冷却：刚说完立刻 tick 不会再说', async () => {
  const h = makeService({ cfg: { minGapMinutes: 15 } });
  await h.service.tick();
  h.advance(60_000);
  const r = await h.service.tick();
  assert.equal(r.reason, 'cooldown');
  assert.equal(h.calls.length, 1);
});

test('每小时上限：冷却过了也会被上限拦住', async () => {
  const h = makeService({ cfg: { minGapMinutes: 1, maxPerHour: 1 } });
  await h.service.tick();
  h.advance(5 * 60_000);
  const r = await h.service.tick();
  assert.equal(r.reason, 'rate-limit');
  assert.equal(h.calls.length, 1);
});

test('夜间安静时段不开口', async () => {
  const late = new Date(2026, 5, 1, 23, 30, 0).getTime();
  const h = makeService({ now: () => late, cfg: { quietHours: { enabled: true, start: '23:00', end: '07:00' } } });
  const r = await h.service.tick();
  assert.equal(r.reason, 'quiet-hours');
  assert.equal(h.calls.length, 0);
});

test('运行暂停时不开口', async () => {
  const h = makeService({ paused: true });
  const r = await h.service.tick();
  assert.equal(r.reason, 'paused');
});

test('手动开口不受冷却/空闲限制；失败只记 lastError', async () => {
  const h = makeService({ lastActivityAt: Date.now(), cfg: { enabled: false } });
  const r = await h.service.speakNow('manual');
  assert.equal(r.assistantMessage.content, '嗨，我来找你聊天啦。');
  assert.equal(h.calls.length, 1);
  assert.equal(h.events.at(-1), 'initiative.spoke');

  const bad = makeService({ chatFail: true });
  await bad.service.tick();
  assert.match(String(bad.service.status().lastError), /模型抽风了/);
  assert.equal(bad.service.status().counters.spoken, 0);
});

test('inQuietHours：跨午夜与普通时段', () => {
  const at = (h: number, m = 0) => new Date(2026, 5, 1, h, m, 0).getTime();
  assert.equal(inQuietHours(at(23, 30), '23:00', '07:00'), true);
  assert.equal(inQuietHours(at(0, 30), '23:00', '07:00'), true);
  assert.equal(inQuietHours(at(12, 0), '23:00', '07:00'), false);
  assert.equal(inQuietHours(at(9, 0), '08:00', '12:00'), true);
  assert.equal(inQuietHours(at(12, 0), '08:00', '12:00'), false);
  assert.equal(inQuietHours(at(9, 0), 'bad', '12:00'), false);
});
