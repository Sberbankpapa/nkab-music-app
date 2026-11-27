const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const state = {
  authMode: 'login', user: null, tracks: [], currentIndex: -1,
  favorites: new Set(), view: 'home', search: '', toastTimer: null,
  objectUrls: []
};
let installPrompt = null;
const audio = $('#audioPlayer');

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('is-visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2800);
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isRegister = mode === 'register';
  $$('.auth-tab').forEach(tab => tab.classList.toggle('is-active', tab.dataset.authTab === mode));
  $('#nameField').hidden = !isRegister;
  $('#nameField input').required = isRegister;
  $('#authForm [name="password"]').setAttribute('autocomplete', isRegister ? 'new-password' : 'current-password');
  $('#authSubmit').textContent = isRegister ? 'Вступить в союз' : 'Войти в союз';
  $('#authMessage').textContent = '';
}

$$('.auth-tab').forEach(tab => tab.addEventListener('click', () => setAuthMode(tab.dataset.authTab)));

$('#authForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const payload = {
    name: String(form.get('name') || '').trim(),
    email: String(form.get('email') || '').trim(),
    password: String(form.get('password') || '')
  };
  const endpoint = state.authMode === 'register' ? '/api/register' : '/api/login';
  const submit = $('#authSubmit');
  submit.disabled = true;
  submit.textContent = 'ПОДОЖДИТЕ…';
  $('#authMessage').textContent = '';
  try {
    const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Не удалось выполнить запрос.');
    state.user = result.user;
    enterApplication();
  } catch (error) {
    $('#authMessage').textContent = error.message || 'Сервер недоступен. Запустите приложение через npm start.';
  } finally {
    submit.disabled = false;
    submit.textContent = state.authMode === 'register' ? 'Вступить в союз' : 'Войти в союз';
  }
});

async function api(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', ...options, headers: { ...(options.headers || {}) } });
  const result = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Ошибка соединения.');
  return result;
}

async function enterApplication() {
  $('#authScreen').hidden = true;
  $('#appShell').hidden = false;
  $('#playerBar').hidden = false;
  $('#userName').textContent = state.user.name;
  $('#userEmail').textContent = state.user.email;
  $('#userInitial').textContent = firstLetter(state.user.name);
  updateDateStamp();
  try { await loadLibrary(); } catch (error) { showToast(error.message || 'Не удалось загрузить личную фонотеку.'); }
  renderTracks();
  await refreshCommunity();
  pingPresence();
  setInterval(pingPresence, 15000);
  setInterval(refreshCommunity, 12000);
}

function firstLetter(name) { return [...(name || '?')][0].toLocaleUpperCase('ru-RU'); }
function updateDateStamp() {
  const parts = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date()).toUpperCase().replace('Г.', '').replaceAll('.', '');
  $('#todayStamp').textContent = parts;
}

async function pingPresence() {
  try { await api('/api/presence', { method: 'POST' }); } catch { /* The next heartbeat will retry. */ }
}

async function refreshCommunity() {
  if (!state.user) return;
  try {
    const data = await api('/api/community');
    renderPeople($('#homeOnline'), data.online.slice(0, 3), 'Пока никто не в сети. Позови товарищей!');
    renderPeople($('#homeRecent'), data.recent.slice(0, 3), 'Пока нет новых участников.');
    renderPeople($('#communityOnline'), data.online, 'Сейчас никого нет в сети. Оставайся на связи!');
    renderPeople($('#communityRecent'), data.recent, 'Список новых участников пока пуст.');
    $('#onlineCount').textContent = data.online.length;
    $('#totalCount').textContent = data.totalUsers;
  } catch (error) {
    if (error.message.includes('войдите')) return;
    ['#homeOnline', '#homeRecent', '#communityOnline', '#communityRecent'].forEach(selector => {
      $(selector).innerHTML = '<p class="muted">Не удалось обновить список. Проверь соединение.</p>';
    });
  }
}

function renderPeople(container, people, emptyText) {
  if (!people.length) {
    container.innerHTML = `<p class="muted">${escapeHtml(emptyText)}</p>`;
    return;
  }
  container.innerHTML = people.map(person => {
    const online = isOnlineList(container);
    const secondary = online ? 'Сейчас на связи' : `В союзе с ${formatDate(person.createdAt)}`;
    return `<div class="person-row"><div class="person-avatar">${escapeHtml(firstLetter(person.name))}</div><div class="person-meta"><b>${escapeHtml(person.name)}</b><small>${escapeHtml(secondary)}</small></div>${online ? '<i class="person-status" title="В сети"></i>' : '<span class="person-status" style="background:#c69a50" title="Участник"></span>'}</div>`;
  }).join('');
}
function isOnlineList(container) { return container.id.toLowerCase().includes('online'); }
function formatDate(value) {
  const date = new Date(value);
  return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' }).format(date).replace(' г.', '');
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function setView(view) {
  state.view = view;
  $$('.view').forEach(section => section.classList.toggle('is-visible', section.id === `view-${view}`));
  $$('.nav-item[data-view]').forEach(button => button.classList.toggle('is-active', button.dataset.view === view));
  const titles = { home: 'РАДИО СОВЕТСКОГО СОЮЗА', music: 'МОЯ ЛИЧНАЯ ФОНОТЕКА', community: 'СООБЩЕСТВО СШ / NKAB' };
  $('#pageKicker').textContent = titles[view] || titles.home;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$$('.nav-item[data-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
$$('[data-open-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.openView)));
$('#favoritesNav').addEventListener('click', () => {
  setView('music');
  $('#pageKicker').textContent = 'ИЗБРАННЫЕ ЗАПИСИ';
  renderTracks(true);
});

function importFiles() { $('#audioInput').click(); }
['#heroImport', '#emptyImport', '#libraryImport', '#libraryEmptyImport'].forEach(selector => $(selector).addEventListener('click', importFiles));
async function loadLibrary() {
  const data = await api('/api/tracks');
  state.tracks = data.tracks.map(track => ({ ...track, duration: 0 }));
  state.favorites = new Set(state.tracks.filter(track => track.favorite).map(track => track.id));
  if (state.currentIndex >= state.tracks.length) state.currentIndex = -1;
  renderTracks();
}

$('#audioInput').addEventListener('change', async event => {
  const files = [...event.target.files].filter(file => file.type.startsWith('audio/') || /\.(mp3|wav|ogg|oga|m4a|mp4|aac|flac|opus|webm|aiff)$/i.test(file.name));
  if (!files.length) { showToast('Выбери аудиофайлы для импорта.'); return; }
  const previousCount = state.tracks.length;
  let uploaded = 0;
  let firstError = '';
  for (const file of files) {
    const filename = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    const parts = filename.split(' — ');
    try {
      const result = await api('/api/tracks', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
          'X-Track-Title': encodeURIComponent(parts.length > 1 ? parts[1] : filename || 'Без названия'),
          'X-Track-Artist': encodeURIComponent(parts.length > 1 ? parts[0] : 'Личная запись'),
          'X-Audio-Type': file.type || 'application/octet-stream'
        },
        body: file
      });
      state.tracks.push({ ...result.track, duration: 0 });
      uploaded += 1;
    } catch (error) {
      if (!firstError) firstError = error.message || 'Не удалось загрузить запись.';
    }
  }
  event.target.value = '';
  state.favorites = new Set(state.tracks.filter(track => track.favorite).map(track => track.id));
  renderTracks();
  if (state.currentIndex < 0 && state.tracks.length > 0) selectTrack(previousCount, false);
  if (uploaded) showToast(`Загружено в личную фонотеку: ${uploaded}. Музыка доступна на других устройствах после входа.`);
  if (firstError) showToast(firstError);
});

function renderTracks(favoritesOnly = false) {
  const filtered = state.tracks.map((track, index) => ({ track, index })).filter(({ track }) => {
    const favoriteMatch = !favoritesOnly || state.favorites.has(track.id);
    const query = state.search.toLocaleLowerCase('ru-RU');
    const searchMatch = !query || `${track.title} ${track.artist} ${track.fileName}`.toLocaleLowerCase('ru-RU').includes(query);
    return favoriteMatch && searchMatch;
  });
  const html = filtered.map(({ track, index }) => trackRow(track, index)).join('');
  $('#homeTrackList').innerHTML = state.tracks.length ? filtered.slice(0, 5).map(({ track, index }) => trackRow(track, index, false)).join('') : '';
  $('#libraryTrackList').innerHTML = html;
  $('#homeEmpty').hidden = state.tracks.length > 0;
  $('#libraryEmpty').hidden = state.tracks.length > 0;
  $('#libraryCount').textContent = `${filtered.length} ${pluralTracks(filtered.length)}`;
  $$('.track-play').forEach(button => button.addEventListener('click', () => selectTrack(Number(button.dataset.playIndex), true)));
  $$('.track-delete').forEach(button => button.addEventListener('click', () => deleteTrack(button.dataset.deleteId)));
  updateNowPlaying();
}
function trackRow(track, index, allowDelete = true) {
  const deleteButton = allowDelete ? `<button class="track-delete" data-delete-id="${escapeHtml(track.id)}" title="Удалить из фонотеки" aria-label="Удалить запись">×</button>` : '';
  return `<div class="track-row"><div class="track-cover">♫</div><div class="track-copy"><b>${escapeHtml(track.title)}</b><small>${escapeHtml(track.artist)}</small></div><span class="track-duration">${track.duration ? formatTime(track.duration) : '—:—'}</span><button class="track-play" data-play-index="${index}" title="Слушать" aria-label="Слушать">▶</button>${deleteButton}</div>`;
}
async function deleteTrack(id) {
  const index = state.tracks.findIndex(track => track.id === id);
  if (index < 0) return;
  if (!window.confirm(`Удалить запись «${state.tracks[index].title}» из личной фонотеки?`)) return;
  try {
    await api(`/api/tracks/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (state.currentIndex === index) {
      audio.pause();
      audio.removeAttribute('src');
      state.currentIndex = -1;
    } else if (state.currentIndex > index) state.currentIndex -= 1;
    state.tracks.splice(index, 1);
    state.favorites.delete(id);
    renderTracks();
    showToast('Запись удалена из личной фонотеки.');
  } catch (error) { showToast(error.message || 'Не удалось удалить запись.'); }
}
function pluralTracks(count) {
  const n = Math.abs(count) % 100, n1 = n % 10;
  if (n > 10 && n < 20) return 'ЗАПИСЕЙ';
  if (n1 > 1 && n1 < 5) return 'ЗАПИСИ';
  if (n1 === 1) return 'ЗАПИСЬ';
  return 'ЗАПИСЕЙ';
}
function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '0:00';
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}
function selectTrack(index, play) {
  if (!state.tracks[index]) return;
  state.currentIndex = index;
  audio.src = state.tracks[index].url;
  updateNowPlaying();
  if (play) audio.play().then(() => updatePlayButton()).catch(() => showToast('Не удалось воспроизвести этот файл.'));
  else updatePlayButton();
}
function updateNowPlaying() {
  const track = state.tracks[state.currentIndex];
  $('#nowTitle').textContent = track ? track.title : 'Нет записи';
  $('#nowArtist').textContent = track ? track.artist : 'Добавь аудиофайл';
  $('#favoriteButton').textContent = track && state.favorites.has(track.id) ? '★' : '☆';
  $('#favoriteButton').classList.toggle('is-favorite', !!track && state.favorites.has(track.id));
  if (track && audio.duration && Number.isFinite(audio.duration)) track.duration = audio.duration;
}
function updatePlayButton() {
  const playing = !audio.paused;
  $('#playButton').textContent = playing ? 'Ⅱ' : '▶';
  $('#playButton').title = playing ? 'Пауза' : 'Воспроизвести';
  $('#playButton').setAttribute('aria-label', playing ? 'Пауза' : 'Воспроизвести');
}
$('#playButton').addEventListener('click', () => {
  if (!state.tracks.length) { showToast('Сначала добавь музыку из своего устройства.'); return; }
  if (state.currentIndex < 0) selectTrack(0, true);
  else if (audio.paused) audio.play().then(updatePlayButton).catch(() => showToast('Не удалось запустить воспроизведение.'));
  else audio.pause();
  updatePlayButton();
});
$('#prevButton').addEventListener('click', () => {
  if (!state.tracks.length) return;
  selectTrack((state.currentIndex - 1 + state.tracks.length) % state.tracks.length, true);
});
$('#nextButton').addEventListener('click', nextTrack);
function nextTrack() {
  if (!state.tracks.length) return;
  selectTrack((state.currentIndex + 1) % state.tracks.length, true);
}
$('#favoriteButton').addEventListener('click', async () => {
  const track = state.tracks[state.currentIndex];
  if (!track) return;
  const favorite = !state.favorites.has(track.id);
  try {
    await api(`/api/tracks/${encodeURIComponent(track.id)}/favorite`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ favorite })
    });
    track.favorite = favorite;
    if (favorite) state.favorites.add(track.id); else state.favorites.delete(track.id);
    updateNowPlaying();
    renderTracks();
  } catch (error) { showToast(error.message || 'Не удалось обновить избранное.'); }
});
audio.addEventListener('play', updatePlayButton);
audio.addEventListener('pause', updatePlayButton);
audio.addEventListener('ended', nextTrack);
audio.addEventListener('loadedmetadata', () => {
  const track = state.tracks[state.currentIndex];
  if (track) track.duration = audio.duration;
  $('#totalTime').textContent = formatTime(audio.duration);
  renderTracks();
});
audio.addEventListener('timeupdate', () => {
  $('#currentTime').textContent = formatTime(audio.currentTime);
  $('#totalTime').textContent = formatTime(audio.duration);
  if (Number.isFinite(audio.duration) && audio.duration > 0) $('#seekBar').value = String(Math.round(audio.currentTime / audio.duration * 1000));
});
$('#seekBar').addEventListener('input', event => {
  if (Number.isFinite(audio.duration) && audio.duration > 0) audio.currentTime = Number(event.target.value) / 1000 * audio.duration;
});
$('#volumeBar').addEventListener('input', event => { audio.volume = Number(event.target.value); });
audio.volume = .8;
$('#searchInput').addEventListener('input', event => {
  state.search = event.target.value;
  renderTracks($('#pageKicker').textContent.includes('ИЗБРАННЫЕ'));
});

$('#logoutButton').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch { /* Local sign-out continues. */ }
  state.user = null;
  state.tracks = [];
  state.favorites.clear();
  state.currentIndex = -1;
  audio.pause();
  $('#appShell').hidden = true;
  $('#playerBar').hidden = true;
  $('#authScreen').hidden = false;
  setAuthMode('login');
  $('#authForm').reset();
  showToast('Вы вышли из музыкального союза.');
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

async function boot() {
  try {
    const result = await api('/api/me');
    state.user = result.user;
    await enterApplication();
  } catch {
    $('#authScreen').hidden = false;
    $('#appShell').hidden = true;
    $('#playerBar').hidden = true;
  }
}
window.addEventListener('beforeunload', () => state.objectUrls.forEach(URL.revokeObjectURL));

if (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true) $('#installButton').hidden = true;

$('#installButton').addEventListener('click', async () => {
  if (installPrompt) {
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => null);
    installPrompt = null;
    return;
  }
  const isAppleMobile = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (isAppleMobile) alert('Чтобы установить СШ / NKAB: открой сайт в Safari, нажми «Поделиться», затем «На экран Домой».');
  else showToast('Открой меню браузера и выбери «Установить приложение» или «Установить СШ / NKAB».');
});
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  $('#installButton').classList.add('install-ready');
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  $('#installButton').hidden = true;
  showToast('СШ / NKAB установлен на устройство.');
});
boot();
