const { app, BrowserWindow, ipcMain, shell, dialog, clipboard, safeStorage } = require('electron');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Client, Authenticator } = require('minecraft-launcher-core');
const { fetchJavaRuntimeManifest, installJavaRuntimeTask, JavaRuntimeTargetType } = require('@xmcl/installer');
const { searchContent, createLoader, resolveContentDownload, validCategories } = require('./profile-services');
const { registerProfileHandlers } = require('./profile-handlers');

const execFileAsync = promisify(execFile);
const GAME_ROOT = process.platform === 'win32'
  ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), '.zmcl')
  : path.join(os.homedir(), '.zmcl');
const LOG_ROOT = path.join(GAME_ROOT, 'logs');
const LAUNCHER_LOG = path.join(LOG_ROOT, 'launcher.log');
const SETTINGS_FILE = path.join(GAME_ROOT, 'settings.json');
const PROFILES_FILE = path.join(GAME_ROOT, 'profiles.json');
const PROFILES_ROOT = path.join(GAME_ROOT, 'instances');
const MODRINTH_API = 'https://api.modrinth.com/v2';
const CURSEFORGE_API = 'https://api.curseforge.com/v1';
const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const MAX_LOG_BYTES = 1024 * 1024;
let mainWindow;
let launching = false;
let recentLogLines = [];
let savedSettings = { javaPath: 'java', searchSource: 'both', curseForgeApiKey: '' };
let runDetails = { javaVersion: 'Не проверена', version: '—', memory: '—', lastExit: 'Пока нет запусков' };
let manifestCache;
let javaInfoCache;

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function ensurePaths() {
  fs.mkdirSync(LOG_ROOT, { recursive: true });
}

function readSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    if (typeof parsed.javaPath === 'string' && parsed.javaPath.trim()) savedSettings.javaPath = parsed.javaPath;
    if (['modrinth', 'curseforge', 'both'].includes(parsed.searchSource)) savedSettings.searchSource = parsed.searchSource;
    if (parsed.curseForgeApiKeyEncrypted && safeStorage.isEncryptionAvailable()) {
      savedSettings.curseForgeApiKey = safeStorage.decryptString(Buffer.from(parsed.curseForgeApiKeyEncrypted, 'base64'));
    }
  } catch {
    // A missing or malformed settings file is safely replaced with defaults.
  }
}

function writeSettings() {
  ensurePaths();
  const persisted = { javaPath: savedSettings.javaPath, searchSource: savedSettings.searchSource };
  if (savedSettings.curseForgeApiKey && safeStorage.isEncryptionAvailable()) {
    persisted.curseForgeApiKeyEncrypted = safeStorage.encryptString(savedSettings.curseForgeApiKey).toString('base64');
  }
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(persisted, null, 2));
}

function redact(text) {
  return String(text ?? '')
    .replace(/(--accessToken|--clientToken|--auth_access_token)\s+\S+/gi, '$1 [REDACTED]')
    .replace(/(access_token["'=:\s]+)[^\s,"'}]+/gi, '$1[REDACTED]');
}

function appendLog(source, content) {
  const text = redact(content).trimEnd();
  if (!text) return;
  ensurePaths();
  const stamp = new Date().toISOString();
  const lines = text.split(/\r?\n/).map((line) => `${stamp} [${source}] ${line}`);
  recentLogLines.push(...lines);
  if (recentLogLines.length > 5000) recentLogLines = recentLogLines.slice(-5000);
  try {
    if (fs.existsSync(LAUNCHER_LOG) && fs.statSync(LAUNCHER_LOG).size > MAX_LOG_BYTES) {
      const keep = fs.readFileSync(LAUNCHER_LOG).subarray(-Math.floor(MAX_LOG_BYTES * 0.7));
      fs.writeFileSync(LAUNCHER_LOG, keep);
    }
    fs.appendFileSync(LAUNCHER_LOG, `${lines.join('\n')}\n`);
  } catch (error) {
    console.error('Unable to write launcher log:', error);
  }
  for (const line of lines) send('launcher:log-line', line);
}

function readTail(filePath, maxBytes = 220_000) {
  try {
    if (!fs.existsSync(filePath)) return '';
    const file = fs.openSync(filePath, 'r');
    try {
      const size = fs.fstatSync(file).size;
      const length = Math.min(size, maxBytes);
      const buffer = Buffer.alloc(length);
      fs.readSync(file, buffer, 0, length, size - length);
      return buffer.toString('utf8').replace(/^.*?\n/, '');
    } finally {
      fs.closeSync(file);
    }
  } catch (error) {
    return `[Не удалось прочитать ${filePath}: ${error.message}]`;
  }
}

function newestCrashReport() {
  const candidates = [];
  try {
    const crashDir = path.join(GAME_ROOT, 'crash-reports');
    candidates.push(...fs.readdirSync(crashDir).map((name) => path.join(crashDir, name)));
  } catch {
    // Minecraft creates this folder only after writing its first crash report.
  }
  try {
    candidates.push(...fs.readdirSync(GAME_ROOT)
      .filter((name) => /^hs_err_pid.*\.log$/i.test(name))
      .map((name) => path.join(GAME_ROOT, name)));
  } catch {
    // Ignore a not-yet-created game directory.
  }
  return candidates
    .filter((file) => { try { return fs.statSync(file).isFile(); } catch { return false; } })
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || '';
}

function collectLogs() {
  const sections = [];
  const latestLog = path.join(LOG_ROOT, 'latest.log');
  const crashReport = newestCrashReport();
  const gameLogText = readTail(latestLog);
  const crashText = crashReport ? readTail(crashReport) : '';
  const launcherText = readTail(LAUNCHER_LOG, 160_000);
  if (launcherText) sections.push(`===== Zakam launcher.log (${LAUNCHER_LOG}) =====\n${redact(launcherText)}`);
  if (gameLogText) sections.push(`===== Minecraft latest.log (${latestLog}) =====\n${redact(gameLogText)}`);
  if (crashText) sections.push(`===== Последний crash-report (${crashReport}) =====\n${redact(crashText)}`);
  if (!sections.length && recentLogLines.length) sections.push(`===== Текущий сеанс =====\n${recentLogLines.join('\n')}`);
  return { text: sections.join('\n\n'), latestLogPath: latestLog, crashReportPath: crashReport, launcherLogPath: LAUNCHER_LOG };
}

function getInstalledVersions() {
  const versionsDir = path.join(GAME_ROOT, 'versions');
  if (!fs.existsSync(versionsDir)) return [];
  return fs.readdirSync(versionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(versionsDir, entry.name, `${entry.name}.json`)))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

function readProfiles() {
  try {
    const data = JSON.parse(fs.readFileSync(PROFILES_FILE, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function saveProfiles(profiles) {
  ensurePaths();
  fs.writeFileSync(PROFILES_FILE, JSON.stringify(profiles, null, 2));
}

function getProfile(profileId) {
  if (!/^[a-f0-9-]{16,40}$/i.test(String(profileId || ''))) throw new Error('Сборка не найдена.');
  const profile = readProfiles().find((item) => item.id === profileId);
  if (!profile) throw new Error('Сборка не найдена.');
  return profile;
}

function profileDirectory(profileId) {
  const target = path.resolve(PROFILES_ROOT, profileId);
  const relative = path.relative(PROFILES_ROOT, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Некорректный путь к сборке.');
  return target;
}

function ensureProfileDirectories(profileId) {
  const root = profileDirectory(profileId);
  for (const folder of ['mods', 'resourcepacks', 'shaderpacks', 'config', 'saves', 'screenshots', 'logs']) {
    fs.mkdirSync(path.join(root, folder), { recursive: true });
  }
  return root;
}

function parseJavaMajor(text) {
  const version = String(text).match(/version\s+"([^"]+)"/i)?.[1];
  if (!version) return null;
  const parts = version.split('.');
  return Number(parts[0] === '1' ? parts[1] : parts[0]) || null;
}

async function inspectJava(javaPath = savedSettings.javaPath) {
  try {
    const { stdout, stderr } = await execFileAsync(javaPath, ['-version'], { timeout: 10_000, windowsHide: true });
    const output = `${stderr || ''}\n${stdout || ''}`.trim();
    javaInfoCache = { ok: true, path: javaPath, version: output.split(/\r?\n/)[0] || 'Java найдена', major: parseJavaMajor(output), raw: output };
  } catch (error) {
    javaInfoCache = { ok: false, path: javaPath, version: 'Java не найдена', major: null, raw: error.message || String(error) };
  }
  return javaInfoCache;
}

function fallbackJavaMajor(version) {
  const match = String(version).match(/^1\.(\d+)(?:\.(\d+))?/);
  if (!match) return 21;
  const minor = Number(match[1]);
  const patch = Number(match[2] || 0);
  if (minor > 20 || (minor === 20 && patch >= 5)) return 21;
  if (minor >= 18) return 17;
  if (minor === 17) return 16;
  return 8;
}

async function requiredJavaMajor(version) {
  try {
    const manifest = manifestCache || await (await fetch(MANIFEST_URL, { signal: AbortSignal.timeout(15_000) })).json();
    manifestCache = manifest;
    const entry = manifest.versions.find((item) => item.id === version);
    if (!entry?.url) return fallbackJavaMajor(version);
    const response = await fetch(entry.url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return fallbackJavaMajor(version);
    const detail = await response.json();
    return Number(detail.javaVersion?.majorVersion) || fallbackJavaMajor(version);
  } catch {
    return fallbackJavaMajor(version);
  }
}

function runtimeTargetForMajor(major) {
  if (major <= 8) return JavaRuntimeTargetType.Legacy;
  if (major <= 16) return JavaRuntimeTargetType.Alpha;
  if (major <= 17) return JavaRuntimeTargetType.Beta;
  if (major <= 21) return JavaRuntimeTargetType.Gamma;
  return JavaRuntimeTargetType.Delta;
}

function findRuntimeExecutable(destination) {
  const names = process.platform === 'win32' ? ['bin/java.exe', 'bin/javaw.exe'] : ['bin/java', 'Contents/Home/bin/java'];
  return names.map((name) => path.join(destination, name)).find((candidate) => fs.existsSync(candidate));
}

async function installManagedJava(major) {
  const target = runtimeTargetForMajor(major);
  send('launcher:progress', { stage: 'java-install', message: `Скачиваем официальную Java ${major}…`, percent: 2, detail: 'Загружаем runtime с серверов Mojang' });
  appendLog('JAVA INSTALL', `Скачиваем официальный Mojang runtime: Java ${major} (${target})`);
  const manifest = await fetchJavaRuntimeManifest({ target });
  const safeVersion = String(manifest.version?.name || target).replace(/[^A-Za-z0-9._-]/g, '_');
  const destination = path.join(GAME_ROOT, 'runtime', target, safeVersion);
  const existing = findRuntimeExecutable(destination);
  if (existing) {
    const installed = await inspectJava(existing);
    if (installed.ok && installed.major === major) return existing;
  }
  const task = installJavaRuntimeTask({ manifest, destination, concurrency: 8 });
  await task.startAndWait({
    onStart: (current) => send('launcher:progress', { stage: 'java-install', message: `Устанавливаем Java ${major}…`, percent: 5, detail: current.path || 'Подготовка файлов runtime' }),
    onUpdate: (current) => {
      const percent = current.total > 0 ? Math.min(96, 5 + Math.round(current.progress / current.total * 90)) : undefined;
      send('launcher:progress', { stage: 'java-install', message: `Скачиваем Java ${major}…`, percent, detail: `${(current.progress / 1024 / 1024).toFixed(0)} / ${(current.total / 1024 / 1024).toFixed(0)} МБ` });
    },
    onFailed: (_current, error) => appendLog('JAVA INSTALL ERROR', error?.stack || error?.message || String(error))
  });
  const executable = findRuntimeExecutable(destination);
  if (!executable) throw new Error(`Java ${major} скачалась, но не найден исполняемый файл runtime в ${destination}.`);
  const installed = await inspectJava(executable);
  if (!installed.ok || installed.major !== major) {
    throw new Error(`Установленный runtime не прошёл проверку: ${installed.raw || installed.version}`);
  }
  appendLog('JAVA INSTALL', `Runtime установлен и проверен: ${installed.version}; ${executable}`);
  return executable;
}

async function ensureJavaForVersion(version) {
  const requiredMajor = await requiredJavaMajor(version);
  let java = await inspectJava(savedSettings.javaPath);
  appendLog('JAVA', java.ok ? `${java.version}; путь: ${java.path}; для Minecraft ${version} нужна Java ${requiredMajor}` : `Системная Java не найдена по пути ${java.path}: ${java.raw}`);
  if (!java.ok || java.major !== requiredMajor) {
    const reason = !java.ok ? 'Java не найдена' : `обнаружена Java ${java.major || 'неизвестной версии'}, нужна Java ${requiredMajor}`;
    appendLog('JAVA INSTALL', `${reason}. Автоматически устанавливаем официальный Mojang runtime.`);
    send('launcher:progress', { stage: 'java-install', message: `Нужна Java ${requiredMajor} — скачиваем…`, percent: 1, detail: `Текущая Java: ${java.version}` });
    const managedPath = await installManagedJava(requiredMajor);
    savedSettings.javaPath = managedPath;
    writeSettings();
    java = await inspectJava(managedPath);
    if (!java.ok || java.major !== requiredMajor) {
      throw new Error(`После установки не удалось проверить Java ${requiredMajor}: ${java.raw || java.version}`);
    }
    appendLog('JAVA INSTALL', `Установлена и выбрана ${java.version}: ${managedPath}`);
  }
  runDetails.javaVersion = java.version;
  return savedSettings.javaPath;
}

async function getDiagnostics() {
  const java = javaInfoCache?.path === savedSettings.javaPath ? javaInfoCache : await inspectJava(savedSettings.javaPath);
  runDetails.javaVersion = java.version;
  const logs = collectLogs();
  return {
    root: GAME_ROOT,
    javaPath: savedSettings.javaPath,
    javaVersion: java.version,
    javaInfo: java.raw,
    javaMajor: java.major,
    systemMemoryGB: Math.round(os.totalmem() / 1024 ** 3),
    version: runDetails.version,
    memory: runDetails.memory,
    lastExit: runDetails.lastExit,
    launcherLogPath: logs.launcherLogPath,
    latestLogPath: logs.latestLogPath,
    crashReportPath: logs.crashReportPath,
    logs: logs.text,
    installed: getInstalledVersions()
  };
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

ipcMain.handle('launcher:get-state', async () => ({
  root: GAME_ROOT,
  installed: getInstalledVersions(),
  javaPath: savedSettings.javaPath,
  systemMemoryGB: Math.round(os.totalmem() / 1024 ** 3)
}));
ipcMain.handle('launcher:get-diagnostics', getDiagnostics);
ipcMain.handle('launcher:get-versions', async () => {
  const response = await fetch(MANIFEST_URL, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Не удалось получить список версий (HTTP ${response.status}).`);
  manifestCache = await response.json();
  return { latest: manifestCache.latest?.release, versions: manifestCache.versions.map(({ id, type, releaseTime }) => ({ id, type, releaseTime })) };
});
ipcMain.handle('launcher:open-folder', async () => {
  fs.mkdirSync(GAME_ROOT, { recursive: true });
  await shell.openPath(GAME_ROOT);
  return true;
});
ipcMain.handle('launcher:open-logs', async () => {
  ensurePaths();
  await shell.openPath(LOG_ROOT);
  return true;
});
ipcMain.handle('launcher:copy-logs', async () => {
  const logs = collectLogs();
  clipboard.writeText(logs.text || 'Логи пока пусты.');
  return true;
});
ipcMain.handle('launcher:select-java', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Выбери исполняемый файл Java',
    properties: ['openFile'],
    filters: process.platform === 'win32' ? [{ name: 'Java executable', extensions: ['exe'] }] : [{ name: 'Java', extensions: ['*'] }]
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true, javaPath: savedSettings.javaPath };
  savedSettings.javaPath = result.filePaths[0];
  writeSettings();
  const java = await inspectJava(savedSettings.javaPath);
  appendLog('SYSTEM', `Выбран Java runtime: ${savedSettings.javaPath} (${java.version})`);
  return { canceled: false, javaPath: savedSettings.javaPath, javaVersion: java.version, valid: java.ok };
});
ipcMain.handle('launcher:reset-java', () => {
  savedSettings.javaPath = 'java';
  writeSettings();
  return { javaPath: 'java' };
});

registerProfileHandlers({
  ipcMain, dialog, shell, getMainWindow: () => mainWindow, GAME_ROOT, PROFILES_FILE, PROFILES_ROOT,
  readProfiles, saveProfiles, getProfile, ensureProfileDirectories, savedSettings,
  writeSettings, searchContent, createLoader, resolveContentDownload, validCategories,
  ensureJavaForVersion, appendLog, send, safeStorage
});

ipcMain.handle('launcher:launch', async (_event, settings) => {
  if (launching) throw new Error('Игра уже запускается. Подожди немного.');
  const nickname = String(settings?.nickname || '').trim();
  const profile = settings?.profileId ? getProfile(String(settings.profileId)) : null;
  const version = profile ? profile.minecraftVersion : String(settings?.version || '').trim();
  const versionType = profile ? 'release' : String(settings?.versionType || 'release');
  const memoryGB = Number(settings?.memory);
  const gameDirectory = profile ? ensureProfileDirectories(profile.id) : GAME_ROOT;
  if (!/^[A-Za-z0-9_]{3,16}$/.test(nickname)) throw new Error('Ник должен содержать от 3 до 16 латинских букв, цифр или символов _.');
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/.test(version)) throw new Error('Выбери корректную версию Minecraft.');
  if (!['release', 'snapshot', 'old_beta', 'old_alpha'].includes(versionType)) throw new Error('Этот тип версии не поддерживается.');
  if (!Number.isInteger(memoryGB) || memoryGB < 1 || memoryGB > 16) throw new Error('Выделяемая память должна быть от 1 до 16 ГБ.');

  launching = true;
  ensurePaths();
  recentLogLines = [];
  runDetails = { javaVersion: 'Проверяем…', version, memory: `${memoryGB} ГБ`, lastExit: 'Запускается' };
  appendLog('SESSION', `Запуск Minecraft ${version}; игрок ${nickname}; память ${memoryGB} ГБ`);
  send('launcher:progress', { stage: 'downloading', message: `Подготовка Minecraft ${version}…`, percent: 0 });

  let javaPath;
  try {
    javaPath = await ensureJavaForVersion(version);
    send('launcher:diagnostics', await getDiagnostics());
  } catch (error) {
    launching = false;
    runDetails.lastExit = `Ошибка установки Java: ${error?.message || 'неизвестная ошибка'}`;
    appendLog('JAVA INSTALL ERROR', error?.stack || error?.message || 'Не удалось установить Java runtime');
    const diagnostics = await getDiagnostics();
    const message = error?.message || 'Не удалось скачать и установить подходящую Java с серверов Mojang.';
    send('launcher:diagnostics', diagnostics);
    send('launcher:crash', { title: 'Не удалось установить Java', message, exitCode: '—', logs: diagnostics.logs });
    send('launcher:progress', { stage: 'error', message });
    throw new Error(message);
  }

  const launcher = new Client();
  let launchFailure = '';
  let childStarted = false;
  launcher.on('debug', (message) => {
    const text = redact(message);
    appendLog('MCLC', text);
    if (/couldn't start minecraft|failed to start/i.test(text)) launchFailure = text.replace(/^.*?:\s*/, '').slice(0, 300);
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
    if (!childStarted) appendLog('MCLC', `Ядро сообщило о завершении до создания процесса Java (код ${code ?? '—'}).`);
  });

  try {
    const child = await launcher.launch({
      authorization: Authenticator.getAuth(nickname),
      root: GAME_ROOT,
      javaPath,
      version: { number: version, type: versionType, ...(profile?.loaderProfileId ? { custom: profile.loaderProfileId } : {}) },
      memory: { max: `${memoryGB}G`, min: '1G' },
      overrides: profile ? { gameDirectory } : undefined
    });
    if (!child) throw new Error(launchFailure || 'Minecraft не запустился. Проверь технический журнал и выбранную Java.');
    childStarted = true;
    let processFinalized = false;
    send('launcher:progress', { stage: 'running', message: 'Minecraft запущен!', percent: 100, installed: getInstalledVersions() });

    const captureStream = (stream, label) => {
      if (!stream) return;
      stream.on('data', (chunk) => appendLog(label, chunk.toString('utf8')));
    };
    captureStream(child.stdout, 'JAVA stdout');
    captureStream(child.stderr, 'JAVA stderr');

    child.once('error', async (error) => {
      if (processFinalized) return;
      processFinalized = true;
      launching = false;
      runDetails.lastExit = `Ошибка запуска: ${error.message}`;
      appendLog('ERROR', error.stack || error.message);
      const diagnostics = await getDiagnostics();
      send('launcher:diagnostics', diagnostics);
      send('launcher:crash', { title: 'Не удалось запустить Minecraft', message: error.message || 'Ошибка процесса Java', exitCode: '—', logs: diagnostics.logs });
      send('launcher:progress', { stage: 'error', message: error.message || 'Не удалось запустить игру.' });
    });

    child.once('close', async (code, signal) => {
      if (processFinalized) return;
      processFinalized = true;
      launching = false;
      const abnormal = code !== 0 || Boolean(signal);
      const report = newestCrashReport();
      if (abnormal) {
        runDetails.lastExit = `Вылет: код ${code ?? '—'}${signal ? `, сигнал ${signal}` : ''}`;
        appendLog('EXIT', `Minecraft завершился с кодом ${code ?? '—'}${signal ? ` и сигналом ${signal}` : ''}.`);
      } else {
        runDetails.lastExit = 'Игра закрыта штатно (код 0)';
        appendLog('EXIT', 'Minecraft закрыт штатно (код 0).');
      }
      const diagnostics = await getDiagnostics();
      send('launcher:diagnostics', diagnostics);
      if (abnormal) {
        const message = report
          ? `Процесс Minecraft завершился с ошибкой (код ${code ?? '—'}). Найден crash-report: ${path.basename(report)}.`
          : `Процесс Minecraft завершился с ошибкой (код ${code ?? '—'}${signal ? `, сигнал ${signal}` : ''}). Последние строки и лог игры доступны в разделе «Тех. журнал».`;
        send('launcher:crash', { title: 'Minecraft вылетел', message, exitCode: code ?? '—', signal: signal || '', logs: diagnostics.logs });
        send('launcher:progress', { stage: 'crash', message, installed: getInstalledVersions() });
      } else {
        send('launcher:progress', { stage: 'closed', message: 'Игра закрыта.', installed: getInstalledVersions() });
      }
    });
    return { ok: true };
  } catch (error) {
    launching = false;
    runDetails.lastExit = `Ошибка: ${error?.message || 'неизвестная ошибка'}`;
    appendLog('ERROR', error?.stack || error?.message || 'Неизвестная ошибка запуска');
    const diagnostics = await getDiagnostics();
    send('launcher:diagnostics', diagnostics);
    send('launcher:crash', { title: 'Не удалось запустить Minecraft', message: error?.message || 'Проверь Java, версию игры и технический журнал.', exitCode: '—', logs: diagnostics.logs });
    send('launcher:progress', { stage: 'error', message: error?.message || 'Не удалось установить или запустить Minecraft.' });
    throw new Error(error?.message || 'Не удалось установить или запустить Minecraft.');
  }
});

app.whenReady().then(() => {
  readSettings();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
