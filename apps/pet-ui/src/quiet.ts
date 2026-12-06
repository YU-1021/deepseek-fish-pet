/**
 * 桌宠动作的静默模式（默认开启）。
 *
 * 静默 = 动作照做，但不发声、不弹气泡：
 * - 戳一戳只跳一下（仍然 mood.poke）；
 * - 自主活动只播小动画；
 * - 自动自我更新不冒气泡。
 * 纯前端设置，存 localStorage，跨窗口同步；关闭后恢复声音和台词。
 */
import { useCallback, useEffect, useState } from 'react';

const silentKey = 'pet-ui.silent-mode';

export function loadSilentMode(): boolean {
  try {
    return window.localStorage.getItem(silentKey) !== 'false';
  } catch {
    return true;
  }
}

export function saveSilentMode(value: boolean): void {
  try {
    window.localStorage.setItem(silentKey, String(value));
  } catch { /* localStorage 不可用时保持内存态 */ }
}

export function useSilentMode(): [boolean, (value: boolean) => void] {
  const [silent, setSilent] = useState<boolean>(() => loadSilentMode());
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === silentKey) setSilent(event.newValue !== 'false');
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const update = useCallback((value: boolean) => {
    saveSilentMode(value);
    setSilent(value);
  }, []);
  return [silent, update];
}
