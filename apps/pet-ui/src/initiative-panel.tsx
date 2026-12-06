import { useEffect, useState } from 'react';
import { request, subscribeEvents, usePetdStatus } from './petd';
import './initiative-panel.css';

type InitiativeStatus = {
  enabled: boolean; running: boolean; tickMs: number;
  minIdleMinutes: number; minGapMinutes: number; maxPerHour: number;
  quietHours: { enabled: boolean; start: string; end: string };
  idleMs: number; quietMs: number;
  lastSpokeAt: number | null; spokeLastHour: number;
  lastReason: string | null; lastError: string | null;
  counters: { ticks: number; spoken: number; skipped: number };
};
type Spoken = { text: string; at: number; reason: string };

const errorMessage = (error: any) => error?.code === 'E_UNAVAILABLE' ? (error?.message ?? '现在还不能开口。') : (error?.message ?? '操作失败，请重试。');
const formatTime = (ts: number | null | undefined) => ts ? new Date(ts).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '还没开口过';
const formatIdle = (ms: number) => ms > 0 ? `${Math.max(1, Math.round(ms / 60000))} 分钟` : '未知';

export function InitiativeSettingsPanel({ config }: { config: any }) {
  const connection = usePetdStatus();
  const [status, setStatus] = useState<InitiativeStatus | null>(null);
  const [spoken, setSpoken] = useState<Spoken[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function refresh() {
    if (connection.state !== 'connected') return;
    try { setStatus(await request('initiative.status', {})); }
    catch (error) { setNotice(errorMessage(error)); }
  }
  useEffect(() => { void refresh(); }, [connection.state]);
  useEffect(() => {
    const unsubscribe = subscribeEvents((frame) => {
      if (frame.event !== 'initiative.spoke') return;
      const data = frame.data as any;
      const text = String(data?.text ?? '');
      if (!text) return;
      setSpoken((items) => [{ text, at: Number(data?.at ?? Date.now()), reason: String(data?.reason ?? '') }, ...items].slice(0, 5));
      void refresh();
    });
    return () => { unsubscribe(); };
  }, [connection.state]);
  async function speakNow() {
    if (busy || connection.state !== 'connected') return;
    setBusy(true); setNotice('');
    try {
      const result = await request('initiative.speak', { reason: 'pet-ui 手动触发' }, 120000);
      setSpoken((items) => [{ text: String(result.text ?? ''), at: Date.now(), reason: '手动' }, ...items].slice(0, 5));
      setNotice('她开口了，去聊天窗口看看。');
      await refresh();
    } catch (error) { setNotice(errorMessage(error)); }
    finally { setBusy(false); }
  }
  const quiet = status?.quietHours?.enabled ? `${status.quietHours.start}–${status.quietHours.end}` : '关闭';
  const configHint = config ?? {};
  return <section className="initiative-panel">
    <div className="initiative-heading"><div><span className="eyebrow">SELF INITIATIVE</span><h3>主动聊天</h3></div><span className={`initiative-state ${status?.enabled ? 'on' : ''}`}>{status ? status.enabled ? '已启用' : '已关闭' : '读取中…'}</span></div>
    <p className="initiative-copy">安静久了，她会自己过来找你说话（不弹系统通知、不朗读）。每次开口都会调用模型，花一点 token。</p>
    {status && <div className="initiative-values">
      <div><span>上次开口</span><strong>{formatTime(status.lastSpokeAt)}</strong></div>
      <div><span>近 1 小时</span><strong>{status.spokeLastHour} / {status.maxPerHour} 次</strong></div>
      <div><span>闲置多久才开口</span><strong>{status.minIdleMinutes} 分钟</strong></div>
      <div><span>两次之间至少</span><strong>{status.minGapMinutes} 分钟</strong></div>
      <div><span>夜间安静</span><strong>{quiet}</strong></div>
      <div><span>当前空闲</span><strong>{formatIdle(status.idleMs)}</strong></div>
    </div>}
    <ul className="initiative-rules">
      <li>你在忙（刚说过话）时她不会打扰，至少隔 {status?.minIdleMinutes ?? configHint.minIdleMinutes ?? 10} 分钟。</li>
      <li>一小时最多说 {status?.maxPerHour ?? configHint.maxPerHour ?? 4} 次，两次之间至少 {status?.minGapMinutes ?? configHint.minGapMinutes ?? 15} 分钟。</li>
      <li>夜间安静时段（{quiet}）和「暂停」时她不会开口。</li>
      <li>她只发消息，不会自己弹通知；开关由你决定，她不能改。</li>
    </ul>
    <button className="initiative-speak" onClick={() => void speakNow()} disabled={busy || connection.state !== 'connected' || status?.enabled === false}>{busy ? '正在想说什么…' : '现在说一句'}</button>
    {notice && <p className="initiative-notice" role="status">{notice}</p>}
    {status?.lastError && <p className="initiative-error">上次出错：{status.lastError}</p>}
    <div className="initiative-history"><strong>她最近说的话</strong>{spoken.length ? spoken.map((item, index) => <div key={`${item.at}-${index}`}><span>{item.text}</span><small>{formatTime(item.at)}</small></div>) : <p>还没有记录，切换一下或点「现在说一句」试试。</p>}</div>
  </section>;
}
