/**
 * autonomy.* 网关方法：自主活动的状态、流水与手动触发。
 * 频率/预算/夜间安静等策略在 config.autonomy，和这里的方法分开。
 */
import { Type } from '@sinclair/typebox';
import type { MethodRegistry } from '../registry.js';
import type { AutonomyService } from '../../autonomy/service.js';

export interface AutonomyMethodDeps {
  autonomy: AutonomyService;
}

const QuietHours = Type.Object({
  enabled: Type.Boolean(),
  start: Type.String({ maxLength: 10 }),
  end: Type.String({ maxLength: 10 }),
});

const AutonomyStatus = Type.Object({
  enabled: Type.Boolean(),
  running: Type.Boolean(),
  tickMs: Type.Number(),
  intervalMinutes: Type.Number(),
  minIdleMinutes: Type.Number(),
  maxPerHour: Type.Number(),
  maxPerDay: Type.Number(),
  tokenBudgetPerDay: Type.Number(),
  quietHours: QuietHours,
  idleMs: Type.Number(),
  quietMs: Type.Number(),
  lastRunAt: Type.Union([Type.Number(), Type.Null()]),
  today: Type.Object({ count: Type.Number(), tokens: Type.Number() }),
  lastSummary: Type.Union([Type.String(), Type.Null()]),
  lastError: Type.Union([Type.String(), Type.Null()]),
  counters: Type.Object({ ticks: Type.Number(), actions: Type.Number(), skipped: Type.Number() }),
});

const AutonomyAction = Type.Object({
  at: Type.Number(),
  sessionId: Type.String(),
  summary: Type.String(),
  tokens: Type.Number(),
  ok: Type.Boolean(),
  error: Type.Optional(Type.String()),
});

export function registerAutonomyMethods(reg: MethodRegistry, deps: AutonomyMethodDeps): void {
  reg.register(
    {
      name: 'autonomy.status',
      scope: 'read',
      description: '自主活动状态：开关、空闲时长、今天做了几次/花了多少 token、上次做了什么',
      params: Type.Object({}),
      result: AutonomyStatus,
    },
    () => deps.autonomy.status(),
  );

  reg.register(
    {
      name: 'autonomy.journal',
      scope: 'read',
      description: '她最近自己做的事（新→旧，含摘要与 token）',
      params: Type.Object({ limit: Type.Optional(Type.Number({ minimum: 1, maximum: 100 })) }),
      result: Type.Object({ actions: Type.Array(AutonomyAction) }),
    },
    (params) => {
      const p = (params ?? {}) as { limit?: unknown };
      const limit = typeof p.limit === 'number' && Number.isFinite(p.limit) ? Math.floor(p.limit) : 20;
      return { actions: deps.autonomy.journal(limit) };
    },
  );

  reg.register(
    {
      name: 'autonomy.run',
      scope: 'write',
      description: '让她现在自己找一件小事做（会调模型和工具；不受空闲/间隔限制，仍受总开关、暂停、每日上限与预算控制）',
      params: Type.Object({ reason: Type.Optional(Type.String({ maxLength: 200 })) }),
      result: Type.Object({
        sessionId: Type.String(),
        summary: Type.String(),
        tokens: Type.Number(),
      }),
      timeoutMs: 180_000,
      idempotent: false,
    },
    async (params) => {
      const p = (params ?? {}) as { reason?: unknown };
      const r = await deps.autonomy.runNow(typeof p.reason === 'string' ? p.reason : 'manual');
      return { sessionId: r.sessionId, summary: r.summary, tokens: r.tokens };
    },
  );
}
