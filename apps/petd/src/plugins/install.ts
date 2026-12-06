/**
 * 插件草稿自装：她自己把插件包写到 `workspace/plugin-drafts/<id>/` 之后，
 * 主人放开 `config.plugins.allowSelfInstall` 时，由这里受控地拷进 `home/plugins/<id>/` 并启用。
 *
 * 设计原则：
 * - 不经过裸文件写（AI 仍然不能直接写 home/plugins），所有路径/清单/技能目录都在这里校验；
 * - 只接受「声明式」插件（plugin.json + prompt.md + skills/*\/SKILL.md），不执行任何脚本；
 * - 装之前先过清单：id 必须与目录一致、name 必填、技能目录名必须是 ASCII、每个技能必须有 SKILL.md；
 * - 装完进审计（actor=system）并广播 plugin.installed。
 */
import fs from 'node:fs';
import path from 'node:path';
import { PetdError } from '@petd/protocol';
import type { AgentAuditLog } from '../kernel/agent-audit.js';
import { isSafePluginId, type PluginStore } from './store.js';

/** 草稿目录（相对 memory 工作区） */
export const DRAFT_DIR = 'plugin-drafts';
export const MANIFEST_FILE = 'plugin.json';
export const PROMPT_FILE = 'prompt.md';
export const SKILLS_DIR = 'skills';
export const SKILL_FILE = 'SKILL.md';

const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MAX_PROMPT_CHARS = 20_000;
const MAX_SKILL_CHARS = 20_000;
const MAX_NAME_CHARS = 80;

export interface InstallDraftLogger {
  info?(message: string, extra?: Record<string, unknown>): void;
  warn?(message: string, extra?: Record<string, unknown>): void;
}

export interface InstallDraftDeps {
  /** petd home（审计路径用它算相对路径） */
  home: string;
  /** 记忆工作区目录（草稿在 <workspace>/plugin-drafts/<id>/） */
  workspace: string;
  /** 插件存储（拷完用它 enable） */
  store: PluginStore;
  logger?: InstallDraftLogger;
  publish?: (event: string, data?: unknown) => void;
  audit?: AgentAuditLog;
}

export interface InstalledDraft {
  id: string;
  name: string;
  skills: number;
  hasPrompt: boolean;
}

function bad(message: string): never {
  throw new PetdError('E_BAD_PARAMS', message);
}

function readText(file: string, what: string, maxChars: number): string {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new PetdError('E_NOT_FOUND', `草稿里缺少${what}：${file}`);
  }
  if (text.length > maxChars) bad(`${what}太长了（${text.length} 字，上限 ${maxChars}）`);
  return text;
}

/** 校验草稿并返回要拷的东西；不改磁盘 */
export function inspectDraft(workspace: string, draftId: string): {
  dir: string;
  manifestText: string;
  manifest: Record<string, unknown>;
  name: string;
  prompt: string | null;
  skills: Array<{ name: string; dir: string }>;
} {
  if (!isSafePluginId(draftId)) bad(`草稿 id 非法：${draftId}（只能是字母数字下划线连字符）`);
  const draftsRoot = path.resolve(workspace, DRAFT_DIR);
  const dir = path.resolve(draftsRoot, draftId);
  const rel = path.relative(draftsRoot, dir);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) bad(`草稿路径不对：${draftId}`);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new PetdError('E_NOT_FOUND', `没有这个插件草稿：${draftId}`);

  const manifestPath = path.join(dir, MANIFEST_FILE);
  const manifestText = readText(manifestPath, `插件清单 ${MANIFEST_FILE}`, 20_000);
  let manifest: Record<string, unknown>;
  try {
    const parsed = JSON.parse(manifestText) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) bad('plugin.json 必须是一个对象');
    manifest = parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof PetdError) throw error;
    bad('plugin.json 不是合法 JSON');
  }
  const manifestId = manifest['id'];
  if (manifestId !== undefined && manifestId !== draftId) bad(`plugin.json 里的 id（${String(manifestId)}）必须和草稿目录名（${draftId}）一致`);
  const name = typeof manifest['name'] === 'string' ? manifest['name'].trim() : '';
  if (name.length === 0) bad('plugin.json 缺少 name');
  if (name.length > MAX_NAME_CHARS) bad(`插件 name 太长了（上限 ${MAX_NAME_CHARS} 字）`);

  const promptPath = path.join(dir, PROMPT_FILE);
  const prompt = fs.existsSync(promptPath) ? readText(promptPath, 'prompt.md', MAX_PROMPT_CHARS).trim() : null;

  const skillsDir = path.join(dir, SKILLS_DIR);
  const skills: Array<{ name: string; dir: string }> = [];
  if (fs.existsSync(skillsDir)) {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (!SKILL_NAME_RE.test(entry.name)) bad(`技能目录名必须是 ASCII：${entry.name}`);
      const skillDir = path.join(skillsDir, entry.name);
      readText(path.join(skillDir, SKILL_FILE), `技能 ${entry.name} 的 ${SKILL_FILE}`, MAX_SKILL_CHARS);
      skills.push({ name: entry.name, dir: skillDir });
    }
  }
  if (skills.length === 0 && prompt === null) bad('草稿太少了：至少要有 prompt.md 或一个技能');
  return { dir, manifestText, manifest, name, prompt, skills };
}

/**
 * 安装一个插件草稿：校验 → 拷到 home/plugins/<id> → 启用 → 审计/广播。
 * @returns 装好的插件摘要（调用方可用 store.get(id) 拿完整 PluginInfo）
 */
export function installPluginDraft(draftId: string, deps: InstallDraftDeps): InstalledDraft {
  const draft = inspectDraft(deps.workspace, draftId);
  const target = path.join(deps.store.dir, draftId);
  if (fs.existsSync(target)) {
    throw new PetdError('E_CONFLICT', `已经装过插件 ${draftId} 了（要重装先删掉 ${path.join('plugins', draftId)}）`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(draft.dir, target, { recursive: true });
  try {
    deps.store.enable(draftId);
  } catch (error) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      /* 回滚失败就算了，至少把错误抛出去 */
    }
    throw error;
  }
  const installed: InstalledDraft = { id: draftId, name: draft.name, skills: draft.skills.length, hasPrompt: draft.prompt !== null };
  const reason = `自评安装插件草稿：${draftId}（技能 ${installed.skills} 个）`;
  try {
    deps.audit?.append({
      path: path.relative(deps.home, target).split(path.sep).join('/'),
      actor: 'system',
      action: 'write',
      reason,
      beforeText: null,
      afterText: JSON.stringify({ id: installed.id, name: installed.name, skills: installed.skills, hasPrompt: installed.hasPrompt }),
    });
  } catch (error) {
    deps.logger?.warn?.('插件安装审计失败（不影响安装）', { draftId, error: error instanceof Error ? error.message : String(error) });
  }
  deps.publish?.('plugin.installed', installed);
  deps.logger?.info?.('插件草稿已安装', { id: draftId, name: draft.name, skills: draft.skills.length });
  return installed;
}
