const desktop = Boolean(window.zakam?.isDesktop);
const $ = (selector) => document.querySelector(selector);
const nicknameInput = $('#nickname');
const versionSelect = $('#version-select');
const launchButton = $('#launch-button');
const memoryRange = $('#memory-range');
const toast = $('#toast');
let manifestVersions = [];
let showAllVersions = false;
let installedVersions = [];
let toastTimer;
let logLines = [];
let systemMemoryGB = 8;
let profiles = [];
let activeLaunchProfile = null;
let managingProfile = null;
let manageCategory = 'mods';
let pendingDuplicate = null;

function notify(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3600);
}
function prettyPath(root) {
  return root || '%APPDATA%\\.zmcl';
}
function updateNickname() {
  const name = nicknameInput.value.trim();
  $('#char-count').textContent = `${nicknameInput.value.length} / 16`;
  $('#top-avatar').textContent = name ? name.slice(0, 1).toUpperCase() : '?';
  $('#greeting').innerHTML = name ? `С возвращением, ${escapeHtml(name)}<span>.</span>` : 'Добро пожаловать<span>.</span>';
  const memory = memoryRange?.value || '4';
  const selectedEdition = activeLaunchProfile
    ? `${activeLaunchProfile.name} · ${activeLaunchProfile.minecraftVersion} · ${activeLaunchProfile.loader}`
    : versionSelect.value ? `Minecraft ${versionSelect.value}` : '';
  $('#launch-subtitle').textContent = name && selectedEdition
    ? `${name} · ${selectedEdition} · RAM ${memory} ГБ`
    : 'Выбери ник и версию Minecraft';
  localStorage.setItem('zmcl.nickname', nicknameInput.value);
}
function escapeHtml(text) {
  const node = document.createElement('span');
  node.textContent = text;
  return node.innerHTML;
}
function configureMemory(totalGB) {
  systemMemoryGB = Math.max(1, Number(totalGB) || 8);
  const max = Math.max(1, Math.min(16, Math.floor(systemMemoryGB) - 1));
  memoryRange.max = String(max);
  $('#memory-max-label').textContent = `${max} ГБ`;
  const saved = Number(localStorage.getItem('zmcl.memory')) || Math.min(4, max);
  memoryRange.value = String(Math.min(max, Math.max(1, saved)));
  updateMemoryLabel();
  $('#memory-system-hint').textContent = `ОЗУ компьютера: около ${systemMemoryGB} ГБ. Максимум оставляет не менее 1 ГБ системе.`;
}
function updateMemoryLabel() {
  const value = Number(memoryRange.value) || 1;
  $('#memory-value').textContent = `${value} ГБ`;
  memoryRange.style.setProperty('--range-progress', `${((value - 1) / Math.max(1, Number(memoryRange.max) - 1)) * 100}%`);
  localStorage.setItem('zmcl.memory', String(value));
  updateNickname();
}
function renderBuildVersions(preferred) {
  const select = $('#build-version');
  const items = showAllVersions ? manifestVersions : manifestVersions.filter((item) => item.type === 'release').slice(0, 60);
  select.replaceChildren();
  if (!items.length) {
    select.add(new Option('Версии пока недоступны', ''));
    return;
  }
  for (const item of items) select.add(new Option(item.id, item.id));
  select.value = items.find((item) => item.id === preferred)?.id || items[0].id;
}
function isRecentVersion(item) {
  if (item.type !== 'release') return false;
  const releaseVersions = manifestVersions.filter((version) => version.type === 'release');
  return releaseVersions.slice(0, 30).some((version) => version.id === item.id);
}
function renderVersions(preferred) {
  const lastValue = preferred || versionSelect.value || localStorage.getItem('zmcl.version');
  const list = showAllVersions ? manifestVersions : manifestVersions.filter(isRecentVersion);
  versionSelect.replaceChildren();
  if (!list.length) {
    versionSelect.add(new Option('Версии пока недоступны', ''));
    return;
  }
  for (const item of list) {
    const suffix = item.type === 'release' ? '' : ` · ${item.type === 'snapshot' ? 'снапшот' : item.type === 'old_beta' ? 'бета' : item.type === 'old_alpha' ? 'альфа' : item.type}`;
    versionSelect.add(new Option(`${item.id}${suffix}`, item.id));
  }
  const selected = list.find((item) => item.id === lastValue) || list[0];
  versionSelect.value = selected.id;
  updateVersionHint(selected);
}
function updateVersionHint(selected) {
  const version = selected || manifestVersions.find((entry) => entry.id === versionSelect.value);
  if (!version) return;
  const type = version.type === 'release' ? 'Релизная версия — стабильная игра без сюрпризов.' : version.type === 'snapshot' ? 'Снапшот — тестовая версия, возможны ошибки.' : 'Архивная версия Minecraft.';
  $('#version-description').textContent = type;
  localStorage.setItem('zmcl.version', version.id);
  updateNickname();
}
async function loadVersions() {
  try {
    let result;
    if (desktop) result = await window.zakam.getVersions();
    else {
      const response = await fetch('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
      if (!response.ok) throw new Error('Сервер версий временно недоступен.');
      const data = await response.json();
      result = { latest: data.latest?.release, versions: data.versions.map(({ id, type, releaseTime }) => ({ id, type, releaseTime })) };
    }
    manifestVersions = result.versions || [];
    renderVersions(result.latest);
    renderBuildVersions(result.latest);
  } catch (error) {
    if (!desktop) {
      manifestVersions = ['1.21.4', '1.20.6', '1.20.4', '1.19.4', '1.18.2', '1.16.5', '1.12.2'].map((id) => ({ id, type: 'release' }));
      renderVersions('1.21.4');
      renderBuildVersions('1.21.4');
      $('#version-description').textContent = 'Демо-список. Настольный лаунчер загружает актуальный манифест Mojang.';
      return;
    }
    versionSelect.innerHTML = '<option value="">Не удалось загрузить версии</option>';
    $('#version-description').textContent = error.message || 'Проверь подключение к интернету.';
    notify('Не получилось загрузить список версий Mojang. Проверь интернет.');
  }
}
function updateInstalled(list = []) {
  installedVersions = list;
  $('#library-count').textContent = String(list.length);
  const container = $('#library-list');
  if (!list.length) {
    container.className = 'library-empty';
    container.innerHTML = '<div class="empty-cube">▦</div><h2>Здесь пока пусто</h2><p>Установи свою первую версию Minecraft — она появится здесь.</p><button class="outline-button" data-go="play">Выбрать версию <span>→</span></button>';
    return;
  }
  container.className = 'library-grid';
  container.innerHTML = list.map((version) => `<article class="library-card"><div class="library-card-icon">▦</div><div><b>Minecraft ${escapeHtml(version)}</b><small>Java Edition · Установлена</small></div><span class="installed-tag"><i></i> ГОТОВА</span></article>`).join('');
  container.querySelectorAll('.library-card').forEach((card, index) => card.addEventListener('click', () => {
    navigate('play');
    activeLaunchProfile = null;
    versionSelect.value = list[index];
    updateVersionHint();
  }));
}
function loaderLabel(loader) {
  return ({ vanilla: 'Vanilla', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt', optifine: 'OptiFine' })[loader] || loader;
}
function renderProfiles() {
  const container = $('#packs-list');
  if (!profiles.length) {
    container.innerHTML = '<div class="packs-empty">Сборок ещё нет — создай первую.</div>';
    return;
  }
  container.replaceChildren();
  for (const profile of profiles) {
    const card = document.createElement('article');
    card.className = 'pack-card';
    const top = document.createElement('div');
    top.className = 'pack-card-top';
    const icon = document.createElement('div');
    icon.className = 'pack-card-icon';
    icon.textContent = '▦';
    const heading = document.createElement('div');
    heading.className = 'pack-card-heading';
    const title = document.createElement('b');
    title.textContent = profile.name;
    const description = document.createElement('small');
    const contentCount = Array.isArray(profile.contents) ? profile.contents.length : 0;
    description.textContent = `Minecraft ${profile.minecraftVersion} · ${loaderLabel(profile.loader)} ${profile.loaderVersion || ''} · ${contentCount} файлов`;
    heading.append(title, description);
    top.append(icon, heading);
    const actions = document.createElement('div');
    actions.className = 'pack-card-actions';
    const edit = document.createElement('button');
    edit.className = 'outline-button small';
    edit.textContent = 'Изменить';
    edit.addEventListener('click', () => openPackManager(profile));
    const play = document.createElement('button');
    play.className = 'launch-button compact-button';
    play.textContent = 'ИГРАТЬ ↗';
    play.addEventListener('click', () => {
      activeLaunchProfile = profile;
      updateNickname();
      navigate('play');
      notify(`Выбрана сборка «${profile.name}». Нажми «Запустить игру».`);
    });
    actions.append(edit, play);
    card.append(top, actions);
    container.append(card);
  }
}
async function loadProfiles() {
  if (!desktop) return renderProfiles();
  try {
    profiles = await window.zakam.listProfiles();
    renderProfiles();
  } catch (error) { notify(`Не удалось загрузить сборки: ${error.message}`); }
}
function openBuilder() {
  $('#build-overlay').classList.remove('hidden');
  renderBuildVersions(versionSelect.value || localStorage.getItem('zmcl.version'));
  $('#build-name').focus();
}
function showLoaderDescription() {
  const descriptions = {
    vanilla: 'Чистая игра. Моды, шейдеры и текстурпаки можно добавить позже.',
    fabric: 'Лёгкий модлоадер Fabric — оптимален для большинства современных модов.',
    forge: 'Лаунчер автоматически выберет доступную версию Forge для выбранного Minecraft.',
    neoforge: 'NeoForge — современная ветка Forge. Подходящая сборка выберется автоматически.',
    quilt: 'Quilt Loader — совместимый с экосистемой Fabric загрузчик.',
    optifine: 'Выбери скачанный официальный OptiFine installer (.jar), чтобы встроить его в профиль.'
  };
  $('#loader-help').textContent = descriptions[$('#build-loader').value] || '';
}
function categoryLabel(category) {
  return ({ mods: 'МОДЫ', shaderpacks: 'ШЕЙДЕРЫ', resourcepacks: 'ТЕКСТУРПАКИ' })[category] || category.toUpperCase();
}
function openPackManager(profile) {
  managingProfile = profile;
  $('#manage-title').textContent = profile.name;
  $('#manage-pack-version').textContent = `· ${profile.minecraftVersion} · ${loaderLabel(profile.loader)}`;
  $('#content-search').value = '';
  $('#search-results').innerHTML = '<div class="manage-empty">Введи запрос и нажми «Найти».</div>';
  $('#source-hint').textContent = 'Ищи проект — выбери совместимую версию, чтобы добавить в сборку.';
  $('#manage-overlay').classList.remove('hidden');
  switchManageCategory('mods');
  refreshPackContent();
}
function switchManageCategory(category) {
  manageCategory = category;
  document.querySelectorAll('.manage-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.category === category));
  $('#search-results-title').textContent = `РЕЗУЛЬТАТЫ · ${categoryLabel(category)}`;
  $('#installed-content-title').textContent = `УСТАНОВЛЕНО · ${categoryLabel(category)}`;
  if (managingProfile) $('#installed-content-title').textContent += ` · ${managingProfile.name}`;
  $('#search-count').textContent = '';
  renderPackContent();
}
function renderPackContent(contents) {
  const list = contents || managingProfile?.contents || [];
  const items = list.filter((item) => item.category === manageCategory);
  const container = $('#installed-content');
  $('#installed-count').textContent = String(items.length);
  container.replaceChildren();
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'manage-empty';
    empty.textContent = manageCategory === 'mods' ? 'Здесь появятся скачанные моды.' : manageCategory === 'shaderpacks' ? 'Здесь появятся шейдеры.' : 'Здесь появятся ресурс-паки.';
    container.append(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement('article');
    row.className = 'installed-row';
    const details = document.createElement('div');
    const title = document.createElement('b');
    title.textContent = item.title;
    const meta = document.createElement('small');
    const sourceName = item.source === 'curseforge' ? 'CurseForge' : item.source === 'modrinth' ? 'Modrinth' : 'Локальный файл';
    meta.textContent = `${sourceName} · ${item.filename}`;
    details.append(title, meta);
    const remove = document.createElement('button');
    remove.className = 'remove-content';
    remove.textContent = 'Убрать';
    remove.addEventListener('click', async () => {
      try {
        const next = await window.zakam.removeContent({ profileId: managingProfile.id, contentId: item.id });
        managingProfile.contents = next;
        profiles = profiles.map((profile) => profile.id === managingProfile.id ? managingProfile : profile);
        renderPackContent(next);
        renderProfiles();
        notify(`«${item.title}» удалён из сборки.`);
      } catch (error) { notify(error.message); }
    });
    row.append(details, remove);
    container.append(row);
  }
}
async function refreshPackContent() {
  if (!desktop || !managingProfile) return;
  try {
    managingProfile.contents = await window.zakam.getProfileContent(managingProfile.id);
    profiles = profiles.map((profile) => profile.id === managingProfile.id ? managingProfile : profile);
    renderPackContent();
    renderProfiles();
  } catch (error) { notify(`Не удалось прочитать сборку: ${error.message}`); }
}
function renderSearchResults(results) {
  const container = $('#search-results');
  container.replaceChildren();
  $('#search-count').textContent = String(results.length);
  if (!results.length) {
    const empty = document.createElement('div');
    empty.className = 'manage-empty';
    empty.textContent = 'Ничего не найдено. Попробуй изменить запрос или источник в Настройках.';
    container.append(empty);
    return;
  }
  for (const project of results) {
    const card = document.createElement('article');
    card.className = 'project-card';
    if (project.icon) {
      const image = document.createElement('img');
      image.src = project.icon;
      image.alt = '';
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      card.append(image);
    } else {
      const icon = document.createElement('div');
      icon.className = 'project-placeholder';
      icon.textContent = '◈';
      card.append(icon);
    }
    const details = document.createElement('div');
    details.className = 'project-details';
    const title = document.createElement('b');
    title.textContent = project.title;
    const source = document.createElement('span');
    source.className = `provider-pill ${project.source}`;
    source.textContent = project.source === 'curseforge' ? 'CURSEFORGE' : 'MODRINTH';
    const desc = document.createElement('small');
    desc.textContent = project.description || 'Описание не указано.';
    const stats = document.createElement('small');
    stats.className = 'project-stats';
    stats.textContent = `${Number(project.downloads || 0).toLocaleString('ru-RU')} загрузок`;
    details.append(title, source, desc, stats);
    const add = document.createElement('button');
    add.className = 'add-project';
    add.textContent = '＋';
    add.title = 'Добавить в сборку';
    add.addEventListener('click', () => addProject(project, false));
    card.append(details, add);
    container.append(card);
  }
}
async function searchProjects() {
  if (!managingProfile) return;
  if (!desktop) return notify('Каталоги контента доступны в настольном лаунчере.');
  $('#search-content').disabled = true;
  $('#search-results').innerHTML = '<div class="manage-empty"><span class="progress-orb"></span> Ищем по выбранным источникам…</div>';
  try {
    const response = await window.zakam.searchContent({ profileId: managingProfile.id, category: manageCategory, query: $('#content-search').value.trim() });
    renderSearchResults(response.results || []);
    $('#source-hint').textContent = (response.notices || []).join(' · ') || 'Результаты подходят к версии игры и её модлоадеру. Запросы выполняются в выбранных источниках.';
  } catch (error) {
    $('#search-results').innerHTML = '';
    const message = document.createElement('div');
    message.className = 'manage-empty';
    message.textContent = error.message;
    $('#search-results').append(message);
  } finally { $('#search-content').disabled = false; }
}
async function addProject(project, replaceExisting) {
  if (!desktop || !managingProfile) return;
  const request = { profileId: managingProfile.id, category: manageCategory, project, replaceExisting };
  try {
    const result = await window.zakam.addContent(request);
    if (result.duplicate) {
      pendingDuplicate = { project, existing: result.duplicate };
      const existingSource = result.duplicate.source === 'curseforge' ? 'CurseForge' : result.duplicate.source === 'modrinth' ? 'Modrinth' : 'локальной папки';
      const candidateSource = project.source === 'curseforge' ? 'CurseForge' : 'Modrinth';
      $('#duplicate-message').textContent = `«${result.duplicate.title}» уже добавлен из ${existingSource}. Новый вариант найден в ${candidateSource}. Оставить текущий файл или заменить его?`;
      $('#duplicate-overlay').classList.remove('hidden');
      return;
    }
    managingProfile.contents = result.contents;
    profiles = profiles.map((profile) => profile.id === managingProfile.id ? managingProfile : profile);
    renderPackContent(result.contents);
    renderProfiles();
    notify(`«${result.item.title}» добавлен в ${managingProfile.name}.`);
  } catch (error) { notify(`Не удалось добавить проект: ${error.message}`); }
}
async function loadSourceSettings() {
  if (!desktop) return;
  try {
    const data = await window.zakam.getSourceSettings();
    $('#source-mode').value = data.searchSource;
    $('#cf-key-status').textContent = data.hasCurseForgeKey ? 'Сохранён' : 'Не настроен';
    if (!data.canEncryptKey) $('#cf-key-status').textContent = 'Шифрование недоступно';
  } catch (error) { notify(error.message); }
}
function navigate(page) {
  document.querySelectorAll('.nav-item').forEach((button) => button.classList.toggle('active', button.dataset.page === page));
  document.querySelectorAll('.page').forEach((section) => section.classList.toggle('active', section.id === `page-${page}`));
  $('#crumb-current').textContent = ({ play: 'ГЛАВНАЯ', library: 'БИБЛИОТЕКА', settings: 'НАСТРОЙКИ', diagnostics: 'ТЕХ. ЖУРНАЛ' })[page] || 'ГЛАВНАЯ';
  if (page === 'diagnostics') refreshDiagnostics();
  if (page === 'library') loadProfiles();
}
function renderDiagnostics(data) {
  if (!data) return;
  $('#diag-java-version').textContent = data.javaVersion || 'Не проверена';
  $('#diag-java-path').textContent = data.javaPath || 'java';
  $('#java-path-value').textContent = data.javaPath || 'java';
  $('#diag-memory').textContent = data.memory || `${memoryRange.value} ГБ (настроено)`;
  $('#diag-system-memory').textContent = `Система: около ${data.systemMemoryGB || systemMemoryGB} ГБ ОЗУ`;
  $('#diag-game-version').textContent = data.version || '—';
  $('#diag-exit-status').textContent = data.lastExit || 'Пока запусков не было';
  $('#logs-location').textContent = data.latestLogPath ? `Лог игры: ${data.latestLogPath}` : 'Логи Minecraft и лаунчера';
  if (data.logs) {
    const combined = data.logs.split('\n');
    logLines = combined.slice(-5000);
    $('#diagnostics-log').textContent = logLines.join('\n');
    $('#diagnostics-log').scrollTop = $('#diagnostics-log').scrollHeight;
  }
  if (data.systemMemoryGB) configureMemory(data.systemMemoryGB);
  updateNickname();
}
async function refreshDiagnostics() {
  if (!desktop) {
    $('#diagnostics-log').textContent = 'Технические логи доступны в настольной версии лаунчера.';
    return;
  }
  try { renderDiagnostics(await window.zakam.getDiagnostics()); }
  catch (error) { notify(`Не удалось прочитать логи: ${error.message}`); }
}
function showCrash(payload) {
  if (!payload) return;
  $('#crash-title').textContent = payload.title || 'Minecraft вылетел';
  $('#crash-message').textContent = payload.message || 'Игра завершилась с ошибкой.';
  $('#crash-code').textContent = `Код завершения: ${payload.exitCode ?? '—'}${payload.signal ? ` · сигнал ${payload.signal}` : ''}`;
  const logs = payload.logs || 'Логи отсутствуют. Открой папку логов и проверь latest.log или crash-reports.';
  $('#crash-log').textContent = logs.split('\n').slice(-65).join('\n');
  $('#crash-overlay').classList.remove('hidden');
}
function progress(payload) {
  const panel = $('#progress-panel');
  if (payload.stage === 'profile-created' || payload.stage === 'profile-error') {
    panel.classList.add('hidden');
    if (payload.stage === 'profile-error') $('#loader-help').textContent = payload.message || 'Не удалось создать сборку.';
    return;
  }
  if ((payload.stage === 'profile-install' || payload.stage === 'java-install') && !$('#build-overlay').classList.contains('hidden')) {
    $('#loader-help').textContent = `${payload.message || 'Подготовка…'}${payload.detail ? ` · ${payload.detail}` : ''}`;
  }
  if (payload.stage === 'closed') {
    panel.classList.add('hidden');
    launchButton.disabled = false;
    if (payload.message?.startsWith('Сборка ')) return;
    $('#launch-button span').textContent = 'ЗАПУСТИТЬ ИГРУ';
    $('#launch-subtitle').textContent = 'Игра закрыта. Можно запустить снова.';
    updateInstalled(payload.installed || installedVersions);
    return;
  }
  if (payload.stage === 'crash') {
    panel.classList.add('hidden');
    launchButton.disabled = false;
    $('#launch-button span').textContent = 'ЗАПУСТИТЬ ЕЩЁ РАЗ';
    $('#launch-subtitle').textContent = 'Игра вылетела — открой тех. журнал';
    updateInstalled(payload.installed || installedVersions);
    return;
  }
  panel.classList.remove('hidden');
  const message = payload.message || 'Подготовка Minecraft…';
  $('#progress-title').textContent = message;
  $('#progress-detail').textContent = payload.detail || (payload.stage === 'running' ? 'Можно свернуть лаунчер и наслаждаться игрой.' : 'Загрузка официальных игровых файлов с серверов Mojang.');
  if (payload.percent !== undefined) {
    $('#progress-fill').style.width = `${payload.percent}%`;
    $('#progress-state').textContent = `${payload.percent}%`;
  } else {
    $('#progress-fill').style.width = payload.stage === 'starting' ? '82%' : '38%';
    $('#progress-state').textContent = payload.stage === 'starting' ? 'ЗАПУСК' : payload.stage === 'java-install' ? 'JAVA' : payload.stage === 'profile-install' ? 'СБОРКА' : 'ЗАГРУЗКА';
  }
  if (payload.stage === 'running') {
    $('#launch-button span').textContent = 'ИГРА ЗАПУЩЕНА';
    $('#launch-subtitle').textContent = 'Minecraft открыт — приятной игры!';
    updateInstalled(payload.installed || [...new Set([...installedVersions, versionSelect.value])]);
  } else if (payload.stage === 'error') {
    launchButton.disabled = false;
    $('#launch-button span').textContent = 'ПОВТОРИТЬ ЗАПУСК';
    $('#progress-detail').textContent = message;
  }
}
function appendLiveLog(line) {
  logLines.push(String(line));
  if (logLines.length > 5000) logLines = logLines.slice(-5000);
  const view = $('#diagnostics-log');
  view.textContent = logLines.join('\n');
  view.scrollTop = view.scrollHeight;
}

nicknameInput.value = localStorage.getItem('zmcl.nickname') || '';
configureMemory(8);
updateNickname();
$('#install-path').textContent = '%APPDATA%\\.zmcl';
$('#settings-path').textContent = '%APPDATA%\\.zmcl';
if (!desktop) $('#demo-banner').classList.remove('hidden');

if (desktop) {
  window.zakam.getState().then((state) => {
    $('#install-path').textContent = prettyPath(state.root);
    $('#settings-path').textContent = prettyPath(state.root);
    updateInstalled(state.installed);
    if (state.systemMemoryGB) configureMemory(state.systemMemoryGB);
    $('#java-path-value').textContent = state.javaPath || 'java';
    $('#diag-java-path').textContent = state.javaPath || 'java';
    refreshDiagnostics();
    loadProfiles();
    loadSourceSettings();
  }).catch(() => {});
  window.zakam.onProgress(progress);
  window.zakam.onDiagnostics(renderDiagnostics);
  window.zakam.onCrash((payload) => {
    showCrash(payload);
    refreshDiagnostics();
  });
  window.zakam.onLogLine(appendLiveLog);
} else {
  updateInstalled([]);
}

nicknameInput.addEventListener('input', updateNickname);
versionSelect.addEventListener('change', () => { activeLaunchProfile = null; updateVersionHint(); });
memoryRange.addEventListener('input', updateMemoryLabel);
$('#create-pack-button').addEventListener('click', openBuilder);
$('#create-pack-from-library').addEventListener('click', openBuilder);
$('#build-loader').addEventListener('change', showLoaderDescription);
$('#build-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!desktop) return notify('Создание сборок доступно в настольной версии лаунчера.');
  const submit = $('#create-pack-submit');
  submit.disabled = true;
  submit.querySelector('span').textContent = 'СОЗДАЁМ…';
  try {
    const profile = await window.zakam.createProfile({ name: $('#build-name').value.trim(), minecraftVersion: $('#build-version').value, loader: $('#build-loader').value });
    $('#build-overlay').classList.add('hidden');
    profiles.unshift(profile);
    renderProfiles();
    activeLaunchProfile = profile;
    updateNickname();
    openPackManager(profile);
    notify(`Сборка «${profile.name}» создана. Добавляй моды и контент.`);
  } catch (error) { notify(`Не удалось создать сборку: ${error.message}`); }
  finally { submit.disabled = false; submit.querySelector('span').textContent = 'СОЗДАТЬ СБОРКУ'; }
});
document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => $(`#${button.dataset.close}`).classList.add('hidden')));
document.querySelectorAll('.manage-tab').forEach((button) => button.addEventListener('click', () => switchManageCategory(button.dataset.category)));
$('#search-content').addEventListener('click', searchProjects);
$('#content-search').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); searchProjects(); } });
$('#open-pack-folder').addEventListener('click', async () => {
  if (!desktop || !managingProfile) return;
  try { await window.zakam.openProfileFolder(managingProfile.id); } catch (error) { notify(error.message); }
});
$('#keep-existing').addEventListener('click', () => { pendingDuplicate = null; $('#duplicate-overlay').classList.add('hidden'); });
$('#replace-existing').addEventListener('click', async () => {
  const pending = pendingDuplicate;
  pendingDuplicate = null;
  $('#duplicate-overlay').classList.add('hidden');
  if (pending) await addProject(pending.project, true);
});
$('#save-source-settings').addEventListener('click', async () => {
  if (!desktop) return notify('Настройки источников доступны в настольной версии лаунчера.');
  try {
    const data = await window.zakam.saveSourceSettings({ searchSource: $('#source-mode').value, curseForgeApiKey: $('#curseforge-key').value });
    $('#curseforge-key').value = '';
    $('#cf-key-status').textContent = data.hasCurseForgeKey ? 'Сохранён в хранилище' : 'Не настроен';
    if (!data.canEncryptKey && data.hasCurseForgeKey) notify('Ключ принят до закрытия лаунчера, но системное шифрование недоступно.');
    else notify('Источники поиска сохранены.');
  } catch (error) { notify(`Не удалось сохранить источники: ${error.message}`); }
});
$('#clear-cf-key').addEventListener('click', async () => {
  if (!desktop) return notify('Настройки доступны в настольной версии лаунчера.');
  try {
    const data = await window.zakam.saveSourceSettings({ searchSource: $('#source-mode').value, clearCurseForgeKey: true });
    $('#curseforge-key').value = '';
    $('#cf-key-status').textContent = 'Не настроен';
    notify('Ключ CurseForge удалён.');
  } catch (error) { notify(error.message); }
});
$('#show-snapshots').addEventListener('click', (event) => {
  showAllVersions = !showAllVersions;
  event.currentTarget.textContent = showAllVersions ? '− Скрыть снапшоты и старые версии' : '＋ Показать снапшоты и старые версии';
  renderVersions();
  renderBuildVersions();
});
document.querySelectorAll('.nav-item').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.page)));
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-go="play"]');
  if (button) navigate('play');
});
$('#open-folder').addEventListener('click', async () => {
  if (!desktop) return notify('Папка установки доступна в настольной версии лаунчера.');
  try { await window.zakam.openFolder(); } catch (error) { notify(error.message); }
});
$('#settings-folder').addEventListener('click', async () => {
  if (!desktop) return notify('Папка установки доступна в настольной версии лаунчера.');
  try { await window.zakam.openFolder(); } catch (error) { notify(error.message); }
});
$('#refresh-diagnostics').addEventListener('click', refreshDiagnostics);
$('#open-logs').addEventListener('click', async () => {
  if (!desktop) return notify('Папка логов доступна в настольной версии лаунчера.');
  try { await window.zakam.openLogs(); } catch (error) { notify(error.message); }
});
$('#crash-open-logs').addEventListener('click', async () => {
  $('#crash-overlay').classList.add('hidden');
  try { if (desktop) await window.zakam.openLogs(); } catch (error) { notify(error.message); }
});
async function copyLog() {
  if (!desktop) return notify('Копирование логов доступно в настольном лаунчере.');
  try {
    await window.zakam.copyLogs();
    notify('Лог скопирован в буфер обмена.');
  } catch (error) { notify(`Не удалось скопировать лог: ${error.message}`); }
}
$('#copy-logs').addEventListener('click', copyLog);
$('#crash-copy-logs').addEventListener('click', copyLog);
$('#crash-close').addEventListener('click', () => $('#crash-overlay').classList.add('hidden'));
$('#crash-overlay').addEventListener('click', (event) => {
  if (event.target.id === 'crash-overlay') event.currentTarget.classList.add('hidden');
});
$('#java-browse').addEventListener('click', async () => {
  if (!desktop) return notify('Выбор Java доступен в настольной версии лаунчера.');
  try {
    const result = await window.zakam.selectJava();
    if (result.canceled) return;
    $('#java-path-value').textContent = result.javaPath;
    $('#diag-java-path').textContent = result.javaPath;
    $('#diag-java-version').textContent = result.javaVersion || 'Java не найдена';
    notify(result.valid ? `Java выбрана: ${result.javaVersion}` : 'Файл выбран, но Java не запустилась. Проверь путь.');
    refreshDiagnostics();
  } catch (error) { notify(`Не удалось выбрать Java: ${error.message}`); }
});
$('#java-reset').addEventListener('click', async () => {
  if (!desktop) return notify('Настройка Java доступна в настольной версии лаунчера.');
  try {
    const result = await window.zakam.resetJava();
    $('#java-path-value').textContent = result.javaPath;
    $('#diag-java-path').textContent = result.javaPath;
    notify('Используется системная Java из PATH.');
    refreshDiagnostics();
  } catch (error) { notify(error.message); }
});
launchButton.addEventListener('click', async () => {
  if (!desktop) return notify('Чтобы скачать и запустить Minecraft, открой настольную версию Zakam Launcher.');
  const nickname = nicknameInput.value.trim();
  if (!/^[A-Za-z0-9_]{3,16}$/.test(nickname)) {
    nicknameInput.focus();
    return notify('Введи ник от 3 до 16 символов: латиница, цифры или _.');
  }
  if (!versionSelect.value) return notify('Сначала дождись загрузки списка версий Minecraft.');
  launchButton.disabled = true;
  $('#launch-button span').textContent = 'ПОДГОТОВКА…';
  $('#progress-panel').classList.remove('hidden');
  $('#progress-title').textContent = `Подготовка Minecraft ${versionSelect.value}…`;
  $('#progress-detail').textContent = 'При первом запуске потребуется скачать игровые файлы.';
  $('#progress-fill').style.width = '12%';
  $('#progress-state').textContent = 'СТАРТ';
  const selected = manifestVersions.find((item) => item.id === versionSelect.value);
  try {
    await window.zakam.launch({ nickname, version: activeLaunchProfile ? activeLaunchProfile.minecraftVersion : versionSelect.value, versionType: selected?.type || 'release', memory: Number(memoryRange.value), profileId: activeLaunchProfile?.id });
    launchButton.disabled = false;
  } catch (error) {
    launchButton.disabled = false;
    $('#launch-button span').textContent = 'ПОВТОРИТЬ ЗАПУСК';
    $('#progress-detail').textContent = error.message || 'Не удалось запустить игру.';
    notify(error.message || 'Не удалось запустить Minecraft.');
  }
});

loadVersions();
