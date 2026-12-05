const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Client, Authenticator } = require('minecraft-launcher-core');

const GAME_ROOT = process.platform === 'win32'
  ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), '.zmcl')
  : path.join(os.homedir(), '.zmcl');
const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
let mainWindow;
let launching = false;

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 760,
    minHeight: 650,
    backgroundColor: '#0c100e',
    title: 'Zakam Minecraft Launcher',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'index.html'));
}

function getInstalledVersions() {
  const versionsDir = path.join(GAME_ROOT, 'versions');
  if (!fs.existsSync(versionsDir)) return [];
  return fs.readdirSync(versionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(versionsDir, entry.name, `${entry.name}.json`)))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

ipcMain.handle('launcher:get-state', () => ({ root: GAME_ROOT, installed: getInstalledVersions() }));
ipcMain.handle('launcher:get-versions', async () => {
  const response = await fetch(MANIFEST_URL, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Не удалось получить список версий (HTTP ${response.status}).`);
  const manifest = await response.json();
  return { latest: manifest.latest?.release, versions: manifest.versions.map(({ id, type, releaseTime }) => ({ id, type, releaseTime })) };
});
ipcMain.handle('launcher:open-folder', async () => {
  fs.mkdirSync(GAME_ROOT, { recursive: true });
  await shell.openPath(GAME_ROOT);
  return true;
});
ipcMain.handle('launcher:launch', async (_event, settings) => {
  if (launching) throw new Error('Игра уже запускается. Подожди немного.');
  const nickname = String(settings?.nickname || '').trim();
  const version = String(settings?.version || '').trim();
  const versionType = String(settings?.versionType || 'release');
  if (!/^[A-Za-z0-9_]{3,16}$/.test(nickname)) throw new Error('Ник должен содержать от 3 до 16 латинских букв, цифр или символов _.');
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/.test(version)) throw new Error('Выбери корректную версию Minecraft.');
  if (!['release', 'snapshot', 'old_beta', 'old_alpha'].includes(versionType)) throw new Error('Этот тип версии не поддерживается.');

  launching = true;
  fs.mkdirSync(GAME_ROOT, { recursive: true });
  send('launcher:progress', { stage: 'downloading', message: `Подготовка Minecraft ${version}…`, percent: 0 });
  const launcher = new Client();
  let launchFailure = '';
  let childStarted = false;
  launcher.on('debug', (message) => {
    const text = String(message || '');
    if (/couldn't start minecraft|failed to start/i.test(text)) launchFailure = text.replace(/^.*?:\s*/, '').slice(0, 220);
    if (/download|asset|library|version|java/i.test(text)) {
      send('launcher:progress', { stage: 'downloading', message: 'Загрузка игровых файлов…', detail: text.slice(0, 180) });
    }
  });
  launcher.on('progress', (event) => {
    const total = Number(event?.total) || 0;
    const task = Number(event?.task) || 0;
    const percent = total ? Math.min(90, 8 + Math.round(task / total * 82)) : undefined;
    const label = event?.type === 'assets' || event?.type === 'assets-copy' ? 'Загрузка игровых ресурсов…' : 'Загрузка библиотек Minecraft…';
    send('launcher:progress', { stage: 'downloading', message: label, percent, detail: total ? `${task.toLocaleString('ru-RU')} из ${total.toLocaleString('ru-RU')} файлов` : undefined });
  });
  launcher.on('close', (code) => {
    if (childStarted) {
      launching = false;
      send('launcher:progress', { stage: 'closed', message: code === 0 ? 'Игра закрыта.' : `Игра завершилась (код ${code ?? '—'}).`, installed: getInstalledVersions() });
    }
  });
  launcher.on('data', (message) => {
    const text = String(message || '');
    if (/Minecraft|game|setting up|launch/i.test(text)) send('launcher:progress', { stage: 'starting', message: 'Запускаем Minecraft…', detail: text.slice(0, 180) });
  });
  try {
    const child = await launcher.launch({
      authorization: Authenticator.getAuth(nickname),
      root: GAME_ROOT,
      version: { number: version, type: versionType },
      memory: { max: String(settings?.memory || '4G'), min: '2G' }
    });
    if (!child) throw new Error(launchFailure || 'Minecraft не запустился. Проверь, что Java установлена и доступна в PATH.');
    childStarted = true;
    send('launcher:progress', { stage: 'running', message: 'Minecraft запущен!', percent: 100, installed: getInstalledVersions() });
    child.once('error', (error) => {
      launching = false;
      send('launcher:progress', { stage: 'error', message: error.message || 'Не удалось запустить игру.' });
    });
    return { ok: true };
  } catch (error) {
    launching = false;
    send('launcher:progress', { stage: 'error', message: error?.message || 'Не удалось установить или запустить Minecraft.' });
    throw new Error(error?.message || 'Не удалось установить или запустить Minecraft.');
  }
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
