// Deterministic isolated host/lifecycle smoke test. Never run this inside an existing Pi server process.
import assert from 'node:assert/strict';
import extension from '../src/index.ts';
import { ProxyManager } from '../src/manager.mjs';

const baseline = { baseline: true };
let currentDispatcher = baseline;
let callbacks;
let watcherStopped = false;
let closed = false;
const manager = new ProxyManager({
  env: {},
  platform: 'win32',
  getDispatcher: () => currentDispatcher,
  setDispatcher: dispatcher => { currentDispatcher = dispatcher; },
  makeDispatcher: () => ({
    state: { mode: 'waiting' },
    update(policy) { this.state = policy; },
    async close() { closed = true; },
  }),
  watch: options => {
    callbacks = options;
    return { pid: 12345, stop() { watcherStopped = true; } };
  },
});

function host() {
  const handlers = {}, commands = {};
  const pi = {
    on(name, handler) { handlers[name] = handler; },
    registerCommand(name, command) { commands[name] = command; },
    getSettings() { return {}; },
  };
  extension(pi, manager);
  return { handlers, commands };
}

const a = host(), b = host();
const ctx = { hasUI: false };
try {
  const startA = a.handlers.session_start({}, ctx);
  const startB = b.handlers.session_start({}, ctx);
  assert.equal(manager.clients.size, 2);
  callbacks.onSnapshot({
    proxyEnable: false, proxyServer: '', proxyOverride: '',
    autoConfigUrl: '', autoDetect: false, connectionFlags: 1,
  });
  await Promise.all([startA, startB]);
  assert.equal(manager.status.mode, 'direct', JSON.stringify(manager.status));
  assert.ok(a.commands['system-proxy']);
  assert.equal(currentDispatcher, manager.router);
  await a.handlers.session_shutdown({}, ctx);
  assert.equal(manager.clients.size, 1);
  assert.equal(watcherStopped, false);
  await b.handlers.session_shutdown({}, ctx);
  assert.equal(manager.clients.size, 0);
  assert.equal(watcherStopped, true);
  assert.equal(currentDispatcher, baseline);
  console.log(JSON.stringify({
    ok: true, twoSessionLifecycle: true, deterministicWatcher: true,
    baselineRestored: true, routerClosed: closed,
  }));
} finally {
  manager.stop();
}
