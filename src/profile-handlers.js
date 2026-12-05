// IPC handlers for user-created instances and community content.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function registerProfileHandlers({
  ipcMain, dialog, shell, getMainWindow, GAME_ROOT, PROFILES_FILE, PROFILES_ROOT,
  readProfiles, saveProfiles, getProfile, ensureProfileDirectories, savedSettings,
  writeSettings, searchContent, createLoader, resolveContentDownload, validCategories,
  ensureJavaForVersion, appendLog, send, safeStorage
}) {
  function ensureProfile(profileId) {
    const profile = getProfile(profileId);
    if (!Array.isArray(profile.contents)) profile.contents = [];
    const root = ensureProfileDirectories(profileId);
    const known = new Set(profile.contents.map((item) => `${item.category}/${item.filename}`));
    for (const category of validCategories) {
      const directory = path.join(root, category);
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        if (!known.has(`${category}/${entry.name}`)) {
          profile.contents.push({ id: randomUUID(), category, source: 'local', projectId: '', slug: entry.name, title: entry.name, filename: entry.name, version: 'Добавлено вручную', installedAt: new Date().toISOString(), size: fs.statSync(path.join(directory, entry.name)).size });
        }
      }
    }
    profile.contents = profile.contents.filter((item) => {
      if (!validCategories.has(item.category) || typeof item.filename !== 'string') return false;
      const directory = path.resolve(root, item.category);
      const file = path.resolve(directory, item.filename);
      return file.startsWith(`${directory}${path.sep}`) && fs.existsSync(file);
    });
    saveProfiles(readProfiles().map((item) => item.id === profile.id ? profile : item));
    return { profile, root };
  }

  ipcMain.handle('profiles:list', () => readProfiles());
  ipcMain.handle('profiles:source-settings', () => ({
    searchSource: savedSettings.searchSource || 'both',
    hasCurseForgeKey: Boolean(savedSettings.curseForgeApiKey),
    canEncryptKey: safeStorage.isEncryptionAvailable()
  }));
  ipcMain.handle('profiles:save-source-settings', (_event, input) => {
    const mode = ['modrinth', 'curseforge', 'both'].includes(input?.searchSource) ? input.searchSource : 'both';
    savedSettings.searchSource = mode;
    if (input?.clearCurseForgeKey) savedSettings.curseForgeApiKey = '';
    else if (typeof input?.curseForgeApiKey === 'string' && input.curseForgeApiKey.trim()) {
      savedSettings.curseForgeApiKey = input.curseForgeApiKey.trim();
    }
    writeSettings();
    return { searchSource: mode, hasCurseForgeKey: Boolean(savedSettings.curseForgeApiKey), canEncryptKey: safeStorage.isEncryptionAvailable() };
  });
  ipcMain.handle('profiles:create', async (_event, input) => {
    const name = String(input?.name || '').trim();
    const minecraftVersion = String(input?.minecraftVersion || '').trim();
    const loader = String(input?.loader || 'vanilla');
    if (name.length < 2 || name.length > 32) throw new Error('Название сборки должно быть от 2 до 32 символов.');
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,31}$/.test(minecraftVersion)) throw new Error('Выбери корректную версию Minecraft.');
    if (!['vanilla', 'fabric', 'quilt', 'forge', 'neoforge', 'optifine'].includes(loader)) throw new Error('Неизвестный модлоадер.');
    const manifest = await fetch('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', { signal: AbortSignal.timeout(20_000) }).then(async (response) => {
      if (!response.ok) throw new Error(`Манифест Mojang недоступен (HTTP ${response.status}).`);
      return response.json();
    });
    if (!manifest.versions.some((entry) => entry.id === minecraftVersion)) throw new Error('Этой версии нет в официальном манифесте Minecraft.');
    const id = randomUUID();
    const root = ensureProfileDirectories(id);
    const profile = { id, name, minecraftVersion, loader, loaderVersion: loader === 'vanilla' ? 'Vanilla' : 'Подготовка…', loaderProfileId: '', contents: [], createdAt: new Date().toISOString() };
    send('launcher:progress', { stage: 'profile-install', message: `Создаём сборку «${name}»…`, percent: 3 });
    try {
      let javaPath = savedSettings.javaPath;
      if (['forge', 'neoforge', 'optifine'].includes(loader)) javaPath = await ensureJavaForVersion(minecraftVersion);
      const loaderResult = await createLoader({
        loader, minecraftVersion, profileId: id, minecraftRoot: GAME_ROOT, javaPath,
        chooseOptifineInstaller: async () => {
          const result = await dialog.showOpenDialog(getMainWindow(), {
            title: 'Выбери официальный OptiFine installer (.jar)', properties: ['openFile'],
            filters: [{ name: 'Java archive', extensions: ['jar'] }]
          });
          return result.canceled ? '' : result.filePaths[0];
        },
        onProgress: (message) => send('launcher:progress', { stage: 'profile-install', message, percent: 15 })
      });
      profile.loaderVersion = loaderResult.loaderVersion;
      profile.loaderProfileId = loaderResult.loaderProfileId;
      profile.contents = [];
      fs.writeFileSync(path.join(root, 'profile.json'), JSON.stringify(profile, null, 2));
      const profiles = readProfiles();
      profiles.unshift(profile);
      saveProfiles(profiles);
      appendLog('PROFILE', `Создана сборка «${name}» (${minecraftVersion}, ${loader} ${profile.loaderVersion}).`);
      send('launcher:progress', { stage: 'profile-created', message: `Сборка «${name}» готова.` });
      return profile;
    } catch (error) {
      fs.rmSync(root, { recursive: true, force: true });
      appendLog('PROFILE ERROR', error?.stack || error?.message || String(error));
      send('launcher:progress', { stage: 'profile-error', message: error.message || 'Не удалось создать сборку.' });
      throw error;
    }
  });
  ipcMain.handle('profiles:search-content', async (_event, input) => {
    const { profile } = ensureProfile(input?.profileId);
    const category = String(input?.category || 'mods');
    if (!validCategories.has(category)) throw new Error('Неизвестный тип контента.');
    return searchContent({
      query: String(input?.query || '').slice(0, 120), category,
      minecraftVersion: profile.minecraftVersion, loader: profile.loader,
      sourceMode: savedSettings.searchSource || 'both', curseForgeApiKey: savedSettings.curseForgeApiKey
    });
  });
  ipcMain.handle('profiles:content', (_event, profileId) => {
    const { profile } = ensureProfile(profileId);
    return profile.contents;
  });
  ipcMain.handle('profiles:add-content', async (_event, input) => {
    const { profile, root } = ensureProfile(input?.profileId);
    const category = String(input?.category || 'mods');
    if (!validCategories.has(category)) throw new Error('Неизвестный тип контента.');
    const source = String(input?.project?.source || '');
    const projectId = String(input?.project?.id || '');
    if (!['modrinth', 'curseforge'].includes(source) || !/^[A-Za-z0-9_-]{1,80}$/.test(projectId)) throw new Error('Некорректный проект.');
    const newKeys = [input.project.slug, input.project.title].map((value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean);
    const existing = profile.contents.find((item) => {
      if (item.category !== category) return false;
      if (item.source === source && item.projectId === projectId) return true;
      const installedKeys = [item.slug, item.title].map((value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean);
      return newKeys.some((key) => installedKeys.includes(key));
    });
    if (existing && !input.replaceExisting) return { duplicate: existing };

    const file = await resolveContentDownload({
      source, projectId, category, minecraftVersion: profile.minecraftVersion,
      loader: profile.loader, curseForgeApiKey: savedSettings.curseForgeApiKey
    });
    const response = await fetch(file.url, { signal: AbortSignal.timeout(10 * 60_000), redirect: 'follow' });
    if (!response.ok) throw new Error(`Не удалось скачать файл (HTTP ${response.status}).`);
    const contentLength = Number(response.headers.get('content-length') || 0);
    if (contentLength > 512 * 1024 * 1024) throw new Error('Файл больше 512 МБ — скачивание остановлено.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 512 * 1024 * 1024) throw new Error('Файл больше 512 МБ — скачивание остановлено.');
    let filename = file.filename;
    if (category === 'mods' && !filename.toLowerCase().endsWith('.jar')) throw new Error('Файл мода должен быть JAR-архивом.');
    if (category !== 'mods' && !/\.(zip|jar)$/i.test(filename)) filename += '.zip';
    const prefix = String(input.project.slug || input.project.title || projectId).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40) || projectId;
    filename = `${prefix}-${filename}`.slice(0, 180);
    const folder = path.join(root, category);
    fs.mkdirSync(folder, { recursive: true });
    const filePath = path.resolve(folder, filename);
    if (!filePath.startsWith(`${path.resolve(folder)}${path.sep}`)) throw new Error('Некорректное имя файла.');
    if (existing?.filename && existing.filename !== filename) {
      const oldPath = path.resolve(folder, existing.filename);
      if (oldPath.startsWith(`${path.resolve(folder)}${path.sep}`)) fs.rmSync(oldPath, { force: true });
      profile.contents = profile.contents.filter((item) => item.id !== existing.id);
    }
    fs.writeFileSync(filePath, bytes);
    const item = {
      id: randomUUID(), category, source, projectId, slug: String(input.project.slug || ''),
      title: String(input.project.title || file.filename).slice(0, 140), filename,
      version: file.versionLabel, installedAt: new Date().toISOString(), size: bytes.length
    };
    profile.contents.push(item);
    saveProfiles(readProfiles().map((current) => current.id === profile.id ? profile : current));
    appendLog('CONTENT', `Установлено: ${item.title} (${source}) в ${profile.name}/${category}/${filename}`);
    return { item, contents: profile.contents };
  });
  ipcMain.handle('profiles:remove-content', (_event, input) => {
    const { profile, root } = ensureProfile(input?.profileId);
    const item = profile.contents.find((entry) => entry.id === input?.contentId);
    if (!item || !validCategories.has(item.category)) throw new Error('Файл не найден в этой сборке.');
    const folder = path.resolve(root, item.category);
    const target = path.resolve(folder, item.filename);
    if (!target.startsWith(`${folder}${path.sep}`)) throw new Error('Некорректный путь к файлу.');
    fs.rmSync(target, { force: true });
    profile.contents = profile.contents.filter((entry) => entry.id !== item.id);
    saveProfiles(readProfiles().map((current) => current.id === profile.id ? profile : current));
    appendLog('CONTENT', `Удалено: ${item.title} из ${profile.name}`);
    return profile.contents;
  });
  ipcMain.handle('profiles:open-folder', async (_event, profileId) => {
    const { root } = ensureProfile(profileId);
    await shell.openPath(root);
    return true;
  });
}

module.exports = { registerProfileHandlers };
