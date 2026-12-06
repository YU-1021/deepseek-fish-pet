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

import { InitiativeSettingsPanel } from './initiative-panel';

const status = {
  enabled: true,
  running: true,
  tickMs: 60000,
  minIdleMinutes: 5,
  minGapMinutes: 8,
  maxPerHour: 6,
  quietHours: { enabled: true, start: '23:00', end: '07:00' },
  idleMs: 600000,
  quietMs: 0,
  lastSpokeAt: 1765000000000,
  spokeLastHour: 2,
  lastReason: '主人安静了 8 分钟',
  lastError: null,
  counters: { ticks: 10, spoken: 2, skipped: 8 },
};
const config = { enabled: true, minIdleMinutes: 5, minGapMinutes: 8, maxPerHour: 6, quietHours: { enabled: true, start: '23:00', end: '07:00' } };

beforeEach(() => {
  cleanup();
  mocks.request.mockReset();
  mocks.connection.state = 'connected';
});

describe('InitiativeSettingsPanel', () => {
  it('shows the initiative status and thresholds', async () => {
    mocks.request.mockImplementation(async (method: string) => {
      if (method === 'initiative.status') return status;
      throw new Error('unexpected ' + method);
    });
    render(<InitiativeSettingsPanel config={config} />);
    expect(await screen.findByText('2 / 6 次')).toBeTruthy();
    expect(screen.getByText('23:00–07:00')).toBeTruthy();
    expect(screen.getByText('她只发消息，不会自己弹通知；开关由你决定，她不能改。')).toBeTruthy();
  });

  it('asks her to speak now and shows a human notice', async () => {
    mocks.request.mockImplementation(async (method: string) => {
      if (method === 'initiative.status') return status;
      if (method === 'initiative.speak') return { sessionId: 's-1', text: '主人，刚才在忙什么呀？', usage: { totalTokens: 120 } };
      throw new Error('unexpected ' + method);
    });
    render(<InitiativeSettingsPanel config={config} />);
    fireEvent.click(await screen.findByText('现在说一句'));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('initiative.speak', expect.objectContaining({ reason: expect.any(String) }), 120000));
    expect(await screen.findByText('她开口了，去聊天窗口看看。')).toBeTruthy();
    expect(await screen.findByText('主人，刚才在忙什么呀？')).toBeTruthy();
  });

  it('shows the backend reason when she is blocked', async () => {
    mocks.request.mockImplementation(async (method: string) => {
      if (method === 'initiative.status') return status;
      throw Object.assign(new Error('现在是夜间安静时段（23:00–07:00），先休息吧'), { code: 'E_UNAVAILABLE' });
    });
    render(<InitiativeSettingsPanel config={config} />);
    fireEvent.click(await screen.findByText('现在说一句'));
    expect(await screen.findByText('现在是夜间安静时段（23:00–07:00），先休息吧')).toBeTruthy();
  });
});
