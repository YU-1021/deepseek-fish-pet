/**
 * 模型 API Key 的来源解析：secrets.json / 环境变量 / DSH 凭证库。
 *
 * 背景：DSH（DeepSeek Harness）会在 `$DSH_HOME/.credentials.yaml` 里保存
 * DeepSeek 的凭证（`refs.DEEPSEEK_API_KEY`）；而 petd 自己只认 secrets.json。
 * 为了不让用户维护两份 key，这里支持「auto」：secrets 里没有时直接读 DSH 的凭证库。
 *
 * 原则：
 *   - 只读，不写、不回显、不打印 key；
 *   - 解析失败一律当「没找到」，不抛错、不影响启动；
 *   - 优先顺序（auto）= secrets.json（含 PETD_LLM_API_KEY）→ DEEPSEEK_API_KEY 环境变量 → DSH 凭证库。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type LlmKeySource = 'secrets' | 'env' | 'dsh' | 'none';

export interface ResolvedLlmKey {
  apiKey: string;
  source: LlmKeySource;
}

export interface DshCredentialRecord {
  secret: string;
}

export interface DshCredentials {
  refs: Record<string, string>;
  records: Record<string, DshCredentialRecord>;
}

export interface ResolveLlmKeyOptions {
  /** 配置里的来源：auto（默认）/ secrets / env / dsh */
  source?: string;
  /** secrets.json 里的 key（loadSecrets 已经合并过 PETD_LLM_API_KEY） */
  secretsKey?: string;
  /** DSH home（含 .credentials.yaml）；空 = 自动探测 */
  dshHome?: string;
  env?: NodeJS.ProcessEnv;
}

const EMPTY: DshCredentials = { refs: {}, records: {} };

/** 极简 YAML 子集解析：只认 DSH 凭证文件里用到的 `records` / `refs` 两层。 */
export function parseDshCredentials(text: string): DshCredentials {
  const out: DshCredentials = { refs: {}, records: {} };
  let section: 'records' | 'refs' | '' = '';
  let recordName = '';
  let inPayload = false;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 0) {
      section = line.startsWith('records:') ? 'records' : line.startsWith('refs:') ? 'refs' : '';
      recordName = '';
      inPayload = false;
      continue;
    }
    if (section === 'refs') {
      const m = /^([A-Za-z_][\w.-]*):\s*(.+?)\s*$/.exec(line);
      if (m && indent >= 2) out.refs[m[1]!] = unquote(m[2]!);
      continue;
    }
    if (section === 'records') {
      if (indent <= 2 && line.endsWith(':')) {
        recordName = line.slice(0, -1).trim();
        inPayload = false;
        continue;
      }
      if (indent <= 4 && line === 'payload:') {
        inPayload = true;
        continue;
      }
      if (recordName && inPayload) {
        const m = /^secret:\s*(.+?)\s*$/.exec(line);
        if (m) out.records[recordName] = { secret: unquote(m[1]!) };
      }
      continue;
    }
  }
  return out;
}

function unquote(value: string): string {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  return v;
}

/** 探测 DSH home：显式配置 → DSH_HOME → DSH_PROFILE_DIR 的上级 → ~/.dsh */
export function resolveDshHome(explicit = '', env: NodeJS.ProcessEnv = process.env): string {
  if (explicit.trim()) return path.resolve(explicit.trim());
  if (env.DSH_HOME && env.DSH_HOME.trim()) return path.resolve(env.DSH_HOME.trim());
  if (env.DSH_PROFILE_DIR && env.DSH_PROFILE_DIR.trim()) {
    // DSH_PROFILE_DIR 形如 <home>/profiles/<name>；上两级才是 DSH home
    const profile = path.resolve(env.DSH_PROFILE_DIR.trim());
    const grand = path.dirname(path.dirname(profile));
    if (path.basename(grand) === '.dsh') return grand;
    const parent = path.dirname(profile);
    if (path.basename(parent) === '.dsh') return parent;
  }
  return path.join(os.homedir(), '.dsh');
}

/** 读 DSH 凭证库里的 DeepSeek key；找不到/解析失败返回空串。 */
export function readDshApiKey(home: string): string {
  let text = '';
  try {
    text = fs.readFileSync(path.join(home, '.credentials.yaml'), 'utf8');
  } catch {
    return '';
  }
  const parsed = parseDshCredentials(text);
  const ref = parsed.refs['DEEPSEEK_API_KEY'] ?? parsed.refs['deepseek_api_key'] ?? '';
  if (!ref) return '';
  // refs 的值有两种形态：直接是 key，或指向 records 里的记录名（取 payload.secret）
  const direct = parsed.records[ref]?.secret;
  if (direct) return direct;
  return ref;
}

export function resolveLlmApiKey(options: ResolveLlmKeyOptions = {}): ResolvedLlmKey {
  const env = options.env ?? process.env;
  const secretsKey = (options.secretsKey ?? '').trim();
  const envKey = (env.DEEPSEEK_API_KEY ?? '').trim();
  const dshKey = () => readDshApiKey(resolveDshHome(options.dshHome, env)).trim();
  const mode = (options.source ?? 'auto').trim();

  if (mode === 'secrets') return { apiKey: secretsKey, source: secretsKey ? 'secrets' : 'none' };
  if (mode === 'env') return { apiKey: envKey, source: envKey ? 'env' : 'none' };
  if (mode === 'dsh') {
    const key = dshKey();
    return { apiKey: key, source: key ? 'dsh' : 'none' };
  }
  if (secretsKey) return { apiKey: secretsKey, source: 'secrets' };
  if (envKey) return { apiKey: envKey, source: 'env' };
  const key = dshKey();
  return key ? { apiKey: key, source: 'dsh' } : { apiKey: '', source: 'none' };
}
