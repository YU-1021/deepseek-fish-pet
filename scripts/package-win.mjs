#!/usr/bin/env node
/**
 * 打包 Windows 便携版（免安装）：
 *   1. 复制 Electron 运行时（apps/pet-ui/node_modules/electron/dist）
 *   2. resources/app 放 electron/ + dist/ + package.json（不打 asar，便于排查）
 *   3. resources/petd 放 petd 产物 + 依赖 + koffi 原生库
 *   4. electron.exe 改名为「大肥鱼桌宠.exe」
 *
 * 用法：node scripts/package-win.mjs [version]
 * 依赖：pnpm install（Electron 运行时需要先下载好）、pnpm --filter petd deploy、pnpm -r build
 */
import fs from 'node:fs';
import path from 'node:path';

const PRODUCT_NAME = '大肥鱼桌宠';
const root = process.cwd();
const version = process.argv[2] || JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;

const buildDir = path.join(root, 'build');
const appSrc = path.join(buildDir, 'app-src');
const outDir = path.join(buildDir, 'out');
const petdSrc = path.join(buildDir, 'petd');
const electronDist = path.join(root, 'apps', 'pet-ui', 'node_modules', 'electron', 'dist');

function fail(message) {
  console.error(`[package] ${message}`);
  process.exit(1);
}

if (!fs.existsSync(path.join(petdSrc, 'dist', 'index.js'))) {
  fail(`找不到 petd 产物：${path.join(petdSrc, 'dist', 'index.js')}（先跑 pnpm --filter petd deploy）`);
}
if (!fs.existsSync(path.join(petdSrc, 'node_modules', '@koromix', 'koffi-win32-x64', 'win32_x64', 'koffi.node'))) {
  fail('找不到 koffi 原生库（@koromix/koffi-win32-x64）');
}
if (!fs.existsSync(path.join(electronDist, 'electron.exe'))) {
  fail(`找不到 Electron 运行时：${electronDist}（先在 apps/pet-ui 里 pnpm install）`);
}

// ── 1. 组装 app-src ──
fs.rmSync(appSrc, { recursive: true, force: true });
fs.mkdirSync(appSrc, { recursive: true });
for (const dir of ['electron', 'dist']) {
  const from = path.join(root, 'apps', 'pet-ui', dir);
  if (!fs.existsSync(from)) fail(`缺少 ${from}（先跑 pnpm -r build）`);
  fs.cpSync(from, path.join(appSrc, dir), { recursive: true });
}
fs.writeFileSync(
  path.join(appSrc, 'package.json'),
  `${JSON.stringify(
    {
      name: 'dayu-pet',
      productName: PRODUCT_NAME,
      version,
      main: 'electron/main.mjs',
      type: 'module',
      description: PRODUCT_NAME,
      author: 'dayu-pet',
    },
    null,
    2,
  )}\n`,
  'utf8',
);

// ── 2. 复制 Electron 运行时 ──
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const appOut = path.join(outDir, `${PRODUCT_NAME}-win32-x64`);
fs.cpSync(electronDist, appOut, { recursive: true });

// 运行时的默认应用占位不需要
fs.rmSync(path.join(appOut, 'resources', 'default_app.asar'), { force: true, recursive: true });

// 只留中英文语言包，压一压体积
const localesDir = path.join(appOut, 'locales');
if (fs.existsSync(localesDir)) {
  const keep = new Set(['en-US.pak', 'zh-CN.pak', 'zh-TW.pak']);
  for (const name of fs.readdirSync(localesDir)) {
    if (!keep.has(name)) fs.rmSync(path.join(localesDir, name), { force: true });
  }
}

// ── 3. 应用本体 + petd ──
const resourcesDir = path.join(appOut, 'resources');
fs.cpSync(appSrc, path.join(resourcesDir, 'app'), { recursive: true });
fs.cpSync(petdSrc, path.join(resourcesDir, 'petd'), { recursive: true });

// ── 4. exe 改名 + 兼容启动器 ──
const EXE_NAME = 'dayu-pet.exe';
fs.renameSync(path.join(appOut, 'electron.exe'), path.join(appOut, EXE_NAME));

// 部分安全软件会拦 Chromium 沙箱（表现：双击 exe 直接闪退，JS 都没跑到），
// 这个 bat 用 --no-sandbox 启动；内容保持纯 ASCII，避免 cmd 代码页把中文吃坏。
const bat = [
  '@echo off',
  'rem Compatibility mode: run with --no-sandbox (some antivirus blocks the Chromium sandbox)',
  'start "" "%~dp0dayu-pet.exe" --no-sandbox',
  'exit /b 0',
  '',
].join('\r\n');
fs.writeFileSync(path.join(appOut, '启动（兼容模式）.bat'), bat, 'latin1');

// 使用说明用带 BOM 的 UTF-8，记事本/资源管理器都认得
const readme = [
  '大肥鱼桌宠 便携版',
  '',
  '1. 双击 dayu-pet.exe 启动。',
  '2. 如果双击后没有任何窗口（被安全软件拦了沙箱），改双击「启动（兼容模式）.bat」。',
  '3. 数据都在本目录的 data\\ 下：data\\petd 是后端数据，data\\userdata 是界面缓存。',
  '4. 想换位置直接整个文件夹搬走即可；删除整个文件夹即卸载。',
  '',
].join('\r\n');
fs.writeFileSync(path.join(appOut, '使用说明.txt'), `\uFEFF${readme}`, 'utf8');

const sizeMb = (() => {
  let total = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else total += fs.statSync(full).size;
    }
  };
  walk(appOut);
  return Math.round(total / 1024 / 1024);
})();

console.log(`[package] version=${version} 输出=${appOut}（${sizeMb} MB）`);
