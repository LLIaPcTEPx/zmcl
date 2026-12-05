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
  $('#launch-subtitle').textContent = name && versionSelect.value
    ? `${name} · Minecraft ${versionSelect.value} · RAM ${memory} ГБ`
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
  } catch (error) {
    if (!desktop) {
      manifestVersions = ['1.21.4', '1.20.6', '1.20.4', '1.19.4', '1.18.2', '1.16.5', '1.12.2'].map((id) => ({ id, type: 'release' }));
      renderVersions('1.21.4');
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
    versionSelect.value = list[index];
    updateVersionHint();
  }));
}
function navigate(page) {
  document.querySelectorAll('.nav-item').forEach((button) => button.classList.toggle('active', button.dataset.page === page));
  document.querySelectorAll('.page').forEach((section) => section.classList.toggle('active', section.id === `page-${page}`));
  $('#crumb-current').textContent = ({ play: 'ГЛАВНАЯ', library: 'БИБЛИОТЕКА', settings: 'НАСТРОЙКИ', diagnostics: 'ТЕХ. ЖУРНАЛ' })[page] || 'ГЛАВНАЯ';
  if (page === 'diagnostics') refreshDiagnostics();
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
  if (payload.stage === 'closed') {
    panel.classList.add('hidden');
    launchButton.disabled = false;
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
    $('#progress-state').textContent = payload.stage === 'starting' ? 'ЗАПУСК' : 'ЗАГРУЗКА';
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
versionSelect.addEventListener('change', () => updateVersionHint());
memoryRange.addEventListener('input', updateMemoryLabel);
$('#show-snapshots').addEventListener('click', (event) => {
  showAllVersions = !showAllVersions;
  event.currentTarget.textContent = showAllVersions ? '− Скрыть снапшоты и старые версии' : '＋ Показать снапшоты и старые версии';
  renderVersions();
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
    await window.zakam.launch({ nickname, version: versionSelect.value, versionType: selected?.type || 'release', memory: Number(memoryRange.value) });
    launchButton.disabled = false;
  } catch (error) {
    launchButton.disabled = false;
    $('#launch-button span').textContent = 'ПОВТОРИТЬ ЗАПУСК';
    $('#progress-detail').textContent = error.message || 'Не удалось запустить игру.';
    notify(error.message || 'Не удалось запустить Minecraft.');
  }
});

loadVersions();
