// Profile and content-store helpers are loaded by the Electron main process.
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { MinecraftFolder } = require('@xmcl/core');
const {
  getLoaderArtifactListFor, installFabricByLoaderArtifact,
  getQuiltLoaderVersionsByMinecraft, installQuiltVersion,
  getForgeVersionList, installForge, installNeoForged, installOptifine
} = require('@xmcl/installer');

const PROFILE_FILE = 'profile.json';
const validCategories = new Set(['mods', 'resourcepacks', 'shaderpacks']);

function safePackId(name) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'pack';
  return `${slug}-${randomUUID().slice(0, 8)}`;
}

function safeFileName(value) {
  const name = path.basename(String(value || 'download'))
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 140);
  return name || 'download';
}

function contentKey(content) {
  return String(content.slug || content.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(25_000), ...options });
  if (!response.ok) throw new Error(`Источник вернул HTTP ${response.status}.`);
  return response.json();
}

async function searchContent({ query, category, minecraftVersion, loader, sourceMode, curseForgeApiKey }) {
  const projectType = category === 'mods' ? 'mod' : category === 'resourcepacks' ? 'resourcepack' : 'shader';
  const results = [];
  const notices = [];
  const doModrinth = sourceMode === 'both' || sourceMode === 'modrinth';
  const doCurseForge = sourceMode === 'both' || sourceMode === 'curseforge';

  if (doModrinth) {
    const facets = [[`project_type:${projectType}`]];
    if (minecraftVersion) facets.push([`versions:${minecraftVersion}`]);
    if (category === 'mods' && ['fabric', 'quilt', 'forge', 'neoforge'].includes(loader)) facets.push([`categories:${loader}`]);
    const params = new URLSearchParams({ query: String(query || ''), limit: '20', facets: JSON.stringify(facets), index: 'relevance' });
    try {
      const data = await fetchJson(`https://api.modrinth.com/v2/search?${params}`, { headers: { 'User-Agent': 'ZakamMinecraftLauncher/1.0 (https://github.com/LLIaPcTEPx/zmcl)' } });
      for (const project of data.hits || []) {
        results.push({
          source: 'modrinth', id: project.project_id, slug: project.slug, title: project.title,
          description: project.description, icon: project.icon_url || '', downloads: project.downloads || 0,
          categories: project.categories || [], projectType
        });
      }
    } catch (error) { notices.push(`Modrinth: ${error.message}`); }
  }

  if (doCurseForge) {
    if (!curseForgeApiKey) {
      notices.push('CurseForge требует личный API-ключ. Добавь его в Настройках; поиск Modrinth доступен без ключа.');
    } else {
      const classId = category === 'mods' ? 6 : category === 'resourcepacks' ? 12 : 6552;
      const params = new URLSearchParams({ gameId: '432', classId: String(classId), pageSize: '20', sortField: '2', sortOrder: 'desc' });
      if (query) params.set('searchFilter', String(query));
      if (minecraftVersion) params.set('gameVersion', minecraftVersion);
      const loaderId = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 }[loader];
      if (category === 'mods' && loaderId) params.set('modLoaderType', String(loaderId));
      try {
        const data = await fetchJson(`${'https://api.curseforge.com/v1'}/mods/search?${params}`, {
          headers: { 'x-api-key': curseForgeApiKey, 'Accept': 'application/json' }
        });
        for (const project of data.data || []) {
          results.push({
            source: 'curseforge', id: String(project.id), slug: project.slug || String(project.id), title: project.name,
            description: project.summary || '', icon: project.logo?.url || '', downloads: project.downloadCount || 0,
            projectType, website: project.links?.websiteUrl || ''
          });
        }
      } catch (error) { notices.push(`CurseForge: ${error.message}`); }
    }
  }
  return { results: results.slice(0, 40), notices };
}

async function createLoader({ loader, minecraftVersion, profileId, minecraftRoot, javaPath, chooseOptifineInstaller, onProgress }) {
  if (loader === 'vanilla') return { loaderVersion: 'Vanilla', loaderProfileId: '' };
  const minecraft = MinecraftFolder.from(minecraftRoot);
  const versionId = `zakam-${profileId}`;
  if (loader === 'fabric') {
    onProgress('Ищем подходящую версию Fabric…');
    const versions = await getLoaderArtifactListFor(minecraftVersion);
    const artifact = versions.find((entry) => entry.loader?.stable) || versions[0];
    if (!artifact) throw new Error(`Для Minecraft ${minecraftVersion} пока нет Fabric Loader.`);
    onProgress(`Устанавливаем Fabric ${artifact.loader.version}…`);
    const installedId = await installFabricByLoaderArtifact(artifact, minecraft, { versionId });
    return { loaderVersion: artifact.loader.version, loaderProfileId: installedId };
  }
  if (loader === 'quilt') {
    onProgress('Ищем подходящую версию Quilt…');
    const versions = await getQuiltLoaderVersionsByMinecraft({ minecraftVersion });
    const artifact = versions[0];
    if (!artifact) throw new Error(`Для Minecraft ${minecraftVersion} пока нет Quilt Loader.`);
    onProgress(`Устанавливаем Quilt ${artifact.loader.version}…`);
    const installedId = await installQuiltVersion({ minecraftVersion, version: artifact.loader.version, minecraft });
    return { loaderVersion: artifact.loader.version, loaderProfileId: installedId };
  }
  if (loader === 'forge') {
    onProgress('Ищем Forge для выбранной версии…');
    const data = await getForgeVersionList({ minecraft: minecraftVersion });
    const version = data.versions?.[0];
    if (!version) throw new Error(`Для Minecraft ${minecraftVersion} пока нет Forge.`);
    onProgress(`Устанавливаем Forge ${version.version}…`);
    const installedId = await installForge(version, minecraft, { java: javaPath, versionId });
    return { loaderVersion: version.version, loaderProfileId: installedId };
  }
  if (loader === 'neoforge') {
    onProgress('Ищем NeoForge для выбранной версии…');
    const match = minecraftVersion.match(/^1\.(\d+)(?:\.(\d+))?/);
    if (!match) throw new Error('Для этой версии не удалось подобрать NeoForge автоматически.');
    const prefix = `${match[1]}.${match[2] || '0'}.`;
    const xml = await (await fetch('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml', { signal: AbortSignal.timeout(25_000) })).text();
    const versions = [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((item) => item[1]).filter((item) => item.startsWith(prefix));
    const selected = versions.at(-1);
    if (!selected) throw new Error(`Для Minecraft ${minecraftVersion} не нашлась версия NeoForge.`);
    onProgress(`Устанавливаем NeoForge ${selected}…`);
    const installedId = await installNeoForged('neoforge', selected, minecraft, { java: javaPath, versionId });
    return { loaderVersion: selected, loaderProfileId: installedId };
  }
  if (loader === 'optifine') {
    const installer = await chooseOptifineInstaller();
    if (!installer) throw new Error('Создание сборки отменено: выбери официальный OptiFine installer .jar.');
    onProgress('Устанавливаем OptiFine из выбранного installer…');
    const installedId = await installOptifine(installer, minecraft, { java: javaPath, versionId });
    return { loaderVersion: path.basename(installer), loaderProfileId: installedId };
  }
  throw new Error('Неизвестный загрузчик сборки.');
}

async function resolveContentDownload({ source, projectId, category, minecraftVersion, loader, curseForgeApiKey }) {
  let url;
  let filename;
  let versionLabel = '';
  if (source === 'modrinth') {
    const loaders = category === 'mods' && ['fabric', 'quilt', 'forge', 'neoforge'].includes(loader) ? [loader] : [];
    const params = new URLSearchParams({ game_versions: JSON.stringify([minecraftVersion]) });
    if (loaders.length) params.set('loaders', JSON.stringify(loaders));
    const versions = await fetchJson(`https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}/version?${params}`, {
      headers: { 'User-Agent': 'ZakamMinecraftLauncher/1.0 (https://github.com/LLIaPcTEPx/zmcl)' }
    });
    const version = versions.find((entry) => (entry.game_versions || []).includes(minecraftVersion));
    const file = version?.files?.find((entry) => entry.primary) || version?.files?.[0];
    if (!version || !file) throw new Error(`У этого проекта нет файла, совместимого с Minecraft ${minecraftVersion}.`);
    url = file.url;
    filename = file.filename;
    versionLabel = version.version_number;
  } else if (source === 'curseforge') {
    if (!curseForgeApiKey) throw new Error('Для скачивания с CurseForge укажи API-ключ в Настройках.');
    const params = new URLSearchParams({ gameVersion: minecraftVersion, pageSize: '20', sortField: '4', sortOrder: 'desc' });
    const loaderId = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 }[loader];
    if (category === 'mods' && loaderId) params.set('modLoaderType', String(loaderId));
    const data = await fetchJson(`${'https://api.curseforge.com/v1'}/mods/${encodeURIComponent(projectId)}/files?${params}`, {
      headers: { 'x-api-key': curseForgeApiKey, 'Accept': 'application/json' }
    });
    const file = (data.data || []).find((entry) => entry.downloadUrl && (entry.gameVersions || []).includes(minecraftVersion));
    if (!file) throw new Error(`CurseForge не отдал совместимый файл для Minecraft ${minecraftVersion}.`);
    url = file.downloadUrl;
    filename = file.fileName;
    versionLabel = file.displayName || file.fileName;
  } else {
    throw new Error('Неизвестный источник проекта.');
  }
  if (!/^https:\/\//i.test(url || '')) throw new Error('Источник вернул некорректную ссылку на файл.');
  return { url, filename: safeFileName(filename), versionLabel };
}

module.exports = { safePackId, safeFileName, contentKey, searchContent, createLoader, resolveContentDownload, validCategories };
