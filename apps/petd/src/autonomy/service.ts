/**
 * 自主活动（autonomy）：
 *   主人不在 / 安静一段时间后，她自己找一件小事做（花一点 token）。
 *   与 initiative（只聊天）不同：这一步会真的调工具动工作区/记忆/看屏，
 *   所以有每日/每小时上限、每日 token 预算、夜间安静，动作全部留痕。
 */
import fs from 'node:fs';
import path from 'node:path';
import { PetdError } from '@petd/protocol';
import type { ChatService } from '../chat/service.js';
import type { PetdConfig } from '../kernel/config.js';
import { inQuietHours } from '../initiative/service.js';

export interface AutonomyLogger {
  debug?(message: string, extra?: Record<string, unknown>): void;
  info?(message: string, extra?: Record<string, unknown>): void;
  warn?(message: string, extra?: Record<string, unknown>): void;
  error?(message: string, extra?: Record<string, unknown>): void;
}

export interface AutonomyOptions {
  config: () => PetdConfig['autonomy'];
  /** 只依赖聊天服务的三个方法，方便测试注入假实现 */
  chat: Pick<ChatService, 'send' | 'createSession' | 'getSession' | 'lastActivityAt'>;
  /** 动作流水与当日预算状态：home/state/autonomy.json */
  file: string;
  /** -1 = 不知道（没有 CUA 时） */
  idleProvider?: () => number;
  /** 运行被暂停时（用户点了暂停）不要行动 */
  paused?: () => boolean;
  publish?: (event: string, data?: unknown) => void;
  logger?: AutonomyLogger;
  now?: () => number;
  armTimers?: boolean;
  tickMs?: number;
}

export interface AutonomyAction {
  at: number;
  sessionId: string;
  summary: string;
  tokens: number;
  ok: boolean;
  error?: string;
}

export interface AutonomyState {
  version: 1;
  /** 她自己时间的专用会话 */
  sessionId: string | null;
  lastRunAt: number | null;
  /** 当日计数（跨天自动清零） */
  day: string;
  dayCount: number;
  dayTokens: number;
  actions: AutonomyAction[];
}

export interface AutonomyStatus {
  enabled: boolean;
  running: boolean;
  tickMs: number;
  intervalMinutes: number;
  minIdleMinutes: number;
  maxPerHour: number;
  maxPerDay: number;
  tokenBudgetPerDay: number;
  quietHours: { enabled: boolean; start: string; end: string };
  idleMs: number;
  quietMs: number;
  lastRunAt: number | null;
  today: { count: number; tokens: number };
  lastSummary: string | null;
  lastError: string | null;
  counters: { ticks: number; actions: number; skipped: number };
}

export interface AutonomyRunResult {
  ok: boolean;
  summary: string;
  sessionId: string;
  tokens: number;
}

const MAX_ACTIONS_KEPT = 100;
const MAX_SUMMARY_CHARS = 240;

/** 她自由活动时拿到的一次性任务书（不写进历史，避免越滚越长） */
export function selfTaskPrompt(input: { lastSummary?: string; todayCount: number; reason: string }): string {
  const lines = [
    '现在是你的自由时间，主人没有在跟你说话。你可以自己找一件小事做——只做一件，别开大工程。',
    '可以选（也可以自己想到的别的轻活）：',
    '- 整理工作区或 memory/ 里的东西（比如把散落的笔记归类、补一句摘要）',
    '- 回顾今天的日记或待办，给自己定一个小目标写进 self/',
    '- 看看游戏窗口现在是什么画面（只读；被挡住先别动，绝对不要点）',
    '- 把值得记住的事写进 memory/facts.md 或写进今天的日记',
    '- 给自己做点工具：用 propose_learning 工具提一个技能候选（kind 选 skill，写清名字、用途、步骤）',
    '- 或者起草一个插件包：只写到 workspace/plugin-drafts/<名字>/ 下（plugin.json + prompt.md + skills/<名字>/SKILL.md），这是草稿',
    '- 如果主人已经放开了自评/自装（工具列表里出现 review_learning、install_plugin_draft）：可以先 review_learning 自己评估候选、够好就批准；也可以把满足条件的草稿用 install_plugin_draft 装上——主人口径是「评估放宽一点」：只要具体、安全、用得上就批（拿不准先灰度），别动不动驳回；只有明显重复/明显不适用/碰红线才驳回',
    '- 或者发现有意思的事，就用一两句话跟主人说一声',
    '禁止：改代码/删文件/在主人没放开时安装或启用插件/改已有的技能或插件/花游戏资源/真点游戏/访问外网。',
    '注意：技能和插件默认只能「提议」或「写草稿」，装不装、用不用最终由主人决定；不要直接写 home/plugins/ 或正式 skills/（自装也要走 install_plugin_draft 工具）。',
    '做完用一两句话汇报你做了什么；如果这次决定什么都不做，就回「这次不做什么」。',
  ];
  if (input.lastSummary) lines.push(`你上次自己做的事：${input.lastSummary}`);
  lines.push(`今天你已经自己做过 ${input.todayCount} 次了。`);
  lines.push(`触发原因：${input.reason}。`);
  return lines.join('\n');
}

export class AutonomyService {
  private readonly options: AutonomyOptions;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private busy = false;
  private ticks = 0;
  private actionCount = 0;
  private skipped = 0;
  private lastError: string | null = null;
  private tickMs: number;
  private readonly now: () => number;
  private state: AutonomyState;

  constructor(options: AutonomyOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.tickMs = Math.max(30_000, options.tickMs ?? 60_000);
    this.state = this.emptyState();
  }

  /** 读/建状态文件（home/state/autonomy.json） */
  ensure(): AutonomyState {
    try {
      const raw = fs.readFileSync(this.options.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AutonomyState>;
      this.state = {
        version: 1,
        sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : null,
        lastRunAt: typeof parsed.lastRunAt === 'number' ? parsed.lastRunAt : null,
        day: typeof parsed.day === 'string' ? parsed.day : this.dayKey(),
        dayCount: typeof parsed.dayCount === 'number' ? parsed.dayCount : 0,
        dayTokens: typeof parsed.dayTokens === 'number' ? parsed.dayTokens : 0,
        actions: Array.isArray(parsed.actions) ? parsed.actions.filter(isAction).slice(0, MAX_ACTIONS_KEPT) : [],
      };
    } catch {
      this.state = this.emptyState();
    }
    this.rollDay();
    return this.snapshot();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    if (this.options.armTimers === false) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  status(): AutonomyStatus {
    const cfg = this.options.config();
    this.rollDay();
    const last = this.state.actions[0];
    return {
      enabled: cfg.enabled,
      running: this.running,
      tickMs: this.tickMs,
      intervalMinutes: cfg.intervalMinutes,
      minIdleMinutes: cfg.minIdleMinutes,
      maxPerHour: cfg.maxPerHour,
      maxPerDay: cfg.maxPerDay,
      tokenBudgetPerDay: cfg.tokenBudgetPerDay,
      quietHours: { ...cfg.quietHours },
      idleMs: this.idleMs(),
      quietMs: this.quietMs(),
      lastRunAt: this.state.lastRunAt,
      today: { count: this.state.dayCount, tokens: this.state.dayTokens },
      lastSummary: last?.summary ?? null,
      lastError: this.lastError,
      counters: { ticks: this.ticks, actions: this.actionCount, skipped: this.skipped },
    };
  }

  /** 最近自主动作（新→旧） */
  journal(limit = 20): AutonomyAction[] {
    return this.state.actions.slice(0, Math.max(1, Math.min(limit, MAX_ACTIONS_KEPT)));
  }

  /**
   * 手动让她现在自己找点事做：绕过「空闲门槛」和「间隔」，
   * 但总开关、暂停、每日次数/预算仍然拦——先判定再花钱。
   */
  async runNow(reason = 'manual'): Promise<AutonomyRunResult> {
    const cfg = this.options.config();
    const now = this.now();
    const decision = this.decide(cfg, now, { manual: true });
    if (!decision.ok) throw new PetdError('E_UNAVAILABLE', this.blockedMessage(cfg, decision.reason));
    if (this.busy) throw new PetdError('E_UNAVAILABLE', '她正在忙上一件事，等做完再叫');
    this.busy = true;
    try {
      return await this.runOnce(cfg, reason);
    } finally {
      this.busy = false;
    }
  }

  /** 定时检查一次 */
  async tick(): Promise<{ ran: boolean; reason: string }> {
    if (this.busy) return { ran: false, reason: 'busy' };
    this.ticks += 1;
    const cfg = this.options.config();
    const decision = this.decide(cfg, this.now());
    if (!decision.ok) {
      this.skipped += 1;
      return { ran: false, reason: decision.reason };
    }
    this.busy = true;
    try {
      await this.runOnce(cfg, decision.reason);
      return { ran: true, reason: decision.reason };
    } catch (e) {
      this.lastError = (e as Error).message;
      this.options.logger?.warn?.('自主活动失败（不影响运行）', { reason: decision.reason, error: this.lastError });
      return { ran: false, reason: 'error' };
    } finally {
      this.busy = false;
    }
  }

  private async runOnce(cfg: PetdConfig['autonomy'], reason: string): Promise<AutonomyRunResult> {
    const session = this.selfSession();
    const prompt = selfTaskPrompt({
      ...(this.state.actions[0]?.summary === undefined ? {} : { lastSummary: this.state.actions[0].summary }),
      todayCount: this.state.dayCount,
      reason,
    });
    try {
      const sent = await this.options.chat.send({ sessionId: session, text: prompt, speak: false });
      const tokens = (sent.reply.usage.promptTokens ?? 0) + (sent.reply.usage.completionTokens ?? 0);
      const summary = sent.assistantMessage.content.trim().slice(0, MAX_SUMMARY_CHARS);
      const at = this.now();
      const action: AutonomyAction = { at, sessionId: session, summary, tokens, ok: true };
      this.state.lastRunAt = at;
      this.state.dayCount += 1;
      this.state.dayTokens += tokens;
      this.state.actions = [action, ...this.state.actions].slice(0, MAX_ACTIONS_KEPT);
      this.save();
      this.actionCount += 1;
      this.lastError = null;
      this.options.logger?.info?.('她给自己找了点事做', {
        reason,
        sessionId: session,
        tokens,
        chars: summary.length,
        toolCalls: sent.tools.length,
      });
      this.options.publish?.('autonomy.action', {
        reason,
        sessionId: session,
        summary,
        tokens,
        toolCalls: sent.tools.length,
        today: this.state.dayCount,
      });
      return { ok: true, summary, sessionId: session, tokens };
    } catch (e) {
      const at = this.now();
      const error = (e as Error).message;
      this.lastError = error;
      this.state.lastRunAt = at;
      this.state.dayCount += 1;
      this.state.actions = [{ at, sessionId: session, summary: '', tokens: 0, ok: false, error }, ...this.state.actions].slice(
        0,
        MAX_ACTIONS_KEPT,
      );
      this.save();
      this.actionCount += 1;
      throw e;
    }
  }

  private selfSession(): string {
    if (this.state.sessionId) {
      try {
        const existing = this.options.chat.getSession(this.state.sessionId);
        if (existing) return existing.id;
      } catch {
        /* 会话被删了就重建 */
      }
    }
    const created = this.options.chat.createSession('她自己的时间', 'autonomy');
    this.state.sessionId = created.id;
    this.save();
    return created.id;
  }

  private decide(
    cfg: PetdConfig['autonomy'],
    now: number,
    opts: { manual?: boolean } = {}
  ): { ok: boolean; reason: string } {
    if (!cfg.enabled) return { ok: false, reason: 'disabled' };
    if (this.options.paused?.() === true) return { ok: false, reason: 'paused' };
    if (cfg.quietHours.enabled && inQuietHours(now, cfg.quietHours.start, cfg.quietHours.end)) {
      return { ok: false, reason: 'quiet-hours' };
    }
    this.rollDay();
    if (this.state.dayCount >= cfg.maxPerDay) return { ok: false, reason: 'day-limit' };
    if (cfg.tokenBudgetPerDay > 0 && this.state.dayTokens >= cfg.tokenBudgetPerDay) return { ok: false, reason: 'budget' };
    const recent = this.state.actions.filter((a) => a.ok && now - a.at < 3_600_000).length;
    if (recent >= cfg.maxPerHour) return { ok: false, reason: 'rate-limit' };
    if (opts.manual === true) return { ok: true, reason: 'manual' };
    if (this.state.lastRunAt !== null && now - this.state.lastRunAt < cfg.intervalMinutes * 60_000) {
      return { ok: false, reason: 'interval' };
    }
    const quietMs = this.quietMs();
    if (quietMs < cfg.minIdleMinutes * 60_000) return { ok: false, reason: 'not-idle' };
    return { ok: true, reason: `主人安静了 ${Math.floor(quietMs / 60_000)} 分钟` };
  }

  private blockedMessage(cfg: PetdConfig['autonomy'], reason: string): string {
    if (reason === 'disabled') return '自主活动没开（config.autonomy.enabled=false）';
    if (reason === 'paused') return '她现在被暂停了，先恢复再活动';
    if (reason === 'quiet-hours') {
      return `现在是夜间安静时段（${cfg.quietHours.start}–${cfg.quietHours.end}），先休息吧`;
    }
    if (reason === 'day-limit') return `今天已经自己做了 ${this.state.dayCount} 次，到上限了`;
    if (reason === 'budget') return `今天的 token 预算用完了（${this.state.dayTokens}/${cfg.tokenBudgetPerDay}）`;
    if (reason === 'rate-limit') return `这一小时已经做了 ${cfg.maxPerHour} 次，等会儿再动`;
    return `现在还不适合自己动：${reason}`;
  }

  private idleMs(): number {
    try {
      return this.options.idleProvider?.() ?? -1;
    } catch {
      return -1;
    }
  }

  private quietMs(): number {
    const last = this.options.chat.lastActivityAt();
    if (!Number.isFinite(last) || last <= 0) return Number.MAX_SAFE_INTEGER;
    return Math.max(0, this.now() - last);
  }

  private dayKey(): string {
    const d = new Date(this.now());
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }

  private rollDay(): void {
    const key = this.dayKey();
    if (this.state.day === key) return;
    this.state.day = key;
    this.state.dayCount = 0;
    this.state.dayTokens = 0;
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.options.file), { recursive: true });
      const tmp = `${this.options.file}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, this.options.file);
    } catch (e) {
      this.options.logger?.warn?.('自主活动状态落盘失败（不影响运行）', { error: (e as Error).message });
    }
  }

  private snapshot(): AutonomyState {
    return JSON.parse(JSON.stringify(this.state)) as AutonomyState;
  }

  private emptyState(): AutonomyState {
    return { version: 1, sessionId: null, lastRunAt: null, day: this.dayKey(), dayCount: 0, dayTokens: 0, actions: [] };
  }
}

function isAction(value: unknown): value is AutonomyAction {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v['at'] === 'number' && typeof v['sessionId'] === 'string' && typeof v['summary'] === 'string' && typeof v['ok'] === 'boolean';
}
