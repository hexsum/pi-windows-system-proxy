import test from 'node:test';
import assert from 'node:assert/strict';
import { ProxyManager } from '../src/manager.mjs';
import { fetch } from 'undici';
import { setTimeout as delay } from 'node:timers/promises';

const snapshot = overrides => ({ proxyEnable: true, proxyServer: '127.0.0.1:10808', proxyOverride: '<local>;localhost;127.*', autoConfigUrl: '', autoDetect: false, connectionFlags: 3, ...overrides });
function setup(env = {}) {
  const baseline = {};
  let current = baseline, callbacks, starts = 0, stops = 0;
  const manager = new ProxyManager({ env, platform: 'win32', getDispatcher: () => current,
    setDispatcher: d => { current = d; },
    makeDispatcher: () => ({ policies: [], update(p) { this.policies.push(p); }, async close() {} }),
    watch: options => { callbacks = options; starts++; return { pid: 42, stop() { stops++; } }; },
  });
  return { manager, baseline, env, get callbacks() { return callbacks; }, get current() { return current; },
    set current(value) { current = value; }, get starts() { return starts; }, get stops() { return stops; } };
}

test('ownership loss during initialization rejects actual queued requests', { timeout: 3000 }, async () => {
  let current = {}, callbacks;
  const manager = new ProxyManager({ env: {}, platform: 'win32', getDispatcher: () => current,
    setDispatcher: value => { current = value; }, watch: value => { callbacks = value; return { stop() {} }; } });
  const ready = manager.acquire({}, () => {}), router = manager.router;
  const pending = assert.rejects(fetch('http://remote.invalid/', { dispatcher: router }), error => error.cause?.message.includes('ownership changed'));
  await delay(10);
  const wrapper = { dispatch: (options, handler) => router.dispatch(options, handler) }; current = wrapper;
  callbacks.onSnapshot(snapshot()); await pending;
  assert.equal((await ready).mode, 'conflict'); assert.equal(router.pending.length, 0);
  manager.stop(); assert.equal(current, wrapper); await router.destroy();
});
test('stopping a borrowed initializing router does not strand its queue', { timeout: 3000 }, async () => {
  let current = {};
  const manager = new ProxyManager({ env: {}, platform: 'win32', getDispatcher: () => current,
    setDispatcher: value => { current = value; }, watch: () => ({ stop() {} }) });
  manager.acquire({}, () => {}); const router = manager.router;
  const pending = assert.rejects(fetch('http://remote.invalid/', { dispatcher: router }));
  await delay(10); current = { dispatch: (options, handler) => router.dispatch(options, handler) };
  manager.stop(); await pending; assert.equal(router.pending.length, 0); await router.destroy();
});
test('session startup readiness awaits the initial snapshot and is shared', async () => {
  const h = setup(); let ready = false;
  const a = h.manager.acquire({}, () => {}).then(() => { ready = true; });
  const b = h.manager.acquire({}, () => {});
  await Promise.resolve(); assert.equal(ready, false);
  h.callbacks.onSnapshot(snapshot()); await Promise.all([a, b]);
  assert.equal(ready, true); assert.equal(h.starts, 1); h.manager.stop();
});
test('watcher startup error settles readiness instead of hanging startup', async () => {
  const h = setup(); const ready = h.manager.acquire({}, () => {});
  h.callbacks.onError(new Error('startup failed'));
  assert.equal((await ready).mode, 'error'); h.manager.stop();
});
test('multiple sessions share one listener; only final release restores baseline', () => {
  const h = setup(), a = {}, b = {};
  h.manager.acquire(a, () => {}); h.manager.acquire(b, () => {});
  assert.equal(h.starts, 1);
  h.callbacks.onSnapshot(snapshot());
  assert.equal(h.env.HTTP_PROXY, 'http://127.0.0.1:10808/');
  assert.equal(h.manager.status.mode, 'proxy');
  h.manager.release(a); assert.equal(h.stops, 0);
  h.manager.release(b); assert.equal(h.stops, 1);
  assert.equal(h.current, h.baseline); assert.deepEqual(h.env, {});
});
test('unchanged settings do not rebuild agents; disabled proxy restores environment', () => {
  const h = setup({ NO_PROXY: 'original.test' });
  h.manager.acquire({}, () => {});
  h.callbacks.onSnapshot(snapshot()); h.callbacks.onSnapshot(snapshot());
  assert.equal(h.manager.router.policies.length, 1);
  h.callbacks.onSnapshot(snapshot({ proxyEnable: false }));
  assert.equal(h.manager.status.mode, 'direct');
  assert.deepEqual(h.env, { NO_PROXY: 'original.test' });
  h.manager.stop();
});
test('explicit env and configured httpProxy take priority without mutation', () => {
  for (const [env, settings] of [[{ HTTPS_PROXY: 'http://custom.test:80' }, {}], [{ ALL_PROXY: 'socks5://custom.test' }, {}], [{}, { httpProxy: 'http://custom.test' }]]) {
    const h = setup(env), original = { ...env };
    h.manager.acquire({}, () => {}, settings);
    assert.equal(h.starts, 0); assert.equal(h.current, h.baseline);
    assert.equal(h.manager.status.mode, 'external'); assert.deepEqual(h.env, original);
  }
});
test('unsupported state and watcher failure block managed requests, not silent direct fallback', () => {
  const h = setup(); h.manager.acquire({}, () => {});
  h.callbacks.onSnapshot(snapshot({ autoDetect: true }));
  assert.equal(h.manager.status.mode, 'error');
  assert.equal(h.manager.router.policies.at(-1).mode, 'error');
  h.callbacks.onSnapshot(snapshot()); assert.equal(h.manager.status.mode, 'proxy');
  h.callbacks.onError(new Error('helper died')); assert.equal(h.manager.status.mode, 'error');
  h.manager.stop();
});
test('dispatcher ownership conflicts are reported and never clobbered during cleanup', () => {
  const h = setup(); h.manager.acquire({}, () => {});
  const other = {}; h.current = other;
  h.callbacks.onSnapshot(snapshot()); assert.equal(h.manager.status.mode, 'conflict');
  h.manager.stop(); assert.equal(h.current, other);
});
test('late helper callbacks ignored; retry starts exactly one new listener', () => {
  const h = setup(); h.manager.acquire({}, () => {});
  const old = h.callbacks; h.manager.setEnabled(true);
  assert.equal(h.starts, 2); assert.equal(h.stops, 1);
  old.onSnapshot(snapshot()); assert.equal(h.manager.status.mode, 'waiting');
  h.callbacks.onSnapshot(snapshot()); assert.equal(h.manager.status.mode, 'proxy');
  h.manager.stop();
});
test('do not overwrite external changes to environment during cleanup', () => {
  const h = setup(); h.manager.acquire({}, () => {}); h.callbacks.onSnapshot(snapshot());
  h.env.HTTP_PROXY = 'http://new-owner.test/'; h.manager.stop();
  assert.equal(h.env.HTTP_PROXY, 'http://new-owner.test/');
});
test('partial protocol mapping is rejected rather than exported inconsistently', () => {
  const h = setup(); h.manager.acquire({}, () => {});
  h.callbacks.onSnapshot(snapshot({ proxyServer: 'http=127.0.0.1:10808' }));
  assert.equal(h.manager.status.mode, 'error'); h.manager.stop();
});
