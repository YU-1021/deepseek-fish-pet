/**
 * 插件草稿自装测试：校验（清单 id/技能目录名/路径逃逸/重复安装）、拷贝、启用、审计与广播。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PetdError } from '@petd/protocol';
import type { AgentAuditLog } from '../kernel/agent-audit.js';
import { PluginStore } from './store.js';
import { installPluginDraft, inspectDraft } from './install.js';

interface Env {
  root: string;
  home: string;
  workspace: string;
  pluginsDir: string;
  store: PluginStore;
  events: string[];
  audits: Array<{ path: string; actor: string }>;
  audit: AgentAuditLog;
  deps: Parameters<typeof installPluginDraft>[1];
}

function makeEnv(): Env {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'petd-install-'));
  const home = path.join(root, 'home');
  const workspace = path.join(root, 'workspace');
  const pluginsDir = path.join(home, 'plugins');
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const store = new PluginStore({ dir: pluginsDir, stateFile: path.join(home, 'state', 'plugins.json') });
  store.ensure();
  const events: string[] = [];
  const audits: Array<{ path: string; actor: string }> = [];
  const audit = {
    append(input: { path: string; actor: string }) {
      audits.push(input);
      return input;
    },
  } as unknown as AgentAuditLog;
  const deps: Parameters<typeof installPluginDraft>[1] = { home, workspace, store, publish: (event) => events.push(event), audit };
  return { root, home, workspace, pluginsDir, store, events, audits, audit, deps };
}

function writeDraft(
  workspace: string,
  id: string,
  opts: { manifestId?: string; prompt?: string | null; skills?: Record<string, string> } = {}
): string {
  const dir = path.join(workspace, 'plugin-drafts', id);
  fs.mkdirSync(dir, { recursive: true });
  const manifestId = opts.manifestId ?? id;
  fs.writeFileSync(
    path.join(dir, 'plugin.json'),
    JSON.stringify({ id: manifestId, name: '生词小教练', version: '0.1.0', description: '收生词' }, null, 2),
    'utf8'
  );
  if (opts.prompt !== null) fs.writeFileSync(path.join(dir, 'prompt.md'), opts.prompt ?? '陪主人背单词。', 'utf8');
  const skills = opts.skills ?? { 'vocab-note': '# 记生词\n\n把生词记到 vocab/。' };
  for (const [name, body] of Object.entries(skills)) {
    const skillDir = path.join(dir, 'skills', name);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), body, 'utf8');
  }
  return dir;
}

test('installDraft：合法草稿拷贝进插件目录、启用、审计 actor=system、广播 plugin.installed', () => {
  const env = makeEnv();
  writeDraft(env.workspace, 'vocab-coach');
  const installed = installPluginDraft('vocab-coach', env.deps);
  assert.deepEqual(installed, { id: 'vocab-coach', name: '生词小教练', skills: 1, hasPrompt: true });
  const target = path.join(env.pluginsDir, 'vocab-coach');
  assert.equal(fs.existsSync(path.join(target, 'plugin.json')), true);
  assert.equal(fs.existsSync(path.join(target, 'prompt.md')), true);
  assert.equal(fs.existsSync(path.join(target, 'skills', 'vocab-note', 'SKILL.md')), true);
  const info = env.store.get('vocab-coach');
  assert.equal(info.enabled, true);
  assert.equal(info.skillCount, 1);
  assert.equal(info.hasPrompt, true);
  assert.equal(env.events.includes('plugin.installed'), true);
  assert.equal(env.audits.length, 1);
  assert.equal(env.audits[0]!.actor, 'system');
  assert.match(env.audits[0]!.path, /plugins\/vocab-coach/);
});

test('installDraft：plugin.json 的 id 必须和目录名一致', () => {
  const env = makeEnv();
  writeDraft(env.workspace, 'vocab-coach', { manifestId: 'other' });
  assert.throws(
    () => installPluginDraft('vocab-coach', env.deps),
    (e: unknown) => e instanceof PetdError && e.code === 'E_BAD_PARAMS'
  );
});

test('installDraft：草稿 id 不允许路径逃逸', () => {
  const env = makeEnv();
  assert.throws(
    () => installPluginDraft('../evil', env.deps),
    (e: unknown) => e instanceof PetdError && e.code === 'E_BAD_PARAMS'
  );
  assert.throws(
    () => installPluginDraft('a/b', env.deps),
    (e: unknown) => e instanceof PetdError && e.code === 'E_BAD_PARAMS'
  );
});

test('installDraft：技能目录名必须 ASCII', () => {
  const env = makeEnv();
  writeDraft(env.workspace, 'bad-skill', { skills: { '看游戏界面': '# x' } });
  assert.throws(
    () => installPluginDraft('bad-skill', env.deps),
    (e: unknown) => e instanceof PetdError && e.code === 'E_BAD_PARAMS'
  );
});

test('installDraft：既没 prompt 也没技能 → 拒绝', () => {
  const env = makeEnv();
  writeDraft(env.workspace, 'empty-draft', { prompt: null, skills: {} });
  assert.throws(
    () => installPluginDraft('empty-draft', env.deps),
    (e: unknown) => e instanceof PetdError && e.code === 'E_BAD_PARAMS'
  );
});

test('installDraft：重复安装报 E_CONFLICT，不覆盖已有插件', () => {
  const env = makeEnv();
  writeDraft(env.workspace, 'vocab-coach');
  installPluginDraft('vocab-coach', env.deps);
  assert.throws(
    () => installPluginDraft('vocab-coach', env.deps),
    (e: unknown) => e instanceof PetdError && e.code === 'E_CONFLICT'
  );
});

test('installDraft：不存在的草稿报 E_NOT_FOUND', () => {
  const env = makeEnv();
  assert.throws(
    () => installPluginDraft('nope', env.deps),
    (e: unknown) => e instanceof PetdError && e.code === 'E_NOT_FOUND'
  );
});

test('inspectDraft：只读校验，不改磁盘', () => {
  const env = makeEnv();
  writeDraft(env.workspace, 'vocab-coach');
  const before = fs.readdirSync(env.pluginsDir);
  const draft = inspectDraft(env.workspace, 'vocab-coach');
  assert.equal(draft.name, '生词小教练');
  assert.equal(draft.skills.length, 1);
  assert.equal(draft.prompt, '陪主人背单词。');
  assert.deepEqual(fs.readdirSync(env.pluginsDir), before);
});
