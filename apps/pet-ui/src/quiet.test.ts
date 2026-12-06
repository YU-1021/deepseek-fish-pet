// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { loadSilentMode, saveSilentMode } from './quiet';

beforeEach(() => {
  localStorage.clear();
});

describe('静默模式', () => {
  it('默认开启', () => {
    expect(loadSilentMode()).toBe(true);
  });

  it('关闭后持久化，重新读取保持关闭', () => {
    saveSilentMode(false);
    expect(localStorage.getItem('pet-ui.silent-mode')).toBe('false');
    expect(loadSilentMode()).toBe(false);
  });

  it('坏值按默认开启处理', () => {
    localStorage.setItem('pet-ui.silent-mode', 'not-a-boolean');
    expect(loadSilentMode()).toBe(true);
  });
});
