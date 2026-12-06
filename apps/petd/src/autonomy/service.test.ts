import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AutonomyService, selfTaskPrompt } from './service.js';
import { PetdError } from '@petd/protocol';
import type { AutonomyAction } from './service.js';
import type { PetdConfig } from '../kernel/config.js';

const NOW = new Date(2026, 11, 6, 14, 0, 0).getTime(); // 2026-12-06 14:00 本地

function makeConfig(over: Partial<PetdConfig['autonomy']> = {}): PetdConfig['autonomy'] {
  return {
    enabled: true,
    intervalMinutes: 20,
    minIdleMinutes: 10,
    maxPerHour: 3,
    maxPerDay: 20,
    tokenBudgetPerDay: 200_000,
    quietHours: { enabled: true, start: '23:00', end: '07:00' },
    ...over,
  };
}

function makeService(over: Partial<PetdConfig['autonomy']> = {}, extra: { lastActivityAt?: () => number; send?: () => unknown } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autonomy-test-'));
  const events: Array<{ event: string; data: unknown }> = [];
  const sent: string[] = [];
  const chat = {
    getSession(id: string) {
      if (id === 's-self') return { id: 's-self' } as never;
      throw new PetdError('E_NOT_FOUND', '会话不存在');
    },
    createSession(title?: string) {
      sent.push('create:' + (title ?? ''));
      return { id: 's-self', title: title ?? '会话' } as never;
    },
    async send(input: { sessionId?: string; text: string }) {
      sent.push('send:' + input.text.slice(0, 20));
      const result = extra.send ? extra.send() : null;
      if (result instanceof Error) throw result;
      return {
        session: { id: input.sessionId ?? 's-self' },
        userMessage: { id: 'u1', role: 'user', content: input.text },
        assistantMessage: { id: 'a1', role: 'assistant', content: '我整理了 memory/ 里的笔记，记下两条待办。' },
        reply: { text: '我整理了 memory/ 里的笔记，记下两条待办。', model: 'deepseek-flash', usage: { promptTokens: 1000, completionTokens: 120, totalTokens: 1120 } },
        tools: [],
      } as never;
    },
    lastActivityAt: extra.lastActivityAt ?? (() => NOW - 30 * 60_000),
  };
  const svc = new AutonomyService({
    config: () => makeConfig(over),
    chat: chat as never,
    file: path.join(dir, 'autonomy.json'),
    publish: (event, data) => events.push({ event, data }),
    logger: { warn() {}, info() {} },
    now: () => NOW,
    armTimers: false,
  });
  return { svc, events, sent, dir };
}

test('selfTaskPrompt：包含禁止项与上次摘要', () => {
  const text = selfTaskPrompt({ reason: '主人安静了 30 分钟', todayCount: 2, lastSummary: '整理了两条笔记' });
  assert.match(text, /禁止/);
  assert.match(text, /整理了两条笔记/);
  assert.match(text, /自己做过 2 次/);
});

test('selfTaskPrompt：允许提议技能/起草插件，但只能提议不能自己装', () => {
  const text = selfTaskPrompt({ reason: '主人安静了 30 分钟', todayCount: 0 });
  assert.match(text, /propose_learning/);
  assert.match(text, /plugin-drafts/);
  assert.match(text, /只能「提议」或「写草稿」/);
  assert.match(text, /安装或启用插件/);
});

test('没开时 runNow 抛 E_UNAVAILABLE', async () => {
  const { svc } = makeService({ enabled: false });
  await assert.rejects(() => svc.runNow(), (e: unknown) => e instanceof PetdError && /自主活动没开/.test((e as Error).message));
});

test('tick：没开时跳过且不花 token', async () => {
  const { svc, sent } = makeService({ enabled: false });
  svc.ensure();
  const r = await svc.tick();
  assert.equal(r.ran, false);
  assert.equal(r.reason, 'disabled');
  assert.equal(sent.length, 0);
  assert.equal(svc.status().today.count, 0);
});

test('tick：主人不空闲时跳过', async () => {
  const { svc } = makeService({}, { lastActivityAt: () => NOW - 2 * 60_000 });
  svc.ensure();
  const r = await svc.tick();
  assert.equal(r.ran, false);
  assert.equal(r.reason, 'not-idle');
});

test('tick：空闲够了就做事，记录流水并广播', async () => {
  const { svc, events, dir } = makeService();
  svc.ensure();
  const r = await svc.tick();
  assert.equal(r.ran, true);
  assert.match(r.reason, /主人安静了 \d+ 分钟/);
  const status = svc.status();
  assert.equal(status.today.count, 1);
  assert.equal(status.today.tokens, 1120);
  assert.equal(status.lastSummary, '我整理了 memory/ 里的笔记，记下两条待办。');
  assert.ok(events.some((e) => e.event === 'autonomy.action'));
  const journal = svc.journal();
  assert.equal(journal.length, 1);
  assert.equal(journal[0]?.ok, true);
  assert.ok(fs.existsSync(path.join(dir, 'autonomy.json')));
});

test('每小时上限：第二次跳过', async () => {
  const { svc } = makeService({ maxPerHour: 1 });
  svc.ensure();
  assert.equal((await svc.tick()).ran, true);
  const r = await svc.tick();
  assert.equal(r.ran, false);
  assert.equal(r.reason, 'rate-limit');
});

test('每日上限与 token 预算都会拦', async () => {
  const { svc: daySvc } = makeService({ maxPerDay: 1 });
  daySvc.ensure();
  assert.equal((await daySvc.tick()).ran, true);
  assert.equal((await daySvc.tick()).reason, 'day-limit');

  const { svc: budgetSvc } = makeService({ tokenBudgetPerDay: 500 });
  budgetSvc.ensure();
  assert.equal((await budgetSvc.tick()).ran, true); // 1120 tokens 超预算
  assert.equal((await budgetSvc.tick()).reason, 'budget');
});

test('夜间安静时不行动', async () => {
  const night = new Date(2026, 11, 6, 23, 30, 0).getTime();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autonomy-night-'));
  const svc = new AutonomyService({
    config: () => makeConfig(),
    chat: { getSession: () => ({ id: 's' }) as never, createSession: () => ({ id: 's' }) as never, send: async () => ({}) as never, lastActivityAt: () => night - 30 * 60_000 },
    file: path.join(dir, 'autonomy.json'),
    now: () => night,
    armTimers: false,
  });
  svc.ensure();
  assert.equal((await svc.tick()).reason, 'quiet-hours');
  await assert.rejects(() => svc.runNow(), (e: unknown) => e instanceof PetdError && /夜间安静/.test((e as Error).message));
});

test('失败：记录 ok=false 且 tick 不抛', async () => {
  const { svc } = makeService({}, { send: () => new Error('模型挂了') });
  svc.ensure();
  const r = await svc.tick();
  assert.equal(r.ran, false);
  assert.equal(r.reason, 'error');
  const journal = svc.journal();
  assert.equal(journal[0]?.ok, false);
  assert.equal(journal[0]?.error, '模型挂了');
  assert.equal(svc.status().lastError, '模型挂了');
});

test('状态落盘：重建实例可读回流水与计数', async () => {
  const { svc, dir } = makeService();
  svc.ensure();
  await svc.tick();
  const again = new AutonomyService({
    config: () => makeConfig(),
    chat: { getSession: () => ({ id: 's-self' }) as never, createSession: () => ({ id: 's-self' }) as never, send: async () => ({}) as never, lastActivityAt: () => NOW - 3600_000 },
    file: path.join(dir, 'autonomy.json'),
    now: () => NOW,
    armTimers: false,
  });
  const state = again.ensure();
  assert.equal(state.dayCount, 1);
  assert.equal(state.actions.length, 1);
  const list: AutonomyAction[] = again.journal();
  assert.ok(list[0]?.summary.includes('memory/'));
});

test('status：空闲/安静时长与开关', () => {
  const { svc } = makeService();
  svc.ensure();
  const s = svc.status();
  assert.equal(s.enabled, true);
  assert.equal(s.running, false);
  assert.equal(s.quietMs, 30 * 60_000);
  assert.equal(s.intervalMinutes, 20);
});
