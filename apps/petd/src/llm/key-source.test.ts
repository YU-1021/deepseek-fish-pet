/**
 * 模型 API Key 来源解析测试：DSH 凭证库解析、来源优先级、显式来源覆盖。
 * 全部用临时目录 + 假 key，不碰真实凭证、不打印任何 key。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseDshCredentials,
  readDshApiKey,
  resolveDshHome,
  resolveLlmApiKey,
} from './key-source.js';

const DSHS_YAML = [
  'version: 1',
  'records:',
  '  client-connection/browser-session:',
  '    kind: grant',
  '    payload:',
  '      version: 1',
  '      secret: browser-secret',
  '  deepseek-api-key:',
  '    kind: grant',
  '    payload:',
  '      version: 1',
  '      secret: sk-from-record',
  'refs:',
  '  DEEPSEEK_API_KEY: sk-direct',
  '',
].join('\n');

function makeDshHome(yaml = DSHS_YAML): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'petd-dsh-'));
  fs.writeFileSync(path.join(dir, '.credentials.yaml'), yaml, 'utf8');
  return dir;
}

test('parseDshCredentials：读出 records.payload.secret 与 refs', () => {
  const parsed = parseDshCredentials(DSHS_YAML);
  assert.equal(parsed.refs['DEEPSEEK_API_KEY'], 'sk-direct');
  assert.equal(parsed.records['deepseek-api-key']?.secret, 'sk-from-record');
  assert.equal(parsed.records['client-connection/browser-session']?.secret, 'browser-secret');
});

test('parseDshCredentials：坏文件/空文本不抛错', () => {
  assert.deepEqual(parseDshCredentials(''), { refs: {}, records: {} });
  assert.deepEqual(parseDshCredentials('不是 yaml:::'), { refs: {}, records: {} });
});

test('readDshApiKey：refs 直接是 key', () => {
  const home = makeDshHome();
  assert.equal(readDshApiKey(home), 'sk-direct');
});

test('readDshApiKey：refs 指向 records 时取 payload.secret', () => {
  const home = makeDshHome(DSHS_YAML.replace('DEEPSEEK_API_KEY: sk-direct', 'DEEPSEEK_API_KEY: deepseek-api-key'));
  assert.equal(readDshApiKey(home), 'sk-from-record');
});

test('readDshApiKey：文件不存在返回空串', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'petd-dsh-empty-'));
  assert.equal(readDshApiKey(dir), '');
});

test('resolveDshHome：显式 > DSH_HOME > DSH_PROFILE_DIR 上级 > ~/.dsh', () => {
  assert.equal(resolveDshHome('F:\\DSH\\.dsh', {}), path.resolve('F:\\DSH\\.dsh'));
  assert.equal(resolveDshHome('', { DSH_HOME: 'F:\\DSH\\.dsh' }), path.resolve('F:\\DSH\\.dsh'));
  assert.equal(resolveDshHome('', { DSH_PROFILE_DIR: 'F:\\DSH\\.dsh\\profiles\\desktop' }), path.resolve('F:\\DSH\\.dsh'));
  assert.equal(resolveDshHome('', {}), path.join(os.homedir(), '.dsh'));
});

test('resolveLlmApiKey auto：secrets 优先', () => {
  const home = makeDshHome();
  assert.deepEqual(resolveLlmApiKey({ secretsKey: 'sk-from-secrets', dshHome: home, env: {} }), {
    apiKey: 'sk-from-secrets',
    source: 'secrets',
  });
});

test('resolveLlmApiKey auto：secrets 为空时读 DSH', () => {
  const home = makeDshHome();
  assert.deepEqual(resolveLlmApiKey({ secretsKey: '', dshHome: home, env: {} }), {
    apiKey: 'sk-direct',
    source: 'dsh',
  });
});

test('resolveLlmApiKey auto：DEEPSEEK_API_KEY 优先于 DSH、低于 secrets', () => {
  const home = makeDshHome();
  assert.equal(resolveLlmApiKey({ secretsKey: '', dshHome: home, env: { DEEPSEEK_API_KEY: 'sk-env' } }).source, 'env');
  assert.equal(resolveLlmApiKey({ secretsKey: 'sk-from-secrets', dshHome: home, env: { DEEPSEEK_API_KEY: 'sk-env' } }).apiKey, 'sk-from-secrets');
});

test('resolveLlmApiKey：keySource=secrets/env/dsh 各自只看一处', () => {
  const home = makeDshHome();
  assert.deepEqual(resolveLlmApiKey({ source: 'secrets', secretsKey: '', dshHome: home, env: { DEEPSEEK_API_KEY: 'sk-env' } }), {
    apiKey: '',
    source: 'none',
  });
  assert.deepEqual(resolveLlmApiKey({ source: 'env', secretsKey: 'sk-from-secrets', dshHome: home, env: { DEEPSEEK_API_KEY: 'sk-env' } }), {
    apiKey: 'sk-env',
    source: 'env',
  });
  assert.deepEqual(resolveLlmApiKey({ source: 'dsh', secretsKey: 'sk-from-secrets', dshHome: home, env: {} }), {
    apiKey: 'sk-direct',
    source: 'dsh',
  });
});

test('resolveLlmApiKey：都找不到时返回 none，不抛错', () => {
  assert.deepEqual(resolveLlmApiKey({ secretsKey: '', dshHome: 'C:\\not-exist-dsh-home', env: {} }), {
    apiKey: '',
    source: 'none',
  });
});
