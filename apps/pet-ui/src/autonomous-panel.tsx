import { useState } from 'react';
import { request, usePetdStatus } from './petd';
import { useSilentMode } from './quiet';
import {
  SELF_UPDATE_REASON,
  canSelfUpdate,
  defaultAutonomousConfig,
  inActiveWindow,
  useAutonomousConfig,
  useSelfUpdateState,
  windowText,
} from './autonomous';
import './autonomous-panel.css';

const errorText = (error: any) => {
  if (error?.code === 'E_UNAVAILABLE') return 'petd 暂时不可用，等它启动后再试。';
  if (error?.code === 'E_TIMEOUT') return '这次复盘超时了，稍后会自动再试。';
  return error?.message ?? '自我更新失败，请稍后重试。';
};

const formatTime = (value: number | null) => value === null ? '—' : new Date(value).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function AutonomousSettingsPanel() {
  const connection = usePetdStatus();
  const [config, updateConfig] = useAutonomousConfig();
  const [state, refreshState] = useSelfUpdateState();
  const [silent, setSilent] = useSilentMode();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const selfUpdate = config.selfUpdate;
  const inWindow = inActiveWindow(config);
  const allowance = canSelfUpdate(config, state);
  const connected = connection.state === 'connected';

  function setWindow(index: number, patch: { start?: string; end?: string }) {
    const windows = config.windows.map((window, i) => (i === index ? { ...window, ...patch } : window));
    updateConfig({ ...config, windows });
  }
  function setSelfUpdate(patch: Partial<typeof selfUpdate>) {
    updateConfig({ ...config, selfUpdate: { ...selfUpdate, ...patch } });
  }
  function addWindow() {
    if (config.windows.length >= 4) return;
    updateConfig({ ...config, windows: [...config.windows, { start: '12:00', end: '13:00' }] });
  }
  function removeWindow(index: number) {
    updateConfig({ ...config, windows: config.windows.filter((_, i) => i !== index) });
  }
  function resetWindows() {
    updateConfig({ ...defaultAutonomousConfig, selfUpdate });
  }

  async function evolveNow() {
    if (busy || !connected) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result = await request('persona.evolve', { reason: SELF_UPDATE_REASON }, 120_000) as any;
      const applied = Array.isArray(result?.applied) ? result.applied as string[] : [];
      setNotice(result?.changed ? `自我更新完成：改了 ${applied.join('、') || '人格外圈'}。` : `这次没改：${result?.reason || '没什么需要调整的'}。`);
      refreshState();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return <section className="presence-panel autonomous-panel" aria-label="自主活动时间与自我更新">
    <div className="presence-heading"><div><span className="eyebrow">AUTONOMOUS HOURS</span><h3>自主活动时间</h3></div><span className={`presence-state ${inWindow ? 'on' : ''}`}>{inWindow ? '当前在时间窗内' : '当前不在时间窗'}</span></div>
    <p className="presence-copy">前端本地设置，只影响宠物窗的静默活动动画和自动自我更新，不改 petd 后端配置。</p>

    <div className="autonomous-block"><strong>活动时间窗</strong><span>{windowText(config.windows)}</span>
      {config.windows.map((window, index) => <div className="autonomous-window-row" key={`${index}-${window.start}-${window.end}`}>
        <input type="time" value={window.start} aria-label={`第 ${index + 1} 个时间窗开始`} onChange={(event) => setWindow(index, { start: event.target.value })}/>
        <span>到</span>
        <input type="time" value={window.end} aria-label={`第 ${index + 1} 个时间窗结束`} onChange={(event) => setWindow(index, { end: event.target.value })}/>
        <button type="button" className="autonomous-mini" onClick={() => removeWindow(index)} aria-label={`删除第 ${index + 1} 个时间窗`}>删除</button>
      </div>)}
      <div className="autonomous-actions"><button type="button" className="autonomous-mini" onClick={addWindow} disabled={config.windows.length >= 4}>加一个时间窗</button><button type="button" className="autonomous-mini" onClick={resetWindows}>恢复默认（18–22、06–08）</button></div>
    </div>

    <div className="autonomous-block"><strong>没事干时自我更新</strong>
      <p className="autonomous-note">在时间窗内、系统闲置达到门槛、且聊天里也没动静时，让 AI 复盘最近对话并微调人格外圈（会花一次模型调用）。</p>
      <label className="autonomous-toggle"><input type="checkbox" checked={selfUpdate.enabled} onChange={(event) => setSelfUpdate({ enabled: event.target.checked })}/>启用自动自我更新</label>
      <div className="autonomous-grid">
        <label>闲置门槛（分钟）<input type="number" min={1} max={120} value={selfUpdate.idleMinutes} onChange={(event) => setSelfUpdate({ idleMinutes: Number(event.target.value) })}/></label>
        <label>每天最多（次）<input type="number" min={0} max={10} value={selfUpdate.maxPerDay} onChange={(event) => setSelfUpdate({ maxPerDay: Number(event.target.value) })}/></label>
        <label>两次间隔（分钟）<input type="number" min={15} max={720} value={selfUpdate.cooldownMinutes} onChange={(event) => setSelfUpdate({ cooldownMinutes: Number(event.target.value) })}/></label>
      </div>
    </div>

    <div className="autonomous-block"><strong>桌宠动作</strong>
      <p className="autonomous-note">静默模式默认开启：戳一戳只跳一下（仍会加心情），不发声、不弹气泡；静默活动只播小动画，自我更新也安静进行。关掉后恢复点击音效和台词气泡。</p>
      <label className="autonomous-toggle"><input type="checkbox" checked={silent} onChange={(event) => setSilent(event.target.checked)}/>静默模式（默认开启）</label>
    </div>

    <div className="presence-values">
      <div><span>最近一次自动更新</span><strong>{formatTime(state.lastAt)}</strong></div>
      <div><span>今天已自动更新</span><strong>{state.count} / {selfUpdate.maxPerDay}</strong></div>
      <div><span>上次结果</span><strong>{state.lastResult ? state.lastResult.changed ? `改了 ${state.lastResult.applied.join('、') || '人格外圈'}` : `没改：${state.lastResult.reason || '无变化'}` : '—'}</strong></div>
      <div><span>自动更新状态</span><strong>{allowance.ok ? '可以更新' : allowance.reason}</strong></div>
    </div>
    {state.lastError && <p className="presence-notice">上次自动更新失败：{state.lastError}</p>}

    <button className="presence-run" onClick={() => void evolveNow()} disabled={busy || !connected}>{busy ? '正在复盘…' : '现在自我更新一次'}</button>
    {notice && <p className="presence-notice" role="status">{notice}</p>}
    {error && <p className="presence-notice autonomous-error" role="status">{error}</p>}
  </section>;
}
