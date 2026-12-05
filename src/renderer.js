const desktop = Boolean(window.zakam?.isDesktop);
const $ = (selector) => document.querySelector(selector);
const nicknameInput = $('#nickname');
const versionSelect = $('#version-select');
const launchButton = $('#launch-button');
const toast = $('#toast');
let manifestVersions = [];
let showAllVersions = false;
let installedVersions = [];
let toastTimer;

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
  $('#launch-subtitle').textContent = name && versionSelect.value ? `${name} · Minecraft ${versionSelect.value}` : 'Выбери ник и версию Minecraft';
  localStorage.setItem('zmcl.nickname', nicknameInput.value);
}
function escapeHtml(text) {
  const node = document.createElement('span');
  node.textContent = text;
  return node.innerHTML;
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
    const option = new Option('Версии пока недоступны', '');
    versionSelect.add(option);
    return;
  }
  for (const item of list) {
    const suffix = item.type === 'release' ? '' : ` · ${item.type === 'snapshot' ? 'снапшот' : item.type === 'old_beta' ? 'бета' : item.type === 'old_alpha' ? 'альфа' : item.type}`;
    versionSelect.add(new Option(`${item.id}${suffix}`, item.id));
  }
  const selected = list.find((item) => item.id === lastValue) || list[0];
  versionSelect.value = selected.id;
  updateVersionHint(selected);
  updateNickname();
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
  $('#crumb-current').textContent = ({ play: 'ГЛАВНАЯ', library: 'БИБЛИОТЕКА', settings: 'НАСТРОЙКИ' })[page] || 'ГЛАВНАЯ';
}
function progress(payload) {
  const panel = $('#progress-panel');
  if (payload.stage === 'closed') {
    panel.classList.add('hidden');
    launchButton.disabled = false;
    $('#launch-button span').textContent = 'ЗАПУСТИТЬ ИГРУ';
    $('#launch-subtitle').textContent = payload.message;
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
    notify(message);
  }
}

nicknameInput.value = localStorage.getItem('zmcl.nickname') || '';
$('#memory-select').value = localStorage.getItem('zmcl.memory') || '4G';
updateNickname();
$('#install-path').textContent = '%APPDATA%\\.zmcl';
$('#settings-path').textContent = '%APPDATA%\\.zmcl';
if (!desktop) $('#demo-banner').classList.remove('hidden');

if (desktop) {
  window.zakam.getState().then((state) => {
    $('#install-path').textContent = prettyPath(state.root);
    $('#settings-path').textContent = prettyPath(state.root);
    updateInstalled(state.installed);
  }).catch(() => {});
  window.zakam.onProgress(progress);
} else {
  updateInstalled([]);
}

nicknameInput.addEventListener('input', updateNickname);
versionSelect.addEventListener('change', () => updateVersionHint());
$('#memory-select').addEventListener('change', (event) => localStorage.setItem('zmcl.memory', event.target.value));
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
    await window.zakam.launch({ nickname, version: versionSelect.value, versionType: selected?.type || 'release', memory: $('#memory-select').value });
    launchButton.disabled = false;
  } catch (error) {
    launchButton.disabled = false;
    $('#launch-button span').textContent = 'ПОВТОРИТЬ ЗАПУСК';
    $('#progress-detail').textContent = error.message || 'Не удалось запустить игру.';
    notify(error.message || 'Не удалось запустить Minecraft.');
  }
});

loadVersions();
