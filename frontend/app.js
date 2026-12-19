(() => {
/*
 * Contrat Tauri (avec withGlobalTauri activé) :
 * invoke('get_dashboard_state') -> état complet ; événement 'dashboard://state' -> état complet.
 * invoke('dashboard_command', { action, payload }) :
 *   play_pause, previous, next, toggle_shuffle, toggle_repeat : payload null
 *   seek : { position } en secondes ; set_volume : { volume } entre 0 et 100
 *   play_queue_item : { id } ; play_radio : { id }
 * État : { playing, shuffle, repeat, position, duration, volume,
 *   track: { title, artist, album, kind, image },
 *   queue: [{ id, title, artist, duration }],
 *   radios: [{ id, name, description, image }], activeRadioId }.
 * image est une URL de jacquette facultative. Les durées et positions sont en secondes. Le backend émet l'état
 * après chaque changement et régulièrement pendant la lecture.
 */
const demoState = {
  playing: true, shuffle: false, repeat: false, position: 83, duration: 243, volume: 68,
  track: { title: 'Sunday Morning', artist: 'Maroon 5', album: 'Songs About Jane', kind: 'EN LECTURE' },
  queue: [
    { id: '1', title: 'Dreams', artist: 'Fleetwood Mac', duration: 257 },
    { id: '2', title: 'Come Away With Me', artist: 'Norah Jones', duration: 198 },
    { id: '3', title: 'Lovely Day', artist: 'Bill Withers', duration: 255 },
    { id: '4', title: 'Golden', artist: 'Harry Styles', duration: 208 }
  ],
  radios: [
    { id: 'fip', name: 'FIP', description: 'Toutes les musiques' },
    { id: 'inter', name: 'France Inter', description: 'La radio généraliste' },
    { id: 'jazz', name: 'Jazz Radio', description: 'Le meilleur du jazz' },
    { id: 'nova', name: 'Radio Nova', description: 'La sono mondiale' },
    { id: 'classic', name: 'Radio Classique', description: 'La vie en classique' },
    { id: 'groove', name: 'FIP Groove', description: 'Soul, funk & groove' }
  ], activeRadioId: null
};
const $ = id => document.getElementById(id);
const tauri = window.__TAURI__;
const isTauri = Boolean(tauri || window.__TAURI_INTERNALS__);
const invoke = isTauri ? window.dashboardBridge?.invoke : null;
let state = isTauri ? { playing: false, shuffle: false, repeat: false, position: 0, duration: 0, volume: 0, track: null, queue: [], radios: [], activeRadioId: null } : structuredClone(demoState);
let selectedPodcast = null, selectedEpisode = null, podcastRequest = 0;
const formatTime = seconds => {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
};
const setRange = (element, value) => {
  element.value = value;
  element.style.setProperty('--progress', `${value}%`);
};
function render() {
  const track = state.track || {};
  const cover = $('cover-image');
  const image = typeof track.image === 'string' ? track.image.trim() : '';
  if (cover.dataset.image !== image) {
    cover.dataset.image = image;
    cover.hidden = true;
    if (image) cover.src = image;
    else cover.removeAttribute('src');
  }
  $('track-title').textContent = track.title || 'Aucune lecture';
  $('track-artist').textContent = track.artist || 'Choisissez une station';
  $('track-album').textContent = track.album || '';
  $('track-kind').textContent = track.kind || 'EN LECTURE';
  $('footer-track').textContent = [track.title, track.artist].filter(Boolean).join('  ·  ') || 'Rien en lecture';
  $('play').setAttribute('aria-label', state.playing ? 'Mettre en pause' : 'Lancer la lecture');
  $('play-icon').setAttribute('d', state.playing ? 'M9 5v14M15 5v14' : 'M8 5l11 7-11 7z');
  $('shuffle').setAttribute('aria-pressed', Boolean(state.shuffle));
  $('repeat').setAttribute('aria-pressed', Boolean(state.repeat));
  $('elapsed').textContent = formatTime(state.position);
  $('duration').textContent = formatTime(state.duration);
  $('seek').disabled = !(state.duration > 0);
  setRange($('seek'), state.duration > 0 ? Math.min(100, Math.max(0, state.position / state.duration * 100)) : 0);
  setRange($('volume'), Math.min(100, Math.max(0, Number(state.volume) || 0)));
  $('volume-value').textContent = `${$('volume').value}%`;
  const queue = Array.isArray(state.queue) ? state.queue : [];
  $('queue-count').textContent = String(queue.length).padStart(2, '0');
  $('queue').replaceChildren();
  if (!queue.length) $('queue').append(empty('Votre file d’attente est vide.'));
  queue.forEach(item => {
    const button = document.createElement('button');
    button.className = 'queue-item';
    const art = document.createElement('span'); art.className = 'queue-art'; art.textContent = '♪';
    const text = document.createElement('span'); text.className = 'queue-text';
    const title = document.createElement('span'); title.className = 'queue-title'; title.textContent = item.title || 'Sans titre';
    const artist = document.createElement('span'); artist.className = 'queue-artist'; artist.textContent = item.artist || '';
    const duration = document.createElement('span'); duration.className = 'queue-duration'; duration.textContent = formatTime(item.duration);
    text.append(title, artist); button.append(art, text, duration);
    button.addEventListener('click', () => command('play_queue_item', { id: item.id }));
    $('queue').append(button);
  });
  $('radio-grid').replaceChildren();
  const radios = Array.isArray(state.radios) ? state.radios : [];
  if (!radios.length) $('radio-grid').append(empty('Aucune station disponible.'));
  radios.forEach(station => {
    const button = document.createElement('button'); button.className = 'station';
    button.setAttribute('aria-pressed', station.id === state.activeRadioId);
    if (station.image) {
      const image = document.createElement('img'); image.className = 'station-image'; image.alt = '';
      image.addEventListener('error', () => image.remove());
      image.src = station.image; button.append(image);
    }
    const content = document.createElement('span'); content.className = 'station-content';
    const live = document.createElement('span'); live.className = 'station-live'; live.textContent = '●  EN DIRECT';
    const name = document.createElement('h3'); name.textContent = station.name || 'Radio';
    const description = document.createElement('p'); description.textContent = station.description || '';
    content.append(live, name, description); button.append(content);
    button.addEventListener('click', async () => { if (await command('play_radio', { id: station.id })) showView('player'); });
    $('radio-grid').append(button);
  });
}
function empty(message) { const element = document.createElement('p'); element.className = 'empty'; element.textContent = message; return element; }
async function command(action, payload = null) {
  if (invoke) {
    try { await invoke('dashboard_command', { action, payload }); return true; }
    catch (error) { console.error('Commande audio impossible :', error); window.dashboardLog?.('erreur', `Commande ${action} impossible : ${error}`); $('connection-label').textContent = 'Erreur'; return false; }
  }
  if (isTauri) return false;
  if (action === 'play_pause') state.playing = !state.playing;
  if (action === 'toggle_shuffle') state.shuffle = !state.shuffle;
  if (action === 'toggle_repeat') state.repeat = !state.repeat;
  if (action === 'seek') state.position = payload.position;
  if (action === 'set_volume') state.volume = payload.volume;
  if (action === 'next' || action === 'play_queue_item') {
    const index = action === 'next' ? 0 : state.queue.findIndex(item => item.id === payload.id);
    if (index >= 0 && state.queue[index]) { const item = state.queue.splice(index, 1)[0]; state.track = { ...item, album: '', kind: 'EN LECTURE' }; state.position = 0; state.duration = item.duration; state.playing = true; state.activeRadioId = null; }
  }
  if (action === 'play_radio') {
    const station = state.radios.find(item => item.id === payload.id);
    if (station) { state.track = { title: station.name, artist: station.description, kind: 'RADIO EN DIRECT' }; state.activeRadioId = station.id; state.position = 0; state.duration = 0; state.playing = true; }
  }
  render();
  return true;
}
function showView(name) {
  document.querySelectorAll('.nav-button').forEach(item => { const active = item.dataset.view === name; item.classList.toggle('active', active); item.setAttribute('aria-pressed', active); });
  document.querySelectorAll('.view').forEach(view => { const active = view.id === `${name}-view`; view.hidden = !active; view.classList.toggle('active', active); });
  if (name !== 'podcast') { podcastRequest++; $('episode-menu').hidden = true; }
  else { selectedPodcast = null; $('podcast-library').hidden = false; $('podcast-detail').hidden = true; void loadPodcasts(); }
}
async function loadPodcasts() {
  const request = ++podcastRequest;
  const grid = $('podcast-grid');
  grid.replaceChildren(empty('Chargement des podcasts…'));
  try {
    const podcasts = invoke ? await invoke('get_podcasts') : [];
    if (request !== podcastRequest) return;
    grid.replaceChildren();
    if (!podcasts.length) grid.append(empty('Aucun podcast disponible.'));
    podcasts.forEach(podcast => {
      const button = document.createElement('button'); button.className = 'podcast-card';
      const art = podcast.image ? document.createElement('img') : document.createElement('span');
      if (podcast.image) { art.src = podcast.image; art.alt = ''; art.addEventListener('error', () => { art.hidden = true; }); }
      else { art.className = 'podcast-placeholder'; art.textContent = '♫'; }
      const name = document.createElement('span'); name.textContent = podcast.name || 'Podcast';
      button.append(art, name); button.addEventListener('click', () => openPodcast(podcast)); grid.append(button);
    });
  } catch (error) {
    if (request !== podcastRequest) return;
    grid.replaceChildren(empty('Impossible de charger les podcasts. Revenez dans cette section pour réessayer.'));
    window.dashboardLog?.('erreur', `Chargement des podcasts impossible : ${error}`);
  }
}
async function openPodcast(podcast) {
  selectedPodcast = podcast;
  const request = ++podcastRequest;
  $('podcast-library').hidden = true; $('podcast-detail').hidden = false;
  $('podcast-title').textContent = podcast.name || 'Podcast';
  $('podcast-description').textContent = podcast.description || '';
  const cover = $('podcast-cover'); cover.hidden = true;
  if (podcast.image) cover.src = podcast.image; else cover.removeAttribute('src');
  const list = $('podcast-episodes'); list.replaceChildren(empty('Chargement des épisodes…'));
  try {
    const episodes = await invoke('get_podcast_episodes', { id: podcast.id });
    if (request !== podcastRequest) return;
    list.replaceChildren();
    if (!episodes.length) list.append(empty('Aucun épisode disponible.'));
    episodes.forEach(episode => list.append(episodeButton(episode)));
  } catch (error) {
    if (request !== podcastRequest) return;
    list.replaceChildren(empty('Impossible de charger les épisodes. Revenez au podcast pour réessayer.'));
    window.dashboardLog?.('erreur', `Chargement des épisodes impossible : ${error}`);
  }
}
function episodeButton(episode) {
  const button = document.createElement('button'); button.className = 'episode';
  const title = document.createElement('span'); title.className = 'episode-title'; title.textContent = episode.name || 'Épisode';
  const duration = document.createElement('span'); duration.className = 'episode-duration'; duration.textContent = episode.duration ? formatTime(episode.duration) : '';
  button.append(title, duration);
  let timer, startX, startY, suppressClick = false;
  const cancel = () => { clearTimeout(timer); timer = null; };
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    suppressClick = false; startX = event.clientX; startY = event.clientY;
    timer = setTimeout(() => { timer = null; suppressClick = true; selectedEpisode = episode; $('episode-menu-title').textContent = episode.name || 'Épisode'; $('episode-menu').hidden = false; }, 600);
  });
  button.addEventListener('pointermove', event => { if (Math.hypot(event.clientX - startX, event.clientY - startY) > 10) cancel(); });
  button.addEventListener('pointerup', cancel);
  button.addEventListener('pointercancel', cancel);
  button.addEventListener('contextmenu', event => event.preventDefault());
  button.addEventListener('click', async () => {
    if (suppressClick) { suppressClick = false; return; }
    if (await command('play_episode', { id: episode.id })) showView('player');
  });
  return button;
}
$('podcast-back').addEventListener('click', () => { podcastRequest++; selectedPodcast = null; $('podcast-detail').hidden = true; $('podcast-library').hidden = false; });
$('podcast-cover').addEventListener('load', event => { event.target.hidden = false; });
$('podcast-cover').addEventListener('error', event => { event.target.hidden = true; });
$('podcast-play-all').addEventListener('click', async () => { if (selectedPodcast && await command('play_podcast', { id: selectedPodcast.id })) showView('player'); });
[['episode-next', 'next_episode'], ['episode-append', 'append_episode']].forEach(([id, action]) => $(id).addEventListener('click', async () => {
  const episode = selectedEpisode; $('episode-menu').hidden = true;
  if (episode) await command(action, { id: episode.id });
}));
$('episode-cancel').addEventListener('click', () => { $('episode-menu').hidden = true; });
$('episode-menu').addEventListener('click', event => { if (event.target === $('episode-menu')) $('episode-menu').hidden = true; });
document.querySelectorAll('.nav-button').forEach(button => button.addEventListener('click', () => showView(button.dataset.view)));
$('cover-image').addEventListener('load', event => { event.target.hidden = false; });
$('cover-image').addEventListener('error', event => { event.target.hidden = true; });
[['play', 'play_pause'], ['previous', 'previous'], ['next', 'next'], ['shuffle', 'toggle_shuffle'], ['repeat', 'toggle_repeat']].forEach(([id, action]) => $(id).addEventListener('click', () => command(action)));
$('seek').addEventListener('change', event => command('seek', { position: Number(event.target.value) / 100 * state.duration }));
$('volume').addEventListener('input', event => { setRange(event.target, Number(event.target.value)); $('volume-value').textContent = `${event.target.value}%`; });
$('volume').addEventListener('change', event => command('set_volume', { volume: Number(event.target.value) }));
render();
if (isTauri) {
  $('connection-label').textContent = 'Connexion';
  (async () => {
    try {
      if (!invoke) throw new Error('API de commande Tauri indisponible');
      if (!tauri.event?.listen) throw new Error('API événementielle Tauri indisponible');
      let receivedEvent = false;
      await window.dashboardBridge.listen(event => { receivedEvent = true; state = event.payload; render(); });
      const initialState = await invoke('get_dashboard_state');
      if (!receivedEvent) { state = initialState; render(); }
    } catch (error) { console.error('Connexion audio impossible :', error); window.dashboardLog?.('erreur', `Connexion audio impossible : ${error}`); $('connection-label').textContent = 'Erreur'; }
  })();
}
})();