/**
 * 主动聊天（initiative）：
 *   主人安静一段时间后，她自己开口找你聊两句。
 *   只在她「想说话」时调 ChatService.proactive（不会伪造用户消息），
 *   有冷却/每小时上限/夜间安静，避免刷屏和偷偷花钱。
 */
import { PetdError } from '@petd/protocol';
import type { ChatProactiveResult, ChatService } from '../chat/service.js';
import type { PetdConfig } from '../kernel/config.js';

export interface InitiativeLogger {
  debug?(message: string, extra?: Record<string, unknown>): void;
  info?(message: string, extra?: Record<string, unknown>): void;
  warn?(message: string, extra?: Record<string, unknown>): void;
  error?(message: string, extra?: Record<string, unknown>): void;
}

export interface InitiativeOptions {
  config: () => PetdConfig['initiative'];
  /** 只依赖聊天服务的两个方法，方便测试注入假实现 */
  chat: Pick<ChatService, 'proactive' | 'lastActivityAt'>;
  /** -1 = 不知道（没有 CUA 时） */
  idleProvider?: () => number;
  /** 运行被暂停时（用户点了暂停）不要开口 */
  paused?: () => boolean;
  publish?: (event: string, data?: unknown) => void;
  logger?: InitiativeLogger;
  now?: () => number;
  /** 是否真的挂定时器（测试里传 false 手动 tick） */
  armTimers?: boolean;
  tickMs?: number;
}

export interface InitiativeStatus {
  enabled: boolean;
  running: boolean;
  tickMs: number;
  minIdleMinutes: number;
  minGapMinutes: number;
  maxPerHour: number;
  quietHours: { enabled: boolean; start: string; end: string };
  /** 当前空闲时长（毫秒；-1 = 不确定） */
  idleMs: number;
  /** 主人多久没跟她说话了（毫秒） */
  quietMs: number;
  lastSpokeAt: number | null;
  spokeLastHour: number;
  lastReason: string | null;
  lastError: string | null;
  counters: { ticks: number; spoken: number; skipped: number };
}

export interface InitiativeTickResult {
  spoken: boolean;
  reason: string;
}

/** 主动开口时轮流用的话题方向，避免每次都聊一样 */
const OPENERS = [
  '可以分享你刚才在做什么，或者吐槽一句今天的事',
  '可以关心一下主人在忙什么，别太啰嗦',
  '可以提一个轻松的话题：游戏、吃的、或者你刚才注意到的细节',
  '可以聊聊你最近学到的东西（比如刚记下的偏好）',
];

export class InitiativeService {
  private readonly options: InitiativeOptions;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private busy = false;
  private spokes: number[] = [];
  private lastSpokeAt: number | null = null;
  private lastReason: string | null = null;
  private lastError: string | null = null;
  private ticks = 0;
  private spoken = 0;
  private skipped = 0;
  private tickMs: number;
  private readonly now: () => number;

  constructor(options: InitiativeOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.tickMs = Math.max(10_000, options.tickMs ?? 60_000);
  }

  ensure(): void {
    /* 无持久状态：只在内存里记冷却与计数，重启后从零开始更安全 */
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

  status(): InitiativeStatus {
    const cfg = this.options.config();
    this.spokes = this.pruneSpokes(this.now());
    return {
      enabled: cfg.enabled,
      running: this.running,
      tickMs: this.tickMs,
      minIdleMinutes: cfg.minIdleMinutes,
      minGapMinutes: cfg.minGapMinutes,
      maxPerHour: cfg.maxPerHour,
      quietHours: { ...cfg.quietHours },
      idleMs: this.idleMs(),
      quietMs: this.quietMs(),
      lastSpokeAt: this.lastSpokeAt,
      spokeLastHour: this.spokes.length,
      lastReason: this.lastReason,
      lastError: this.lastError,
      counters: { ticks: this.ticks, spoken: this.spoken, skipped: this.skipped },
    };
  }

  /**
   * 手动让她现在开口：绕过「空闲门槛」和「最小间隔」（这是主人主动叫她说），
   * 但总开关、暂停、夜间安静、每小时上限仍然拦——先判定再花钱，拦住时抛 E_UNAVAILABLE。
   */
  async speakNow(reason = 'manual'): Promise<ChatProactiveResult> {
    const cfg = this.options.config();
    const now = this.now();
    const decision = this.decide(cfg, now, { manual: true });
    if (!decision.ok) {
      throw new PetdError('E_UNAVAILABLE', this.blockedMessage(cfg, decision.reason));
    }
    if (this.busy) throw new PetdError('E_UNAVAILABLE', '她正在说上一句，等这一句说完再叫');
    this.busy = true;
    try {
      const result = await this.options.chat.proactive({ reason, instruction: this.pickOpener() });
      const at = this.now();
      this.lastSpokeAt = at;
      this.spokes.push(at);
      this.spoken += 1;
      this.lastReason = reason;
      this.lastError = null;
      this.options.logger?.info?.('主动开口（手动）', { reason, sessionId: result.session.id, chars: result.assistantMessage.content.length });
      this.options.publish?.('initiative.spoke', {
        reason,
        sessionId: result.session.id,
        text: result.assistantMessage.content,
        usage: result.reply.usage,
        enabled: cfg.enabled,
        manual: true,
      });
      return result;
    } catch (e) {
      this.lastError = (e as Error).message;
      this.options.logger?.warn?.('手动开口失败', { reason, error: this.lastError });
      throw e;
    } finally {
      this.busy = false;
    }
  }

  private blockedMessage(cfg: PetdConfig['initiative'], reason: string): string {
    if (reason === 'disabled') return '主动聊天没开（config.initiative.enabled=false）';
    if (reason === 'paused') return '她现在被暂停了，先恢复再说话';
    if (reason === 'quiet-hours') {
      return `现在是夜间安静时段（${cfg.quietHours.start}–${cfg.quietHours.end}），先休息吧`;
    }
    if (reason === 'rate-limit') return `这一小时说得够多了（上限 ${cfg.maxPerHour} 条），等会儿再聊`;
    if (reason === 'busy') return '她正在说上一句，等这一句说完再叫';
    return `现在还不适合开口：${reason}`;
  }

  /** 定时检查一次：该说话就说话，不该说就跳过 */
  async tick(): Promise<InitiativeTickResult> {
    if (this.busy) return { spoken: false, reason: 'busy' };
    this.ticks += 1;
    const cfg = this.options.config();
    const decision = this.decide(cfg, this.now());
    if (!decision.ok) {
      this.skipped += 1;
      return { spoken: false, reason: decision.reason };
    }
    this.busy = true;
    try {
      const result = await this.options.chat.proactive({
        reason: decision.reason,
        instruction: this.pickOpener(),
      });
      const at = this.now();
      this.lastSpokeAt = at;
      this.spokes.push(at);
      this.spoken += 1;
      this.lastReason = decision.reason;
      this.lastError = null;
      this.options.logger?.info?.('主动开口', {
        reason: decision.reason,
        sessionId: result.session.id,
        chars: result.assistantMessage.content.length,
        toolCalls: result.tools.length,
      });
      this.options.publish?.('initiative.spoke', {
        reason: decision.reason,
        sessionId: result.session.id,
        text: result.assistantMessage.content,
        usage: result.reply.usage,
        toolCalls: result.tools.length,
      });
      return { spoken: true, reason: decision.reason };
    } catch (e) {
      this.lastError = (e as Error).message;
      this.options.logger?.warn?.('主动开口失败（不影响运行）', { reason: decision.reason, error: this.lastError });
      return { spoken: false, reason: 'error' };
    } finally {
      this.busy = false;
    }
  }

  private decide(cfg: PetdConfig['initiative'], now: number, opts: { manual?: boolean } = {}): { ok: boolean; reason: string } {
    if (!cfg.enabled) return { ok: false, reason: 'disabled' };
    if (this.options.paused?.() === true) return { ok: false, reason: 'paused' };
    if (cfg.quietHours.enabled && inQuietHours(now, cfg.quietHours.start, cfg.quietHours.end)) {
      return { ok: false, reason: 'quiet-hours' };
    }
    this.spokes = this.pruneSpokes(now);
    if (this.spokes.length >= cfg.maxPerHour) return { ok: false, reason: 'rate-limit' };
    if (opts.manual === true) return { ok: true, reason: 'manual' };
    if (this.lastSpokeAt !== null && now - this.lastSpokeAt < cfg.minGapMinutes * 60_000) {
      return { ok: false, reason: 'cooldown' };
    }
    const quietMs = this.quietMs();
    if (quietMs < cfg.minIdleMinutes * 60_000) return { ok: false, reason: 'not-idle' };
    return { ok: true, reason: `主人安静了 ${Math.floor(quietMs / 60_000)} 分钟` };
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

  private pruneSpokes(now: number): number[] {
    return this.spokes.filter((at) => now - at < 3_600_000);
  }

  private pickOpener(): string {
    return OPENERS[this.spoken % OPENERS.length] ?? OPENERS[0]!;
  }
}

/** 当前是否在夜间安静时段（支持跨午夜，比如 23:00–07:00） */
export function inQuietHours(now: number, start: string, end: string): boolean {
  const cur = minutesOfDay(now);
  const from = parseMinutes(start);
  const to = parseMinutes(end);
  if (from === null || to === null) return false;
  if (from === to) return false;
  if (from < to) return cur >= from && cur < to;
  return cur >= from || cur < to;
}

function parseMinutes(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function minutesOfDay(now: number): number {
  const d = new Date(now);
  return d.getHours() * 60 + d.getMinutes();
}
