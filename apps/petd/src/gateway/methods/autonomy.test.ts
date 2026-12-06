import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MethodRegistry } from '../registry.js';
import { registerAutonomyMethods } from './autonomy.js';
import { AutonomyService } from '../../autonomy/service.js';
import type { PetdConfig } from '../../kernel/config.js';

const NOW = new Date(2026, 11, 6, 14, 0, 0).getTime();

function makeConfig(): PetdConfig['autonomy'] {
  return {
    enabled: true,
    intervalMinutes: 20,
    minIdleMinutes: 10,
    maxPerHour: 3,
    maxPerDay: 20,
    tokenBudgetPerDay: 200_000,
    quietHours: { enabled: true, start: '23:00', end: '07:00' },
  };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autonomy-method-'));
  const svc = new AutonomyService({
    config: () => makeConfig(),
    chat: {
      getSession: (id: string) => ({ id }) as never,
      createSession: () => ({ id: 's-self' }) as never,
      send: async () => ({
        session: { id: 's-self' },
        assistantMessage: { content: '我把待办补全了。' },
        reply: { text: '我把待办补全了。', model: 'm', usage: { promptTokens: 100, completionTokens: 20 } },
        tools: [],
      }) as never,
      lastActivityAt: () => NOW - 30 * 60_000,
    },
    file: path.join(dir, 'autonomy.json'),
    now: () => NOW,
    armTimers: false,
  });
  svc.ensure();
  const reg = new MethodRegistry();
  registerAutonomyMethods(reg, { autonomy: svc });
  return { svc, reg };
}

test('注册 3 个 autonomy.* 方法', () => {
  const { reg } = setup();
  const names = reg.names().filter((n) => n.startsWith('autonomy.')).sort();
  assert.deepEqual(names, ['autonomy.journal', 'autonomy.run', 'autonomy.status']);
  assert.equal(reg.get('autonomy.status')!.descriptor.scope, 'read');
  assert.equal(reg.get('autonomy.journal')!.descriptor.scope, 'read');
  assert.equal(reg.get('autonomy.run')!.descriptor.scope, 'write');
  assert.equal(reg.get('autonomy.run')!.descriptor.dangerous, undefined);
});

test('autonomy.status 返回开关与今日统计', async () => {
  const { reg } = setup();
  const r = (await reg.get('autonomy.status')!.handler({}, {} as never)) as { enabled: boolean; today: { count: number } };
  assert.equal(r.enabled, true);
  assert.equal(r.today.count, 0);
});

test('autonomy.run 执行一次并出现在 journal', async () => {
  const { reg } = setup();
  const run = (await reg.get('autonomy.run')!.handler({ reason: '测试' }, {} as never)) as { summary: string; tokens: number };
  assert.match(run.summary, /待办/);
  assert.equal(run.tokens, 120);
  const list = (await reg.get('autonomy.journal')!.handler({ limit: 5 }, {} as never)) as { actions: unknown[] };
  assert.equal(list.actions.length, 1);
});

test('journal 的 limit 被收窄到 1..100', async () => {
  const { reg } = setup();
  await reg.get('autonomy.run')!.handler({}, {} as never);
  const list = (await reg.get('autonomy.journal')!.handler({ limit: 1000 }, {} as never)) as { actions: unknown[] };
  assert.ok(list.actions.length <= 100);
});
