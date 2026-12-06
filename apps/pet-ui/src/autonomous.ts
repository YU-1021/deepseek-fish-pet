/**
 * 前端本地的「自主活动时间」与「没事干时自我更新」配置。
 *
 * petd 的静默活动只支持一个夜间安静时段（黑名单），没有「只在某几个时间窗内活动」的白名单。
 * 所以时间窗放在前端：宠物窗只在时间窗内播放 presence.activity 动画，也只在时间窗内自动自我更新。
 * 配置和运行状态都存 localStorage（只影响这台机器上的界面，不改 petd 配置）。
 */
import { useCallback, useEffect, useState } from 'react';

export type ActiveWindow = { start: string; end: string };
export type SelfUpdateConfig = {
  /** 是否开启「没事干时自我更新」 */
  enabled: boolean;
  /** 系统闲置多少分钟后算「没事干」 */
  idleMinutes: number;
  /** 每天最多自我更新几次（0 = 关掉自动） */
  maxPerDay: number;
  /** 两次自我更新之间至少间隔多少分钟 */
  cooldownMinutes: number;
};
export type AutonomousConfig = { windows: ActiveWindow[]; selfUpdate: SelfUpdateConfig };
export type SelfUpdateResult = { changed: boolean; reason: string; applied: string[] };
export type SelfUpdateState = {
  day: string;
  count: number;
  lastAt: number | null;
  lastResult: SelfUpdateResult | null;
  lastError: string | null;
};

const configKey = 'pet-ui.autonomous';
const stateKey = 'pet-ui.autonomous-state';
export const SELF_UPDATE_REASON = '自主活动时间：没事干，自己复盘并微调人格';

export const defaultAutonomousConfig: AutonomousConfig = {
  windows: [
    { start: '18:00', end: '22:00' },
    { start: '06:00', end: '08:00' },
  ],
  selfUpdate: { enabled: true, idleMinutes: 10, maxPerDay: 2, cooldownMinutes: 180 },
};

/** 把 "HH:MM" 解析成当天分钟数；非法返回 null */
export function parseClock(clock: string): number | null {
  const match = String(clock).trim().match(/^(\d{1,2})\s*[:：]\s*(\d{1,2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function minuteOfDay(ts: number): number {
  const d = new Date(ts);
  return d.getHours() * 60 + d.getMinutes();
}

/** 当前是否处在任一自主活动时间窗内（空数组 = 全天） */
export function inActiveWindow(config: AutonomousConfig, ts = Date.now()): boolean {
  if (config.windows.length === 0) return true;
  const now = minuteOfDay(ts);
  return config.windows.some(({ start, end }) => {
    const from = parseClock(start);
    const to = parseClock(end);
    if (from === null || to === null || from === to) return false;
    return from < to ? now >= from && now < to : now >= from || now < to;
  });
}

export function windowText(windows: ActiveWindow[]): string {
  if (windows.length === 0) return '全天';
  return windows.map((window) => `${window.start}–${window.end}`).join('、');
}

export function dayKey(ts = Date.now()): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** 容错解析配置：丢弃非法时间窗、钳制数值；窗口全非法时回默认两个时间窗 */
export function normalizeConfig(raw: unknown): AutonomousConfig {
  const obj = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const windowsRaw = Array.isArray(obj['windows']) ? obj['windows'] : defaultAutonomousConfig.windows;
  const windows: ActiveWindow[] = [];
  for (const item of windowsRaw) {
    if (item === null || typeof item !== 'object') continue;
    const candidate = item as Record<string, unknown>;
    const start = typeof candidate['start'] === 'string' ? candidate['start'] : '';
    const end = typeof candidate['end'] === 'string' ? candidate['end'] : '';
    const from = parseClock(start);
    const to = parseClock(end);
    if (from === null || to === null || from === to) continue;
    windows.push({ start, end });
    if (windows.length >= 4) break;
  }
  const selfRaw = (obj['selfUpdate'] !== null && typeof obj['selfUpdate'] === 'object' ? obj['selfUpdate'] : {}) as Record<string, unknown>;
  return {
    windows: windows.length === 0 && Array.isArray(obj['windows']) && obj['windows'].length > 0 ? defaultAutonomousConfig.windows : windows,
    selfUpdate: {
      enabled: typeof selfRaw['enabled'] === 'boolean' ? selfRaw['enabled'] : defaultAutonomousConfig.selfUpdate.enabled,
      idleMinutes: clampInt(selfRaw['idleMinutes'], defaultAutonomousConfig.selfUpdate.idleMinutes, 1, 120),
      maxPerDay: clampInt(selfRaw['maxPerDay'], defaultAutonomousConfig.selfUpdate.maxPerDay, 0, 10),
      cooldownMinutes: clampInt(selfRaw['cooldownMinutes'], defaultAutonomousConfig.selfUpdate.cooldownMinutes, 15, 720),
    },
  };
}

export function loadAutonomousConfig(): AutonomousConfig {
  try {
    const raw = window.localStorage.getItem(configKey);
    return raw === null ? normalizeConfig(defaultAutonomousConfig) : normalizeConfig(JSON.parse(raw));
  } catch {
    return normalizeConfig(defaultAutonomousConfig);
  }
}

export function saveAutonomousConfig(config: AutonomousConfig): void {
  try {
    window.localStorage.setItem(configKey, JSON.stringify(normalizeConfig(config)));
  } catch { /* localStorage 不可用时保持内存态 */ }
}

/** 读取配置并跨窗口同步（主窗/宠物窗各自有 renderer） */
export function useAutonomousConfig(): [AutonomousConfig, (next: AutonomousConfig) => void] {
  const [config, setConfig] = useState<AutonomousConfig>(() => loadAutonomousConfig());
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== configKey) return;
      try {
        setConfig(event.newValue === null ? normalizeConfig(defaultAutonomousConfig) : normalizeConfig(JSON.parse(event.newValue)));
      } catch {
        setConfig(normalizeConfig(defaultAutonomousConfig));
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const update = useCallback((next: AutonomousConfig) => {
    const normalized = normalizeConfig(next);
    saveAutonomousConfig(normalized);
    setConfig(normalized);
  }, []);
  return [config, update];
}

function parseResult(raw: unknown): SelfUpdateResult | null {
  if (raw === null || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  return {
    changed: obj['changed'] === true,
    reason: typeof obj['reason'] === 'string' ? obj['reason'] : '',
    applied: Array.isArray(obj['applied']) ? obj['applied'].filter((item): item is string => typeof item === 'string') : [],
  };
}

/** 读取今天的自我更新计数（跨天自动归零） */
export function loadSelfUpdateState(now = Date.now()): SelfUpdateState {
  const empty: SelfUpdateState = { day: dayKey(now), count: 0, lastAt: null, lastResult: null, lastError: null };
  try {
    const raw = window.localStorage.getItem(stateKey);
    if (raw === null) return empty;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed['day'] !== empty.day) return empty;
    return {
      day: empty.day,
      count: clampInt(parsed['count'], 0, 0, 99),
      lastAt: typeof parsed['lastAt'] === 'number' ? parsed['lastAt'] : null,
      lastResult: parseResult(parsed['lastResult']),
      lastError: typeof parsed['lastError'] === 'string' ? parsed['lastError'] : null,
    };
  } catch {
    return empty;
  }
}

export function saveSelfUpdateState(state: SelfUpdateState): void {
  try {
    window.localStorage.setItem(stateKey, JSON.stringify(state));
  } catch { /* ignore */ }
}

/** 今天的自动自我更新额度是否还可用 */
export function canSelfUpdate(config: AutonomousConfig, state: SelfUpdateState, now = Date.now()): { ok: boolean; reason: string } {
  if (!config.selfUpdate.enabled) return { ok: false, reason: '自动自我更新已关闭' };
  if (config.selfUpdate.maxPerDay <= 0) return { ok: false, reason: '自动自我更新次数为 0' };
  if (!inActiveWindow(config, now)) return { ok: false, reason: '不在自主活动时间窗内' };
  if (state.day !== dayKey(now)) return { ok: true, reason: '' };
  if (state.count >= config.selfUpdate.maxPerDay) return { ok: false, reason: '今天的自动自我更新次数已用完' };
  if (state.lastAt !== null && now - state.lastAt < config.selfUpdate.cooldownMinutes * 60_000) {
    return { ok: false, reason: '还在冷却中' };
  }
  return { ok: true, reason: '' };
}

/** 面板用：读今天的计数与最近结果，并在其他窗口写入时同步 */
export function useSelfUpdateState(): [SelfUpdateState, () => void] {
  const [state, setState] = useState<SelfUpdateState>(() => loadSelfUpdateState());
  const refresh = useCallback(() => setState(loadSelfUpdateState()), []);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === stateKey) setState(loadSelfUpdateState());
    };
    window.addEventListener('storage', onStorage);
    const timer = window.setInterval(refresh, 30_000);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.clearInterval(timer);
    };
  }, [refresh]);
  return [state, refresh];
}
