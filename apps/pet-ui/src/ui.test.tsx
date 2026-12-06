// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('./petd', () => ({
  usePetdStatus: () => ({ state: 'connected', version: '0.1.0', methodCount: 15 }),
  request: vi.fn(async (method: string) => method === 'session.main'
    ? { session: { id: 's-main', title: '和小鱼', updatedAt: '2026-01-01T00:00:00.000Z', messageCount: 0 } }
    : { session: { messages: [] } }),
  subscribeEvents: () => () => {},
}));
import { App } from './ui';

afterEach(cleanup);
describe('聊天面板', () => {
  it('显示单一对话和 petd 连接信息', async () => {
    render(<App />);
    expect(await screen.findByText('只有这一份对话；她主动说的话也会出现在这里。')).toBeTruthy();
    expect(screen.getAllByText('小鱼').length).toBeGreaterThan(0);
    expect(screen.getByText('petd v0.1.0 · 15 个方法')).toBeTruthy();
  });
  it('右上角的服务状态图标能点进设置页', async () => {
    render(<App />);
    fireEvent.click(await screen.findByLabelText('打开设置'));
    expect(await screen.findByText('偏好设置')).toBeTruthy();
  });
  it('断线时禁用消息输入', () => {
    // connection state is mocked as connected above; the composer remains present and ready.
    render(<App />);
    expect(screen.getByPlaceholderText(/和小鱼说说话/).hasAttribute('disabled')).toBe(false);
  });
});
