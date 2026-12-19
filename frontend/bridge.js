(() => {
  const tauri = window.__TAURI__;
  if (!tauri) return;
  const native = tauri.core.invoke;
  let config, playerId, queue, snapshot;
  let updating = false, refreshPending = false, connected = false, timer, startPromise;
  let connectionVersion = 0;
  let listener = () => {};
  const empty = { playing: false, shuffle: false, repeat: false, position: 0, duration: 0, volume: 0, track: null, queue: [], radios: [], activeRadioId: null };
  snapshot = { ...empty };
  const log = (level, message) => { Promise.resolve().then(() => native('frontend_log', { level, message })).catch(() => {}); };
  const call = async (command, args = {}) => {
    try { return await native('ma_command', { command, args }); }
    catch (_) { log('error', `Échec de la commande Music Assistant : ${command}`); throw new Error('Commande Music Assistant impossible'); }
  };
  const text = value => typeof value === 'string' ? value : '';
  const itemName = item => text(item?.name) || text(item?.media_item?.name);
  const artist = item => text(item?.media_item?.artists?.map(a => a.name).join(', ')) || text(item?.artist);
  function imageUrl(item) {
    const image = item?.image || item?.metadata?.images?.[0] || item?.media_item?.image || item?.media_item?.metadata?.images?.[0];
    if (!image) return '';
    if (typeof image === 'string') return image.startsWith('http') ? image : '';
    if (image.path?.startsWith('http')) return image.path;
    if (!image.path || !image.provider) return '';
    const base = new URL(config.url);
    if (base.protocol === 'wss:') base.protocol = 'https:';
    else if (base.protocol === 'ws:') base.protocol = 'http:';
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    const url = new URL('imageproxy', base);
    url.searchParams.set('path', image.path);
    url.searchParams.set('provider', image.provider);
    return url.toString();
  }
  async function getPodcasts() {
    if (!config) throw new Error('Music Assistant non initialisé');
    const podcasts = [];
    let page;
    do {
      page = await call('music/podcasts/library_items', { limit: 500, offset: podcasts.length });
      podcasts.push(...page);
    } while (page.length === 500);
    return podcasts.map(item => ({ id: String(item.item_id), name: text(item.name), description: text(item.metadata?.description), image: imageUrl(item) }));
  }
  async function getPodcastEpisodes(id) {
    if (!config) throw new Error('Music Assistant non initialisé');
    if (typeof id !== 'string' || !id) throw new Error('Identifiant de podcast invalide');
    const episodes = await call('music/podcasts/podcast_episodes', { item_id: id, provider_instance_id_or_domain: 'library' });
    return episodes.map(item => ({ id: text(item.uri), name: text(item.name), description: text(item.metadata?.description), image: imageUrl(item), duration: item.duration || 0 }));
  }
  async function refresh() {
    if (!config || !connected) return;
    if (updating) { refreshPending = true; return; }
    updating = true;
    const version = connectionVersion;
    try {
      const players = await call('players/all');
      const hasConfiguredPlayer = typeof config.playerId === 'string' && config.playerId.trim() !== '';
      const player = hasConfiguredPlayer
        ? players.find(p => p.player_id === config.playerId || p.name === config.playerId || p.display_name === config.playerId)
        : players[0];
      if (!player) {
        log('error', 'Lecteur Music Assistant configuré introuvable.');
        throw new Error('Lecteur configuré introuvable');
      }
      const activeQueue = await call('player_queues/get_active_queue', { player_id: player.player_id });
      if (!activeQueue) {
        log('error', 'File active Music Assistant introuvable.');
        throw new Error('File du lecteur introuvable');
      }
      const [items, radios] = await Promise.all([
        call('player_queues/items', { queue_id: activeQueue.queue_id, limit: 500, offset: 0 }),
        call('music/radios/library_items', { limit: 500, offset: 0 })
      ]);
      if (version !== connectionVersion || !connected) return;
      playerId = player.player_id;
      queue = activeQueue;
      const current = queue.current_item || {};
      const media = current.media_item || {};
      snapshot = {
        playing: queue.state === 'playing', shuffle: Boolean(queue.shuffle_enabled), repeat: queue.repeat_mode !== 'off' && Boolean(queue.repeat_mode),
        position: queue.elapsed_time || 0, duration: current.duration || 0, volume: player.volume_level || 0,
        track: { title: itemName(current), artist: artist(current), album: text(media.album?.name), kind: media.media_type === 'radio' ? 'RADIO EN DIRECT' : 'EN LECTURE', image: imageUrl(current) },
        queue: items.slice((queue.current_index ?? -1) + 1).map(item => ({ id: item.queue_item_id, title: itemName(item), artist: artist(item), duration: item.duration })),
        radios: radios.map(r => ({ id: r.uri || `library://radio/${r.item_id}`, name: r.name, description: r.metadata?.description || '', image: imageUrl(r) })),
        activeRadioId: media.uri || null
      };
      listener({ payload: snapshot });
      document.getElementById('connection-label').textContent = 'Connecté';
    } catch (error) {
      if (version !== connectionVersion || !connected) return;
      playerId = undefined; queue = undefined;
      log('error', 'Actualisation Music Assistant impossible (lecteur, file ou bibliothèque).');
      console.error('Actualisation Music Assistant impossible.');
      document.getElementById('connection-label').textContent = 'Erreur';
    } finally {
      updating = false;
      if (refreshPending) { refreshPending = false; void refresh(); }
    }
  }
  async function execute(action, payload) {
    if (!queue || !playerId) throw new Error('Lecteur indisponible');
    const q = { queue_id: queue.queue_id };
    let command, args = q;
    switch (action) {
      case 'play_pause': command = 'player_queues/play_pause'; break;
      case 'previous': command = 'player_queues/previous'; break;
      case 'next': command = 'player_queues/next'; break;
      case 'seek': command = 'player_queues/seek'; args = { ...q, position: Math.floor(payload.position) }; break;
      case 'set_volume': command = 'players/cmd/volume_set'; args = { player_id: playerId, volume_level: payload.volume }; break;
      case 'toggle_shuffle': command = 'player_queues/shuffle'; args = { ...q, shuffle_enabled: !snapshot.shuffle }; break;
      case 'toggle_repeat': command = 'player_queues/repeat'; args = { ...q, repeat_mode: snapshot.repeat ? 'off' : 'all' }; break;
      case 'play_queue_item': command = 'player_queues/play_index'; args = { ...q, index: payload.id }; break;
      case 'play_radio': command = 'player_queues/play_media'; args = { ...q, media: payload.id, option: 'replace' }; break;
      case 'play_episode':
      case 'append_episode':
      case 'next_episode':
      case 'play_podcast':
        if (typeof payload?.id !== 'string' || !payload.id) throw new Error('Identifiant de média invalide');
        command = 'player_queues/play_media';
        args = { ...q, media: action === 'play_podcast' ? `library://podcast/${payload.id}` : payload.id, option: 'replace' };
        if (action === 'append_episode') args.option = 'add';
        if (action === 'next_episode') args.option = 'next';
        break;
      default: throw new Error('Commande inconnue');
    }
    await call(command, args);
    await refresh();
  }
  window.dashboardBridge = {
    async listen(callback) {
      listener = callback;
      try {
        await tauri.event.listen('ma://event', () => { void refresh(); });
        await tauri.event.listen('ma://status', event => {
          const wasConnected = connected;
          connected = event.payload.state === 'connected';
          if (connected !== wasConnected) connectionVersion++;
          if (connected) void refresh();
          else {
            playerId = undefined; queue = undefined;
            document.getElementById('connection-label').textContent = 'Connexion';
            if (event.payload.state === 'reconnecting') log('warn', 'Music Assistant : reconnexion en cours.');
          }
        });
      } catch (_) {
        log('error', 'Impossible de suivre les événements Music Assistant.');
        throw new Error('Événements Music Assistant indisponibles');
      }
    },
    async invoke(command, params) {
      if (command === 'get_podcasts') return getPodcasts();
      if (command === 'get_podcast_episodes') return getPodcastEpisodes(params?.id);
      if (command === 'dashboard_command') {
        try { return await execute(params.action, params.payload); }
        catch (_) { log('error', 'Commande du tableau de bord impossible.'); throw new Error('Commande audio impossible'); }
      }
      if (command !== 'get_dashboard_state') throw new Error('Commande inconnue');
      if (!startPromise) startPromise = (async () => {
        try {
          config = await native('ma_start');
          if (connected) void refresh();
          if (!timer) timer = setInterval(refresh, 5000);
        } catch (_) {
          log('error', 'Initialisation Music Assistant impossible.');
          startPromise = undefined;
          throw new Error('Initialisation Music Assistant impossible');
        }
      })();
      await startPromise;
      return snapshot;
    }
  };
})();