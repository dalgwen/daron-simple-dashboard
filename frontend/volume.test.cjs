const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const calls = [];
const handlers = {};
const native = async (name, params) => {
  if (name === 'ma_start') return { playerId: 'Lecteur', url: 'http://localhost' };
  if (name !== 'ma_command') return;
  calls.push(params);
  switch (params.command) {
    case 'players/all': return [{ player_id: 'player-1', name: 'Lecteur', volume_level: 40 }];
    case 'player_queues/get_active_queue': return { queue_id: 'queue-1' };
    case 'player_queues/items':
    case 'music/radios/library_items': return [];
    case 'players/cmd/volume_set': return null;
    default: throw new Error('Commande inconnue');
  }
};
const window = { __TAURI__: { core: { invoke: native }, event: { listen: async (name, handler) => { handlers[name] = handler; } } } };
vm.runInNewContext(fs.readFileSync('frontend/bridge.js', 'utf8'), {
  window, document: { getElementById: () => ({}) }, URL, console, setInterval: () => 1
});

(async () => {
  let ready;
  const refreshed = new Promise(resolve => { ready = resolve; });
  await window.dashboardBridge.listen(ready);
  await window.dashboardBridge.invoke('get_dashboard_state');
  handlers['ma://status']({ payload: { state: 'connected' } });
  await refreshed;
  await window.dashboardBridge.invoke('dashboard_command', { action: 'set_volume', payload: { volume: 65 } });
  const call = calls.find(item => item.command === 'players/cmd/volume_set');
  assert.ok(call);
  assert.equal(call.args.player_id, 'player-1');
  assert.equal(call.args.volume_level, 65);
  console.log('Commande de volume : OK');
})().catch(error => { console.error(error); process.exitCode = 1; });