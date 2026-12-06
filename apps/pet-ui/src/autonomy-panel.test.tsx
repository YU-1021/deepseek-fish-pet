// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  subscribeEvents: vi.fn(() => () => {}),
  connection: { state: 'connected' as 'connected' | 'offline' | 'connecting' },
}));

vi.mock('./petd', () => ({
  usePetdStatus: () => mocks.connection,
  request: mocks.request,
  subscribeEvents: mocks.subscribeEvents,
}));

import { AutonomySettingsPanel } from './autonomy-panel';

const status = {
  enabled: true,
  running: true,
  tickMs: 60000,
  intervalMinutes: 10,
  minIdleMinutes: 5,
  maxPerHour: 3,
  maxPerDay: 20,
  tokenBudgetPerDay: 300000,
  quietHours: { enabled: false, start: '23:00', end: '07:00' },
  idleMs: 900000,
  quietMs: 0,
  lastRunAt: 1765000000000,
  today: { count: 1, tokens: 37319 },
  lastSummary: '我把三条事实补进了 memory/facts.md。',
  lastError: null,
  counters: { ticks: 12, actions: 1, skipped: 11 },
};
const journal = {
  actions: [
    { at: 1765000000000, sessionId: 's-1', summary: '我把三条事实补进了 memory/facts.md。', tokens: 37319, ok: true },
    { at: 1764900000000, sessionId: 's-2', summary: '整理工作区时失败了', tokens: 1200, ok: false, error: 'E_FORBIDDEN' },
  ],
};
const config = { enabled: true, intervalMinutes: 10, minIdleMinutes: 5, maxPerHour: 3, maxPerDay: 20, tokenBudgetPerDay: 300000 };

beforeEach(() => {
  cleanup();
  mocks.request.mockReset();
  mocks.connection.state = 'connected';
});

describe('AutonomySettingsPanel', () => {
  it('shows status and the activity journal', async () => {
    mocks.request.mockImplementation(async (method: string) => {
      if (method === 'autonomy.status') return status;
      if (method === 'autonomy.journal') return journal;
      throw new Error('unexpected ' + method);
    });
    render(<AutonomySettingsPanel config={config} />);
    expect(await screen.findByText('1 / 20 次')).toBeTruthy();
    expect(screen.getByText('3.7 万 / 30.0 万')).toBeTruthy();
    expect(await screen.findByText('整理工作区时失败了')).toBeTruthy();
    expect(screen.getByText(/失败：E_FORBIDDEN/)).toBeTruthy();
  });

  it('triggers a self-driven action and shows the summary', async () => {
    mocks.request.mockImplementation(async (method: string) => {
      if (method === 'autonomy.status') return status;
      if (method === 'autonomy.journal') return journal;
      if (method === 'autonomy.run') return { sessionId: 's-3', summary: '我把日记补上了。', tokens: 9000 };
      throw new Error('unexpected ' + method);
    });
    render(<AutonomySettingsPanel config={config} />);
    fireEvent.click(await screen.findByText('现在自己找点事做'));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('autonomy.run', expect.objectContaining({ reason: expect.any(String) }), 180000));
    expect(await screen.findByText('她做完了：我把日记补上了。')).toBeTruthy();
  });

  it('shows the backend reason when blocked', async () => {
    mocks.request.mockImplementation(async (method: string) => {
      if (method === 'autonomy.status') return status;
      if (method === 'autonomy.journal') return journal;
      throw Object.assign(new Error('现在是夜间安静时段（23:00–07:00），先休息吧'), { code: 'E_UNAVAILABLE' });
    });
    render(<AutonomySettingsPanel config={config} />);
    fireEvent.click(await screen.findByText('现在自己找点事做'));
    expect(await screen.findByText('现在是夜间安静时段（23:00–07:00），先休息吧')).toBeTruthy();
  });
});
