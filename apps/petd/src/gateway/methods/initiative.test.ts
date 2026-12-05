/**
 * initiative.* 方法：注册、范围、手动开口透传。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MethodRegistry } from '../registry.js';
import { registerInitiativeMethods } from './initiative.js';
import type { InitiativeService } from '../../initiative/service.js';
import type { GatewayContext } from '@petd/protocol';

function harness(): { reg: MethodRegistry; calls: string[] } {
  const calls: string[] = [];
  const initiative = {
    status: () => ({
      enabled: true,
      running: true,
      tickMs: 60_000,
      minIdleMinutes: 10,
      minGapMinutes: 15,
      maxPerHour: 4,
      quietHours: { enabled: true, start: '23:00', end: '07:00' },
      idleMs: 120_000,
      quietMs: 1_200_000,
      lastSpokeAt: 123,
      spokeLastHour: 1,
      lastReason: '主人安静了 20 分钟',
      lastError: null,
      counters: { ticks: 5, spoken: 1, skipped: 4 },
    }),
    speakNow: async (reason: string) => {
      calls.push(`speakNow:${reason}`);
      return {
        session: { id: 's-1' },
        assistantMessage: { role: 'assistant', content: '在呢。', ts: 't' },
        reply: { text: '在呢。', model: 'fake', usage: { promptTokens: 3, completionTokens: 1, totalTokens: 4 } },
        tools: [],
        speech: null,
      };
    },
  } as unknown as InitiativeService;
  const reg = new MethodRegistry();
  registerInitiativeMethods(reg, { initiative });
  return { reg, calls };
}

const ctx: GatewayContext = {
  sessionId: 's-init',
  client: { name: 'test', version: '0.0.0' },
  signal: new AbortController().signal,
  startedAt: 0,
};

test('注册 initiative.status（read）与 initiative.speak（write、非幂等）', () => {
  const { reg } = harness();
  const names = reg.names().filter((n) => n.startsWith('initiative.'));
  assert.deepEqual(names.sort(), ['initiative.speak', 'initiative.status']);
  assert.equal(reg.get('initiative.status')?.descriptor.scope, 'read');
  const speak = reg.get('initiative.speak');
  assert.equal(speak?.descriptor.scope, 'write');
  assert.equal(speak?.descriptor.idempotent, false);
  assert.equal(speak?.descriptor.timeoutMs, 120_000);
});

test('initiative.status 原样透传', async () => {
  const { reg } = harness();
  const res = (await reg.get('initiative.status')!.handler({}, ctx)) as { counters: { spoken: number }; quietHours: { start: string } };
  assert.equal(res.counters.spoken, 1);
  assert.equal(res.quietHours.start, '23:00');
});

test('initiative.speak 调用 speakNow 并返回文本', async () => {
  const { reg, calls } = harness();
  const res = (await reg.get('initiative.speak')!.handler({ reason: 'manual' }, ctx)) as { sessionId: string; text: string };
  assert.deepEqual(calls, ['speakNow:manual']);
  assert.equal(res.sessionId, 's-1');
  assert.equal(res.text, '在呢。');
});

test('initiative.speak 不传 reason 时默认 manual', async () => {
  const { reg, calls } = harness();
  await reg.get('initiative.speak')!.handler({}, ctx);
  assert.deepEqual(calls, ['speakNow:manual']);
});
