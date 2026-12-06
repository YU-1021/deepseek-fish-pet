import { useEffect, useState } from 'react';
import { request, subscribeEvents, usePetdStatus } from './petd';
import './autonomy-panel.css';

type AutonomyStatus = {
  enabled: boolean; running: boolean; tickMs: number;
  intervalMinutes: number; minIdleMinutes: number; maxPerHour: number; maxPerDay: number;
  tokenBudgetPerDay: number;
  quietHours: { enabled: boolean; start: string; end: string };
  idleMs: number; quietMs: number;
  lastRunAt: number | null;
  today: { count: number; tokens: number };
  lastSummary: string | null; lastError: string | null;
  counters: { ticks: number; actions: number; skipped: number };
};
type AutonomyAction = { at: number; sessionId: string; summary: string; tokens: number; ok: boolean; error?: string };

const errorMessage = (error: any) => error?.code === 'E_UNAVAILABLE' ? (error?.message ?? '现在还不能自己找事做。') : (error?.message ?? '操作失败，请重试。');
const formatTime = (ts: number | null | undefined) => ts ? new Date(ts).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '还没动过';
const formatTokens = (tokens: number) => tokens >= 10000 ? `${(tokens / 10000).toFixed(1)} 万` : `${tokens}`;

export function AutonomySettingsPanel({ config }: { config: any }) {
  const connection = usePetdStatus();
  const [status, setStatus] = useState<AutonomyStatus | null>(null);
  const [journal, setJournal] = useState<AutonomyAction[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function refresh() {
    if (connection.state !== 'connected') return;
    try {
      const [nextStatus, nextJournal] = await Promise.all([request('autonomy.status', {}), request('autonomy.journal', { limit: 6 })]);
      setStatus(nextStatus); setJournal(nextJournal.actions ?? []);
    } catch (error) { setNotice(errorMessage(error)); }
  }
  useEffect(() => { void refresh(); }, [connection.state]);
  useEffect(() => {
    const unsubscribe = subscribeEvents((frame) => {
      if (frame.event !== 'autonomy.action') return;
      void refresh();
    });
    return () => { unsubscribe(); };
  }, [connection.state]);
  async function runNow() {
    if (busy || connection.state !== 'connected') return;
    setBusy(true); setNotice('');
    try {
      const result = await request('autonomy.run', { reason: 'pet-ui 手动触发' }, 180000);
      setNotice(`她做完了：${String(result.summary ?? '（没有写总结）')}`);
      await refresh();
    } catch (error) { setNotice(errorMessage(error)); }
    finally { setBusy(false); }
  }
  const quiet = status?.quietHours?.enabled ? `${status.quietHours.start}–${status.quietHours.end}` : '关闭';
  const configHint = config ?? {};
  const budget = status?.tokenBudgetPerDay ?? configHint.tokenBudgetPerDay ?? 0;
  return <section className="autonomy-panel">
    <div className="autonomy-heading"><div><span className="eyebrow">SELF DRIVEN</span><h3>自主活动</h3></div><span className={`autonomy-state ${status?.enabled ? 'on' : ''}`}>{status ? status.enabled ? '已启用' : '已关闭' : '读取中…'}</span></div>
    <p className="autonomy-copy">安静的时候，她会自己挑一件小事做：整理记忆、写日记、看屏幕只读，或给自己定个小计划。每次都会留一条记录，也会花 token。</p>
    {status && <div className="autonomy-values">
      <div><span>今天做了</span><strong>{status.today.count} / {status.maxPerDay} 次</strong></div>
      <div><span>今天用量</span><strong>{formatTokens(status.today.tokens)} / {formatTokens(budget)}</strong></div>
      <div><span>上次动手</span><strong>{formatTime(status.lastRunAt)}</strong></div>
      <div><span>每两次至少</span><strong>{status.intervalMinutes} 分钟</strong></div>
      <div><span>闲置门槛</span><strong>{status.minIdleMinutes} 分钟</strong></div>
      <div><span>夜间安静</span><strong>{quiet}</strong></div>
    </div>}
    <ul className="autonomy-rules">
      <li>你不在的时候她才动：至少安静 {status?.minIdleMinutes ?? configHint.minIdleMinutes ?? 10} 分钟。</li>
      <li>每小时最多 {status?.maxPerHour ?? configHint.maxPerHour ?? 3} 次、每天最多 {status?.maxPerDay ?? configHint.maxPerDay ?? 20} 次，并受每日 token 预算约束。</li>
      <li>夜间安静（{quiet}）和「暂停」时她不会动。</li>
      <li>她只能整理记忆、写日记、看屏幕只读；改代码、删文件、装插件、花资源都会被拦住。</li>
    </ul>
    <button className="autonomy-run" onClick={() => void runNow()} disabled={busy || connection.state !== 'connected' || status?.enabled === false}>{busy ? '正在自己找事做…' : '现在自己找点事做'}</button>
    {notice && <p className="autonomy-notice" role="status">{notice}</p>}
    {status?.lastSummary && !notice && <p className="autonomy-last">上次做了：{status.lastSummary}</p>}
    {status?.lastError && <p className="autonomy-error">上次出错：{status.lastError}</p>}
    <div className="autonomy-journal"><strong>她的活动记录</strong>{journal.length ? journal.map((item) => <div key={`${item.at}-${item.sessionId}`} className={item.ok ? '' : 'failed'}>
      <span>{item.summary || (item.ok ? '（没有写总结）' : '这一步没做成')}</span>
      <small>{item.ok ? '' : `失败：${item.error ?? '未知原因'} · `}{formatTokens(item.tokens)} token · {formatTime(item.at)}</small>
    </div>) : <p>还没有活动记录。</p>}</div>
  </section>;
}
