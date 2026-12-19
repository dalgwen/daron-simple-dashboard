const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const players = [
  { player_id: 'player-1', name: 'Premier lecteur', volume_level: 35 },
  { player_id: 'player-2', name: 'Deuxième lecteur', volume_level: 60 }
];

function createBridge(playerId, initialPlayers = players) {
  const calls = [];
  const handlers = {};
  const connectionLabel = { textContent: '' };
  let currentPlayers = initialPlayers;
  let refresh;
  const native = async (name, params) => {
    if (name === 'ma_start') {
      const config = { url: 'http://localhost' };
      if (playerId !== undefined) config.playerId = playerId;
      return config;
    }
    if (name !== 'ma_command') return;
    calls.push(params);
    switch (params.command) {
      case 'players/all': return currentPlayers;
      case 'player_queues/get_active_queue': return { queue_id: `queue-${params.args.player_id}` };
      case 'player_queues/items':
      case 'music/radios/library_items': return [];
      case 'players/cmd/volume_set': return null;
      default: throw new Error(`Commande inconnue : ${params.command}`);
    }
  };
  const window = {
    __TAURI__: {
      core: { invoke: native },
      event: { listen: async (name, handler) => { handlers[name] = handler; } }
    }
  };
  vm.runInNewContext(fs.readFileSync('frontend/bridge.js', 'utf8'), {
    window,
    document: { getElementById: () => connectionLabel },
    URL,
    console,
    setInterval: callback => { refresh = callback; return 1; }
  });
  return {
    bridge: window.dashboardBridge,
    calls,
    connectionLabel,
    handlers,
    refresh: () => refresh(),
    setPlayers: value => { currentPlayers = value; }
  };
}

async function connect(harness) {
  let notifyRefresh;
  const refreshed = new Promise(resolve => { notifyRefresh = resolve; });
  await harness.bridge.listen(notifyRefresh);
  await harness.bridge.invoke('get_dashboard_state');
  harness.handlers['ma://status']({ payload: { state: 'connected' } });
  return refreshed;
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const waitForRefresh = refreshed => new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error('Actualisation du lecteur expirée')), 1000);
  refreshed.then(value => { clearTimeout(timeout); resolve(value); }, reject);
});

(async () => {
  for (const playerId of [undefined, null, '', '   ']) {
    const harness = createBridge(playerId);
    const refreshed = connect(harness);
    await waitForRefresh(refreshed);
    const queueCall = harness.calls.find(({ command }) => command === 'player_queues/get_active_queue');
    assert.equal(queueCall.args.player_id, 'player-1');
    await harness.bridge.invoke('dashboard_command', { action: 'set_volume', payload: { volume: 45 } });
    const volumeCall = harness.calls.find(({ command }) => command === 'players/cmd/volume_set');
    assert.equal(volumeCall.args.player_id, 'player-1');
  }

  for (const playerId of ['player-2', 'Deuxième lecteur']) {
    const harness = createBridge(playerId);
    const refreshed = connect(harness);
    await waitForRefresh(refreshed);
    const queueCall = harness.calls.find(({ command }) => command === 'player_queues/get_active_queue');
    assert.equal(queueCall.args.player_id, 'player-2');
  }

  const missing = createBridge('introuvable');
  const missingRefresh = connect(missing);
  await flush();
  assert.equal(missing.connectionLabel.textContent, 'Erreur');
  assert.equal(missing.calls.some(({ command }) => command === 'player_queues/get_active_queue'), false);

  const retry = createBridge(null, []);
  const retryRefresh = connect(retry);
  await flush();
  assert.equal(retry.connectionLabel.textContent, 'Erreur');
  retry.setPlayers(players);
  await retry.refresh();
  await waitForRefresh(retryRefresh);
  const retryQueueCall = retry.calls.find(({ command }) => command === 'player_queues/get_active_queue');
  assert.equal(retryQueueCall.args.player_id, 'player-1');
  console.log('Sélection du lecteur Music Assistant : OK');
})().catch(error => { console.error(error); process.exitCode = 1; });