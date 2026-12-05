/**
 * initiative.* 网关方法：主动聊天的状态与手动触发。
 * 阈值/夜间安静等策略在 config.initiative，和这里的方法分开。
 */
import { Type } from '@sinclair/typebox';
import type { MethodRegistry } from '../registry.js';
import type { InitiativeService } from '../../initiative/service.js';

export interface InitiativeMethodDeps {
  initiative: InitiativeService;
}

const QuietHours = Type.Object({
  enabled: Type.Boolean(),
  start: Type.String({ maxLength: 10 }),
  end: Type.String({ maxLength: 10 }),
});

const InitiativeStatus = Type.Object({
  enabled: Type.Boolean(),
  running: Type.Boolean(),
  tickMs: Type.Number(),
  minIdleMinutes: Type.Number(),
  minGapMinutes: Type.Number(),
  maxPerHour: Type.Number(),
  quietHours: QuietHours,
  idleMs: Type.Number(),
  quietMs: Type.Number(),
  lastSpokeAt: Type.Union([Type.Number(), Type.Null()]),
  spokeLastHour: Type.Number(),
  lastReason: Type.Union([Type.String(), Type.Null()]),
  lastError: Type.Union([Type.String(), Type.Null()]),
  counters: Type.Object({ ticks: Type.Number(), spoken: Type.Number(), skipped: Type.Number() }),
});

export function registerInitiativeMethods(reg: MethodRegistry, deps: InitiativeMethodDeps): void {
  reg.register(
    {
      name: 'initiative.status',
      scope: 'read',
      description: '主动聊天状态：开关、空闲时长、最近开口时间、每小时次数、上次原因',
      params: Type.Object({}),
      result: InitiativeStatus,
    },
    () => deps.initiative.status(),
  );

  reg.register(
    {
      name: 'initiative.speak',
      scope: 'write',
      description: '让她现在主动开口说一句（会调模型；不受空闲/冷却限制，仍受总开关与暂停控制）',
      params: Type.Object({ reason: Type.Optional(Type.String({ maxLength: 200 })) }),
      result: Type.Object({
        sessionId: Type.String(),
        text: Type.String(),
        usage: Type.Object({ promptTokens: Type.Optional(Type.Number()), completionTokens: Type.Optional(Type.Number()), totalTokens: Type.Optional(Type.Number()) }),
      }),
      timeoutMs: 120_000,
      idempotent: false,
    },
    async (params) => {
      const p = (params ?? {}) as { reason?: unknown };
      const r = await deps.initiative.speakNow(typeof p.reason === 'string' ? p.reason : 'manual');
      return { sessionId: r.session.id, text: r.assistantMessage.content, usage: r.reply.usage };
    },
  );
}
