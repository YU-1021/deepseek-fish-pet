// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  canSelfUpdate,
  dayKey,
  defaultAutonomousConfig,
  inActiveWindow,
  loadAutonomousConfig,
  loadSelfUpdateState,
  normalizeConfig,
  parseClock,
  saveAutonomousConfig,
  saveSelfUpdateState,
  windowText,
} from './autonomous';

const at = (hours: number, minutes = 0) => new Date(2026, 10, 27, hours, minutes, 0, 0).getTime();
const stateAt = (now: number, patch: Partial<ReturnType<typeof loadSelfUpdateState>> = {}) => ({
  day: dayKey(now),
  count: 0,
  lastAt: null,
  lastResult: null,
  lastError: null,
  ...patch,
});

beforeEach(() => {
  localStorage.clear();
});

describe('自主活动时间窗', () => {
  it('默认时间窗是 18:00–22:00 和 06:00–08:00', () => {
    const config = loadAutonomousConfig();
    expect(windowText(config.windows)).toBe('18:00–22:00、06:00–08:00');
    expect(inActiveWindow(config, at(18, 0))).toBe(true);
    expect(inActiveWindow(config, at(21, 59))).toBe(true);
    expect(inActiveWindow(config, at(6, 0))).toBe(true);
    expect(inActiveWindow(config, at(7, 59))).toBe(true);
    expect(inActiveWindow(config, at(17, 59))).toBe(false);
    expect(inActiveWindow(config, at(22, 0))).toBe(false);
    expect(inActiveWindow(config, at(5, 59))).toBe(false);
    expect(inActiveWindow(config, at(8, 0))).toBe(false);
    expect(inActiveWindow(config, at(12, 0))).toBe(false);
  });

  it('支持跨午夜时间窗', () => {
    const config = normalizeConfig({ windows: [{ start: '22:00', end: '02:00' }] });
    expect(inActiveWindow(config, at(23, 30))).toBe(true);
    expect(inActiveWindow(config, at(1, 30))).toBe(true);
    expect(inActiveWindow(config, at(2, 0))).toBe(false);
    expect(inActiveWindow(config, at(21, 59))).toBe(false);
  });

  it('没有时间窗时视为全天', () => {
    const config = normalizeConfig({ windows: [] });
    expect(config.windows).toEqual([]);
    expect(windowText(config.windows)).toBe('全天');
    expect(inActiveWindow(config, at(12, 0))).toBe(true);
  });

  it('解析时间并拒绝非法值', () => {
    expect(parseClock('06:00')).toBe(360);
    expect(parseClock('6:5')).toBe(365);
    expect(parseClock('18：00')).toBe(1080);
    expect(parseClock('24:00')).toBeNull();
    expect(parseClock('07:60')).toBeNull();
    expect(parseClock('abc')).toBeNull();
  });
});

describe('配置容错', () => {
  it('非法时间窗被丢弃，全非法时回默认', () => {
    const dropped = normalizeConfig({ windows: [{ start: '18:00', end: '18:00' }, { start: 'x', end: '08:00' }, { start: '18:00', end: '22:00' }] });
    expect(dropped.windows).toEqual([{ start: '18:00', end: '22:00' }]);
    const fallback = normalizeConfig({ windows: [{ start: 'bad', end: 'bad' }] });
    expect(fallback.windows).toEqual(defaultAutonomousConfig.windows);
  });

  it('数值被钳制到合法范围，缺字段回默认', () => {
    const config = normalizeConfig({ selfUpdate: { enabled: false, idleMinutes: 999, maxPerDay: -3, cooldownMinutes: 1 } });
    expect(config.selfUpdate).toEqual({ enabled: false, idleMinutes: 120, maxPerDay: 0, cooldownMinutes: 15 });
    expect(normalizeConfig({}).selfUpdate).toEqual(defaultAutonomousConfig.selfUpdate);
  });

  it('配置可在 localStorage 里往返', () => {
    const config = normalizeConfig({ windows: [{ start: '19:00', end: '20:30' }], selfUpdate: { enabled: true, idleMinutes: 5, maxPerDay: 1, cooldownMinutes: 60 } });
    saveAutonomousConfig(config);
    expect(loadAutonomousConfig()).toEqual(config);
  });
});

describe('自我更新额度', () => {
  it('时间窗、开关、每日上限、冷却共同决定是否可更新', () => {
    const config = defaultAutonomousConfig;
    const inside = at(19, 0);
    expect(canSelfUpdate(config, stateAt(inside), inside)).toEqual({ ok: true, reason: '' });
    expect(canSelfUpdate({ ...config, selfUpdate: { ...config.selfUpdate, enabled: false } }, stateAt(inside), inside).ok).toBe(false);
    expect(canSelfUpdate(config, stateAt(inside), at(12, 0)).ok).toBe(false);
    expect(canSelfUpdate(config, stateAt(inside, { count: config.selfUpdate.maxPerDay }), inside).ok).toBe(false);
    expect(canSelfUpdate(config, stateAt(inside, { lastAt: inside - 60 * 60_000 }), inside).ok).toBe(false);
    expect(canSelfUpdate(config, stateAt(inside, { lastAt: inside - config.selfUpdate.cooldownMinutes * 60_000 }), inside).ok).toBe(true);
  });

  it('跨天自动清零计数', () => {
    const yesterday = at(19, 0) - 24 * 60 * 60_000;
    saveSelfUpdateState({ day: dayKey(yesterday), count: 3, lastAt: yesterday, lastResult: null, lastError: null });
    const state = loadSelfUpdateState(at(19, 0));
    expect(state.count).toBe(0);
    expect(state.lastAt).toBeNull();
  });

  it('保存最近一次结果与错误', () => {
    const now = at(19, 0);
    saveSelfUpdateState({ day: dayKey(now), count: 1, lastAt: now, lastResult: { changed: true, reason: '聊得更自然', applied: ['口头禅'] }, lastError: null });
    const state = loadSelfUpdateState(now);
    expect(state.count).toBe(1);
    expect(state.lastResult?.applied).toEqual(['口头禅']);
    saveSelfUpdateState({ ...state, lastError: '模型超时' });
    expect(loadSelfUpdateState(now).lastError).toBe('模型超时');
  });
});
