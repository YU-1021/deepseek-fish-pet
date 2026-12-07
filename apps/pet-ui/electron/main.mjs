import { app, BrowserWindow, ipcMain, Menu, nativeImage, powerMonitor, screen, Tray } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// 打包成 exe 后：可写数据放 exe 同级的 data/ 下（解压即用，不往 Program Files 里写）
const portableRoot = app.isPackaged ? path.dirname(app.getPath('exe')) : null;

// The floating pet is a transparent always-on-top window. Chromium otherwise
// backgrounds it and freezes the portrait webm / CSS animations.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

// 注意：部分安全软件会把 Chromium 沙箱拦成「启动即崩」，而这个崩溃发生在主进程 JS 加载之前，
// 应用自己没法兜底。发布包里附带的「启动（兼容模式）.bat」会用 --no-sandbox 启动。

// 自带的 Chromium 缓存/单例锁如果落在 %APPDATA% 会被安全软件拦成 0x5（应用直接退出），
// 默认把 userData 放到项目目录里（打包版放 exe 旁的 data/）；可用 PETUI_USER_DATA 覆盖。
const userDataDir = process.env.PETUI_USER_DATA?.trim()
  ? path.resolve(process.env.PETUI_USER_DATA.trim())
  : portableRoot
    ? path.join(portableRoot, 'data', 'userdata')
    : path.resolve(here, '..', '.userdata');
try {
  fs.mkdirSync(userDataDir, { recursive: true });
  app.setPath('userData', userDataDir);
} catch (error) {
  console.error('设置 userData 失败', error);
}
// petd 的 home 同样避开 %APPDATA%（Electron 进程在那边写文件会被安全软件拦），
// 默认放到项目根目录的 .petd-home（打包版放 exe 旁 data/petd）；第一次启动会把旧数据迁移过来。
if (!process.env.PETD_HOME?.trim()) {
  process.env.PETD_HOME = portableRoot
    ? path.join(portableRoot, 'data', 'petd')
    : path.resolve(here, '..', '..', '..', '.petd-home');
}
try {
  fs.mkdirSync(process.env.PETD_HOME, { recursive: true });
} catch (error) {
  console.error('创建 petd home 失败', error);
}
let mainWindow;
let petWindow;
let approvalWindow;
let cuaPermission;
let dshApproval;
let tray;
let memoryWorkspace;
const thumbnailCache = new Map();
let petDragTimer;
let petDrag;
let petHitRegions;
let petHitTimer;
let petMouseIgnored;
/** 由本应用启动的 petd 子进程（外部已在跑时为 undefined） */
let petdChild;
let petdChildExited = false;
function petdHome() {
  if (process.env.PETD_HOME?.trim()) return path.resolve(process.env.PETD_HOME);
  const base = process.env.APPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(base, 'dayu-pet', 'petd');
}
function petdEntry() {
  // 打包版：petd 作为 extraResource 放在 resources/petd（asar 里的文件没法被 spawn）
  if (app.isPackaged) {
    const packaged = path.join(process.resourcesPath, 'petd', 'dist', 'index.js');
    if (fs.existsSync(packaged)) return packaged;
  }
  return path.resolve(here, '../../petd/dist/index.js');
}
/** 首次切到项目内 petd home 时，把旧 %APPDATA%\dayu-pet\petd 的数据搬过来（跳过语音缓存） */
function migrateLegacyPetdHome() {
  const target = petdHome();
  const base = process.env.APPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Roaming');
  const source = path.join(base, 'dayu-pet', 'petd');
  try {
    if (path.resolve(source) === path.resolve(target)) return;
    if (fs.existsSync(path.join(target, 'config.json'))) return;
    if (!fs.existsSync(path.join(source, 'config.json'))) return;
    fs.cpSync(source, target, {
      recursive: true,
      filter: (src) => !/[\\/]voice-cache([\\/]|$)/.test(src) && !/[\\/]gateway\.json$/.test(src),
    });
  } catch (error) {
    console.error('迁移旧 petd 数据失败', error);
  }
}
/** 探测 127.0.0.1:port 是否有 petd 在监听 */
function petdPortAlive(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port, timeout: 800 });
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
  });
}
/**
 * 确保 petd 后端在跑：优先复用已在监听的实例；否则用 Electron 自带的 Node
 * （ELECTRON_RUN_AS_NODE）在隐藏窗口里启动 apps/petd/dist/index.js。
 * 这样启动桌宠不需要 cmd/pnpm，也不会弹控制台窗口。
 */
async function ensurePetd() {
  migrateLegacyPetdHome();
  const logPath = path.join(petdHome(), 'launcher.log');
  const log = (msg) => { try { fs.appendFileSync(logPath, `${new Date().toISOString()} ${msg}\n`); } catch { /* ignore */ } };
  try {
    const file = path.join(petdHome(), 'gateway.json');
    if (fs.existsSync(file)) {
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (record && Number.isInteger(record.port) && record.port > 0 && await petdPortAlive(record.port)) {
        log(`reuse running petd on ${record.port}`);
        return 'reused';
      }
      fs.rmSync(file, { force: true });
    }
  } catch { /* 旧文件坏了就删掉重来 */ }
  const entry = petdEntry();
  if (!fs.existsSync(entry)) { log(`missing entry ${entry}`); return 'missing'; }
  log(`spawn ${entry} with ${process.execPath}`);
  petdChild = spawn(process.execPath, [entry], {
    cwd: path.dirname(path.dirname(entry)),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  petdChildExited = false;
  petdChild.on('exit', (code, signal) => { log(`petd exited code=${code} signal=${signal}`); petdChildExited = true; petdChild = undefined; });
  petdChild.on('error', (error) => { log(`petd spawn error ${error.message}`); petdChildExited = true; petdChild = undefined; });
  return 'spawned';
}
function stopOwnPetd() {
  if (!petdChild) return;
  const child = petdChild;
  petdChild = undefined;
  try { child.kill(); } catch { /* ignore */ }
}
function resolveBlobPath(name) {
  if (!memoryWorkspace || typeof name !== 'string' || name === '' || path.basename(name) !== name) throw new Error('附件路径无效');
  const blobRoot = path.resolve(memoryWorkspace, 'blobs');
  const candidate = path.resolve(blobRoot, name);
  if (path.dirname(candidate) !== blobRoot) throw new Error('附件路径超出 blobs 目录');
  const realWorkspace = fs.realpathSync(memoryWorkspace);
  const realRoot = fs.realpathSync(blobRoot);
  if (realRoot !== path.join(realWorkspace, 'blobs')) throw new Error('附件目录不能是工作区外的链接');
  const realFile = fs.realpathSync(candidate);
  const relative = path.relative(realRoot, realFile);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('附件路径超出 blobs 目录');
  return realFile;
}
ipcMain.handle('petd:bootstrap', () => {
  try {
    const home = petdHome();
    const gateway = JSON.parse(fs.readFileSync(path.join(home, 'gateway.json'), 'utf8'));
    const { token } = JSON.parse(fs.readFileSync(path.join(home, 'token.json'), 'utf8'));
    if (!Number.isInteger(gateway.port) || gateway.port < 1 || gateway.port > 65535 || typeof token !== 'string') throw new Error('petd 连接信息无效');
    return { port: gateway.port, token, version: gateway.version };
  } catch (error) {
    return { error: error instanceof Error ? error.message : '无法读取 petd 连接信息' };
  }
});
ipcMain.handle('memory:set-workspace', (_event, workspace) => {
  const expected = path.resolve(petdHome(), 'workspace');
  const candidate = typeof workspace === 'string' ? path.resolve(workspace) : '';
  if (candidate !== expected) throw new Error('petd workspace 路径与本机配置不符');
  memoryWorkspace = expected;
  return true;
});
ipcMain.handle('blob:thumbnail', (_event, input) => {
  const { name, sha256 } = input && typeof input === 'object' ? input : {};
  if (typeof sha256 !== 'string' || !/^[a-f\d]{64}$/i.test(sha256)) throw new Error('附件 SHA-256 无效');
  const blobPath = resolveBlobPath(name);
  const cached = thumbnailCache.get(sha256);
  if (cached) return cached;
  const image = nativeImage.createFromPath(blobPath);
  if (image.isEmpty()) throw new Error('无法读取图片附件');
  const size = image.getSize();
  const scale = Math.min(1, 256 / Math.max(size.width, size.height));
  const dataUrl = image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), quality: 'good' }).toDataURL();
  thumbnailCache.set(sha256, dataUrl);
  if (thumbnailCache.size > 128) thumbnailCache.delete(thumbnailCache.keys().next().value);
  return dataUrl;
});
ipcMain.handle('blob:file-url', (_event, input) => {
  const { name } = input && typeof input === 'object' ? input : {};
  return pathToFileURL(resolveBlobPath(name)).href;
});
ipcMain.handle('game:read-capture', (_event, filePath) => {
  if (typeof filePath !== 'string' || !/\.(png|jpe?g|webp)$/i.test(filePath)) throw new Error('游戏截图路径无效');
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) throw new Error('游戏截图文件不存在');
  const stat = fs.statSync(resolved);
  if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('游戏截图文件异常');
  const image = nativeImage.createFromPath(resolved);
  if (image.isEmpty()) throw new Error('无法读取游戏截图');
  return image.toDataURL();
});
ipcMain.handle('system:idle-seconds', () => {
  try {
    return powerMonitor.getSystemIdleTime();
  } catch {
    return -1;
  }
});
ipcMain.handle('pet:show-chat', () => { mainWindow?.show(); mainWindow?.focus(); });
ipcMain.handle('pet:approval-open', (event) => {
  if (event.sender !== mainWindow?.webContents && event.sender !== approvalWindow?.webContents) return false;
  if (!approvalWindow || approvalWindow.isDestroyed()) createApprovalWindow();
  else approvalWindow.showInactive();
  return true;
});
ipcMain.handle('pet:approval-close', (event) => {
  if (event.sender !== mainWindow?.webContents && event.sender !== approvalWindow?.webContents) return false;
  if (approvalWindow && !approvalWindow.isDestroyed()) approvalWindow.close();
  return true;
});
ipcMain.handle('pet:cua-permission-open', (event, permission) => {
  if (event.sender !== mainWindow?.webContents && event.sender !== approvalWindow?.webContents) return false;
  cuaPermission = permission && typeof permission.id === 'string' ? permission : undefined;
  if (!approvalWindow || approvalWindow.isDestroyed()) createApprovalWindow();
  else { approvalWindow.webContents.send('pet:cua-permission', cuaPermission); approvalWindow.showInactive(); }
  return true;
});
ipcMain.handle('pet:cua-permission-read', (event) => {
  if (event.sender !== approvalWindow?.webContents) return null;
  return cuaPermission ?? null;
});
ipcMain.handle('pet:cua-permission-clear', (event, id) => {
  if (event.sender !== mainWindow?.webContents && event.sender !== approvalWindow?.webContents) return false;
  if (!id || cuaPermission?.id === id) {
    cuaPermission = undefined;
    approvalWindow?.webContents.send('pet:cua-permission', null);
    mainWindow?.webContents.send('pet:cua-permission', null);
  }
  return true;
});
ipcMain.handle('pet:dsh-approval-open', (event, approval) => {
  if (event.sender !== mainWindow?.webContents && event.sender !== approvalWindow?.webContents) return false;
  dshApproval = approval && typeof approval.id === 'string' ? approval : undefined;
  if (!approvalWindow || approvalWindow.isDestroyed()) createApprovalWindow();
  else { approvalWindow.webContents.send('pet:dsh-approval', dshApproval); approvalWindow.showInactive(); }
  return true;
});
ipcMain.handle('pet:dsh-approval-read', (event) => event.sender === approvalWindow?.webContents ? dshApproval ?? null : null);
ipcMain.handle('pet:dsh-approval-clear', (event, id) => {
  if (event.sender !== mainWindow?.webContents && event.sender !== approvalWindow?.webContents) return false;
  if (!id || dshApproval?.id === id) {
    dshApproval = undefined;
    approvalWindow?.webContents.send('pet:dsh-approval', null);
    mainWindow?.webContents.send('pet:dsh-approval', null);
  }
  return true;
});
function createApprovalWindow() {
  const { x, y, width } = screen.getPrimaryDisplay().workArea;
  approvalWindow = new BrowserWindow({
    width: 420, height: 330, x: Math.max(x, x + width - 438), y: y + 24,
    frame: false, transparent: false, backgroundColor: '#f7f5f1',
    alwaysOnTop: true, resizable: false, minimizable: false, maximizable: false,
    skipTaskbar: true, show: false,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  approvalWindow.setAlwaysOnTop(true, 'screen-saver');
  if (process.env.VITE_DEV_SERVER_URL) void approvalWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}?approval=1`);
  else void approvalWindow.loadFile(path.join(here, '../dist/index.html'), { query: { approval: '1' } });
  approvalWindow.once('ready-to-show', () => approvalWindow?.showInactive());
  approvalWindow.on('closed', () => { approvalWindow = undefined; });
}
function dragPetStep() {
  if (!petDrag || !petWindow || petWindow.isDestroyed()) return endPetDrag();
  const cursor = screen.getCursorScreenPoint();
  if (!petDrag.moved && Math.hypot(cursor.x - petDrag.cursorX, cursor.y - petDrag.cursorY) < 6) return;
  petDrag.moved = true;
  const x = Math.round(petDrag.windowX + cursor.x - petDrag.cursorX);
  const y = Math.round(petDrag.windowY + cursor.y - petDrag.cursorY);
  const [currentX, currentY] = petWindow.getPosition();
  if (Math.abs(x - currentX) <= 1 && Math.abs(y - currentY) <= 1) return;
  petWindow.setBounds({ ...petDrag.bounds, x, y });
}
function startPetDrag() {
  if (!petWindow || petWindow.isDestroyed()) return;
  endPetDrag();
  const [windowX, windowY] = petWindow.getPosition();
  const cursor = screen.getCursorScreenPoint();
  petDrag = { windowX, windowY, cursorX: cursor.x, cursorY: cursor.y, bounds: petWindow.getBounds(), moved: false };
  petMouseIgnored = false;
  petWindow.setIgnoreMouseEvents(false, { forward: true });
  petDragTimer = setInterval(dragPetStep, 8);
}
function endPetDrag() {
  if (petDragTimer) clearInterval(petDragTimer);
  petDragTimer = undefined;
  petDrag = undefined;
  updatePetMousePassthrough();
}
ipcMain.handle('pet:drag-start', (event) => { if (event.sender === petWindow?.webContents) startPetDrag(); });
ipcMain.handle('pet:drag-end', (event) => { if (event.sender === petWindow?.webContents) endPetDrag(); });
ipcMain.on('pet:hit-regions', (event, input) => {
  if (event.sender !== petWindow?.webContents || !Array.isArray(input)) return;
  const { width, height } = petWindow.getBounds();
  petHitRegions = input.slice(0, 4).flatMap((region) => {
    if (!region || ![region.x, region.y, region.width, region.height].every(Number.isFinite)) return [];
    const x = Math.max(0, Math.min(width, region.x));
    const y = Math.max(0, Math.min(height, region.y));
    const right = Math.max(x, Math.min(width, region.x + region.width));
    const bottom = Math.max(y, Math.min(height, region.y + region.height));
    return right > x && bottom > y ? [{ x, y, width: right - x, height: bottom - y }] : [];
  });
  petMouseIgnored = undefined;
});
function updatePetMousePassthrough() {
  if (!petWindow || petWindow.isDestroyed()) return;
  const cursor = screen.getCursorScreenPoint();
  const [windowX, windowY] = petWindow.getPosition();
  const localX = cursor.x - windowX;
  const localY = cursor.y - windowY;
  const inside = !petHitRegions?.length || petHitRegions.some(({ x, y, width, height }) => localX >= x && localY >= y && localX < x + width && localY < y + height);
  const ignore = !petDrag && !inside;
  if (petMouseIgnored === ignore) return;
  petMouseIgnored = ignore;
  try { petWindow.setIgnoreMouseEvents(ignore, { forward: true }); } catch { /* window may be closing */ }
}
function startPetHitLoop() {
  if (petHitTimer) clearInterval(petHitTimer);
  petMouseIgnored = undefined;
  updatePetMousePassthrough();
  petHitTimer = setInterval(updatePetMousePassthrough, 12);
}
ipcMain.handle('pet:resize', (event, requestedHeight) => {
  if (event.sender !== petWindow?.webContents || !petWindow || petWindow.isDestroyed()) return 190;
  const height = Math.ceil(Math.min(420, Math.max(190, Number(requestedHeight) || 190)));
  const bounds = petWindow.getBounds();
  // Change only size here. Refeeding rounded x/y during a transparent-window
  // resize can shift its physical origin on scaled Windows displays.
  if (bounds.height !== height) petWindow.setSize(bounds.width, height);
  if (petDrag) petDrag.bounds = { ...petDrag.bounds, height };
  return height;
});
ipcMain.handle('pet:show-menu', () => {
  if (!petWindow || petWindow.isDestroyed()) return;
  Menu.buildFromTemplate([
    { label: '打开聊天面板', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
    { label: '隐藏宠物', click: () => petWindow?.hide() },
    { type: 'separator' },
    { label: '退出桌宠', click: () => app.quit() },
  ]).popup({ window: petWindow });
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120, height: 760, minWidth: 820, minHeight: 600,
    title: '大肥鱼桌宠', backgroundColor: '#f7f5f1',
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  // 确保主窗一定出现在主屏内（避免历史/系统窗口位置把它放到屏幕外）。
  mainWindow.center();
  mainWindow.show();
  if (process.env.VITE_DEV_SERVER_URL) void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  else void mainWindow.loadFile(path.join(here, '../dist/index.html'));
  petWindow = new BrowserWindow({
    width: 280, height: 190, x: 80, y: 120, frame: false, transparent: true,
    alwaysOnTop: true, resizable: false, skipTaskbar: true, show: true,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  petWindow.setAlwaysOnTop(true, 'screen-saver');
  if (process.env.VITE_DEV_SERVER_URL) void petWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}?pet=1`);
  else void petWindow.loadFile(path.join(here, '../dist/index.html'), { query: { pet: '1' } });
  petWindow.on('closed', () => { endPetDrag(); if (petHitTimer) clearInterval(petHitTimer); petHitTimer = undefined; petHitRegions = undefined; petMouseIgnored = undefined; petWindow = undefined; });
  startPetHitLoop();
  const iconSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="9" fill="#687f62"/><text x="16" y="23" text-anchor="middle" font-size="21">🐟</text></svg>';
  tray = new Tray(nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(iconSvg).toString('base64')}`));
  tray.setToolTip('大肥鱼桌宠');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开聊天面板', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
    { label: '显示/隐藏宠物', click: () => { if (!petWindow || petWindow.isDestroyed()) createPetWindow(); else petWindow.isVisible() ? petWindow.hide() : petWindow.show(); } },
    { type: 'separator' },
    { label: '退出桌宠', click: () => app.quit() },
  ]));
}
function createPetWindow() {
  petWindow = new BrowserWindow({ width: 280, height: 190, x: 80, y: 120, frame: false, transparent: true, alwaysOnTop: true, resizable: false, skipTaskbar: true, show: true, webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  petWindow.setAlwaysOnTop(true, 'screen-saver');
  if (process.env.VITE_DEV_SERVER_URL) void petWindow.loadURL(`${process.env.VITE_DEV_SERVER_URL}?pet=1`); else void petWindow.loadFile(path.join(here, '../dist/index.html'), { query: { pet: '1' } });
  petWindow.on('closed', () => { endPetDrag(); if (petHitTimer) clearInterval(petHitTimer); petHitTimer = undefined; petHitRegions = undefined; petMouseIgnored = undefined; petWindow = undefined; });
  startPetHitLoop();
}
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady().then(async () => {
    // 先确保后端在跑（已运行则复用），再开窗；全程无控制台窗口。
    try {
      await ensurePetd();
    } catch (error) {
      console.error('petd 启动失败', error);
    }
    createWindow();
  });
  app.on('before-quit', () => { stopOwnPetd(); });
}
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
