const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Element {
  constructor() { this.children = []; this.events = {}; this.dataset = {}; this.style = { setProperty() {} }; this.classList = { toggle() {} }; }
  addEventListener(name, callback) { this.events[name] = callback; }
  setAttribute() {}
  removeAttribute() {}
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  fire(name, event = {}) { return this.events[name]?.({ target: this, ...event }); }
}
const elements = new Map();
const get = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
const nav = ['player', 'radio', 'podcast'].map(view => { const element = new Element(); element.dataset.view = view; return element; });
const calls = [];
const bridge = {
  listen: async () => {},
  invoke: async (name, args) => {
    calls.push([name, args]);
    if (name === 'get_dashboard_state') return { queue: [], radios: [] };
    if (name === 'get_podcasts') return [{ id: 'podcast', name: 'Série', description: 'Description' }];
    if (name === 'get_podcast_episodes') return [{ id: 'episode', name: 'Épisode', duration: 60 }];
  }
};
let timer;
const context = {
  window: { __TAURI__: { event: { listen() {} } }, dashboardBridge: bridge },
  document: { getElementById: get, createElement: () => new Element(), querySelectorAll: selector => selector === '.nav-button' ? nav : [] },
  setTimeout: callback => { timer = callback; return 1; }, clearTimeout: () => { timer = null; },
  console, structuredClone, Math
};
vm.runInNewContext(fs.readFileSync('frontend/app.js', 'utf8'), context);
const flush = () => new Promise(resolve => setImmediate(resolve));

(async () => {
  await flush();
  nav[2].fire('click'); await flush();
  get('podcast-grid').children[0].fire('click'); await flush();
  assert.equal(get('podcast-description').textContent, 'Description');
  const episode = get('podcast-episodes').children[0];
  episode.fire('pointerdown', { button: 0, clientX: 0, clientY: 0 });
  timer(); episode.fire('pointerup'); await episode.fire('click');
  assert.equal(get('episode-menu').hidden, false);
  assert.equal(calls.filter(([name]) => name === 'dashboard_command').length, 0);
  await get('episode-next').fire('click');
  assert.equal(calls.at(-1)[1].action, 'next_episode');
  episode.fire('pointerdown', { button: 0, clientX: 0, clientY: 0 }); timer();
  await get('episode-append').fire('click');
  assert.equal(calls.at(-1)[1].action, 'append_episode');
  episode.fire('pointerdown', { button: 0, clientX: 0, clientY: 0 }); episode.fire('pointerup'); await episode.fire('click');
  assert.equal(calls.at(-1)[1].action, 'play_episode');
  nav[2].fire('click'); await flush(); get('podcast-grid').children[0].fire('click'); await flush();
  await get('podcast-play-all').fire('click');
  assert.equal(calls.at(-1)[1].action, 'play_podcast');
  console.log('Gestes et commandes podcast : OK');
})().catch(error => { console.error(error); process.exitCode = 1; });