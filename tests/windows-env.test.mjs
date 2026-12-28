import test from 'node:test';
import assert from 'node:assert/strict';
import { ProxyManager } from '../src/manager.mjs';

function windowsEnv() {
  const values = {};
  return new Proxy(values, {
    get: (target, key) => target[String(key).toUpperCase()],
    set: (target, key, value) => { target[String(key).toUpperCase()] = value; return true; },
    deleteProperty: (target, key) => delete target[String(key).toUpperCase()],
  });
}
const snapshot = overrides => ({ proxyEnable: true, proxyServer: '127.0.0.1:10808', proxyOverride: '<local>;localhost;127.*', autoConfigUrl: '', autoDetect: false, connectionFlags: 3, ...overrides });
function setup(env = windowsEnv()) {
  let dispatcher = {}, events;
  const manager = new ProxyManager({ env, platform: 'win32', getDispatcher: () => dispatcher,
    setDispatcher: value => { dispatcher = value; }, makeDispatcher: () => ({ update() {}, async close() {} }),
    watch: value => { events = value; return { stop() {} }; } });
  return { env, manager, get events() { return events; } };
}

test('Windows case aliases support proxy A -> B -> bypass change -> direct -> A', () => {
  const h = setup(); h.manager.acquire({}, () => {});
  for (const config of [snapshot(), snapshot({ proxyServer: '127.0.0.1:20808' }), snapshot({ proxyServer: '127.0.0.1:20808', proxyOverride: 'localhost' })]) {
    h.events.onSnapshot(config);
    assert.equal(h.manager.status.mode, 'proxy');
    assert.equal(h.env.http_proxy, `http://${config.proxyServer}/`);
  }
  h.events.onSnapshot(snapshot({ proxyEnable: false, connectionFlags: 1 }));
  assert.equal(h.env.HTTP_PROXY, undefined);
  h.events.onSnapshot(snapshot()); assert.equal(h.manager.status.mode, 'proxy');
  h.manager.stop(); assert.deepEqual(Object.keys(h.env), []);
});
test('external environment change while direct is not overwritten at next proxy event', () => {
  const h = setup(); h.manager.acquire({}, () => {});
  h.events.onSnapshot(snapshot({ proxyEnable: false, connectionFlags: 1 }));
  h.env.https_proxy = 'http://external.test/';
  h.events.onSnapshot(snapshot());
  assert.equal(h.manager.status.mode, 'error');
  assert.equal(h.env.HTTP_PROXY, undefined); // All fields validated before any write.
  assert.equal(h.env.HTTPS_PROXY, 'http://external.test/'); h.manager.stop();
});
test('new session explicit proxy yields the process manager', () => {
  const h = setup(); h.manager.acquire({}, () => {}); h.events.onSnapshot(snapshot());
  h.manager.acquire({}, () => {}, { httpProxy: 'http://explicit.test/' });
  assert.equal(h.manager.status.mode, 'external'); assert.equal(h.env.HTTP_PROXY, undefined);
  h.manager.setEnabled(true); assert.equal(h.manager.status.mode, 'external');
});
test('off remains off across last-session close and new session in the same process', () => {
  const h = setup(), a = {}, b = {};
  h.manager.acquire(a, () => {}); h.manager.setEnabled(false); h.manager.release(a);
  h.manager.acquire(b, () => {}); assert.equal(h.manager.status.mode, 'off');
  assert.equal(h.manager.watcher, null); h.manager.release(b);
});
test('reload handoff retains router through zero-reference gap', () => {
  const h = setup(), a = {}, b = {};
  h.manager.acquire(a, () => {}); h.events.onSnapshot(snapshot());
  const router = h.manager.router, watcher = h.manager.watcher;
  h.manager.release(a, { handoff: true });
  assert.equal(h.manager.router, router); assert.equal(h.env.HTTP_PROXY, 'http://127.0.0.1:10808/');
  h.manager.acquire(b, () => {});
  assert.equal(h.manager.router, router); assert.equal(h.manager.watcher, watcher); h.manager.release(b);
});
test('real Windows process.env aliases support repeated proxy transitions', { skip: process.platform !== 'win32' }, () => {
  // Node's test-file subprocess is isolated from the running Pi backend. Restore its environment in finally.
  const keys = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  let h;
  try {
    for (const key of keys) delete process.env[key];
    h = setup(process.env); h.manager.acquire({}, () => {});
    h.events.onSnapshot(snapshot());
    assert.equal(process.env.http_proxy, 'http://127.0.0.1:10808/');
    h.events.onSnapshot(snapshot({ proxyServer: '127.0.0.1:20808' }));
    assert.equal(h.manager.status.mode, 'proxy');
    assert.equal(process.env.HTTP_PROXY, 'http://127.0.0.1:20808/');
    h.events.onSnapshot(snapshot({ proxyEnable: false, connectionFlags: 1 }));
    assert.equal(process.env.http_proxy, undefined);
  } finally {
    h?.manager.stop();
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
});
