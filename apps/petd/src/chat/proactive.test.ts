/**
 * ChatService.proactive 测试：主动开口时不伪造用户消息，只落库 assistant + 发 chat.proactive。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventBus } from '../kernel/events.js';
import { DEFAULT_CONFIG } from '../kernel/config.js';
import type { CompleteOptions, LlmMessage, LlmReply } from '../llm/client.js';
import { PauseGate } from '../kernel/pause.js';
import { ChatStore } from './store.js';
import { ChatService, type ChatServiceOptions } from './service.js';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'petd-proactive-'));
}

class ScriptedLlm {
  readonly calls: LlmMessage[][] = [];
  text = '在呢，刚才盯着你屏幕看了半天。';
  fail: Error | null = null;

  async complete(opts: CompleteOptions): Promise<LlmReply> {
    this.calls.push(opts.messages.map((m) => ({ ...m })));
    if (this.fail) throw this.fail;
    return { text: this.text, model: 'fake-model', usage: { promptTokens: 9, completionTokens: 4, totalTokens: 13 } };
  }
}

interface Harness {
  dir: string;
  store: ChatStore;
  llm: ScriptedLlm;
  bus: EventBus;
  service: ChatService;
}

function makeHarness(extra: Partial<ChatServiceOptions> = {}): Harness {
  const dir = tmpDir();
  const store = new ChatStore({ dir });
  const llm = new ScriptedLlm();
  const bus = new EventBus(() => 123);
  const service = new ChatService({
    store,
    llm,
    chat: { ...DEFAULT_CONFIG.chat },
    publish: (event, data) => {
      bus.emit(event, data);
    },
    systemPrompt: () => '你是大肥鱼',
    now: () => '2026-01-01T00:00:00.000Z',
    ...extra,
  });
  return { dir, store, llm, bus, service };
}

test('主动开口：只落库 assistant 消息，广播 chat.proactive，不伪造用户消息', async () => {
  const h = makeHarness();
  const seen: string[] = [];
  h.bus.on('chat.proactive', () => seen.push('proactive'));
  h.bus.on('chat.assistant_message', () => seen.push('assistant'));
  h.bus.on('chat.user_message', () => seen.push('user'));

  const res = await h.service.proactive({ reason: 'idle', instruction: '聊聊你在干嘛' });
  assert.equal(res.assistantMessage.role, 'assistant');
  assert.equal(res.assistantMessage.content, h.llm.text);
  assert.deepEqual(seen, ['proactive', 'assistant']);

  const session = h.store.get(res.session.id);
  assert.ok(session);
  assert.deepEqual(
    session.messages.map((m) => `${m.role}:${m.content}`),
    [`assistant:${h.llm.text}`],
  );
  // 提示词里带「自己主动开口」的指令，而不是用户消息
  const last = h.llm.calls[0] ?? [];
  assert.equal(last.at(-1)?.role, 'system');
  assert.match(String(last.at(-1)?.content), /主动/);
});

test('没有会话时自动建一个；有会话时接着最近的会话', async () => {
  const h = makeHarness();
  const first = await h.service.proactive({ reason: 'manual' });
  assert.equal(first.session.messageCount, 1);

  const sent = await h.service.send({ sessionId: first.session.id, text: '你好呀' });
  assert.equal(sent.session.messageCount, 3);

  const second = await h.service.proactive({ reason: 'idle' });
  assert.equal(second.session.id, first.session.id);
  assert.equal(second.session.messageCount, 4);
});

test('模型没给出文本：抛 E_LLM_EMPTY，不落库、不发 chat.proactive', async () => {
  const h = makeHarness();
  h.llm.text = '   ';
  let proactive = 0;
  h.bus.on('chat.proactive', () => {
    proactive += 1;
  });
  await assert.rejects(() => h.service.proactive({ reason: 'idle' }), { code: 'E_LLM_EMPTY' } as unknown as Error);
  assert.equal(proactive, 0);
  // 主会话空壳可以留着（下一次聊天/开口会用它），但里面不能有消息
  const sessions = h.service.listSessions();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.messageCount, 0);
});

test('运行暂停时拒绝开口', async () => {
  const gate = new PauseGate();
  const h = makeHarness({ pauseGate: gate });
  gate.pause('主人暂停了');
  await assert.rejects(() => h.service.proactive({ reason: 'idle' }), { code: 'E_UNAVAILABLE' } as unknown as Error);
});
