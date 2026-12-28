import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PiWebProxyManager, detectPiWebApi } from '../src/piweb.mjs';

const snapshot = overrides => ({ proxyEnable: true, proxyServer: '127.0.0.1:10808', proxyOverride: '<local>;localhost;127.*', autoConfigUrl: '', autoDetect: false, connectionFlags: 3, ...overrides });
async function waitFor(predicate, timeout = 2000) {
  const end = Date.now() + timeout;
  while (!predicate()) { if (Date.now() > end) throw new Error('waitFor timeout'); await new Promise(r => setTimeout(r, 5)); }
}
async function fakePiWeb(initial = '') {
  let setting = initial;
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      requests.push({ method: req.method, body: body ? JSON.parse(body) : undefined });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url === '/api/http-proxy') {
        const address = setting ? `${new URL(setting).protocol}//${new URL(setting).host}` : null;
        res.end(JSON.stringify({ enabled: Boolean(setting), displayAddress: address, sources: { http: setting ? 'settings' : 'direct', https: setting ? 'settings' : 'direct' } }));
      } else if (req.method === 'PUT' && req.url === '/api/http-proxy') {
        const data = JSON.parse(body);
        if (data.enabled) setting = data.httpProxy; else setting = '';
        const address = setting ? `${new URL(setting).protocol}//${new URL(setting).host}` : null;
        res.end(JSON.stringify({ enabled: Boolean(setting), displayAddress: address, sources: { http: setting ? 'settings' : 'direct', https: setting ? 'settings' : 'direct' } }));
      } else { res.statusCode = 404; res.end(JSON.stringify({ error: 'not found' })); }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, get setting() { return setting; }, set setting(v) { setting = v; }, requests, close: () => new Promise(resolve => server.close(resolve)) };
}
function setup(baseUrl, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-proxy-web-test-'));
  const env = {};
  let callbacks, stopped = 0;
  const manager = new PiWebProxyManager({
    baseUrl, env, platform: 'win32', stateFile: join(dir, 'state.json'),
    watch(options) { callbacks = options; return { pid: 1234, stop() { stopped++; } }; },
    ...extra,
  });
  return { manager, env, dir, get callbacks() { return callbacks; }, get stopped() { return stopped; },
    cleanup() { rmSync(dir, { recursive: true, force: true }); } };
}

test('Pi Web detection requires a Pi Web process and valid port', () => {
  assert.equal(detectPiWebApi(['node.exe', 'foo.js'], {}), null);
  assert.deepEqual(detectPiWebApi(['node.exe', 'next-server.js', 'start', '-p', '30141', '-H', '0.0.0.0'], {}), { baseUrl: 'http://127.0.0.1:30141', port: 30141 });
  assert.deepEqual(detectPiWebApi(['node.exe', 'other.js'], { PI_WEB_LAUNCHER_IPC: '1', PI_WEB_HOSTNAME: '127.0.0.1', PORT: '4321' }), { baseUrl: 'http://127.0.0.1:4321', port: 4321 });
  assert.equal(detectPiWebApi(['node.exe', 'next-server.js', '-p', 'bad'], {}), null);
});

test('Pi Web mode sets its native setting, keeps env free of HTTP_PROXY, and restores', async t => {
  const web = await fakePiWeb(); t.after(web.close); const h = setup(web.baseUrl); t.after(h.cleanup);
  const notify = () => {}, token = {};
  const ready = h.manager.acquire(token, notify);
  await waitFor(() => h.callbacks);
  h.callbacks.onSnapshot(snapshot());
  assert.equal((await ready).mode, 'proxy');
  assert.equal(web.setting, 'http://127.0.0.1:10808/');
  assert.equal(h.env.HTTP_PROXY, undefined);
  assert.equal(h.env.NO_PROXY, 'localhost,127.0.0.1,::1');
  assert.equal(existsSync(join(h.dir, 'state.json')), true);
  assert.deepEqual(JSON.parse(readFileSync(join(h.dir, 'state.json'), 'utf8')), { httpProxy: 'http://127.0.0.1:10808/' });
  h.callbacks.onSnapshot(snapshot({ proxyEnable: false, connectionFlags: 1, proxyServer: '' }));
  await waitFor(() => h.manager.status.mode === 'direct');
  assert.equal(web.setting, '');
  assert.equal(h.env.NO_PROXY, undefined);
  assert.equal(existsSync(join(h.dir, 'state.json')), false);
  h.manager.release(token);
  await waitFor(() => h.manager.status.mode === 'off');
});

test('existing manual Pi Web setting or explicit env yields without overwriting', async t => {
  const web = await fakePiWeb('http://127.0.0.1:7890/'); t.after(web.close); const h = setup(web.baseUrl); t.after(h.cleanup);
  const status = await h.manager.acquire({}, () => {});
  assert.equal(status.mode, 'external'); assert.equal(web.setting, 'http://127.0.0.1:7890/'); assert.equal(h.callbacks, undefined);
  const web2 = await fakePiWeb(); t.after(web2.close); const h2 = setup(web2.baseUrl, { env: { HTTP_PROXY: 'http://127.0.0.1:9999/' } }); t.after(h2.cleanup);
  const status2 = await h2.manager.acquire({}, () => {});
  assert.equal(status2.mode, 'external'); assert.equal(web2.requests.length, 0);
});

test('saved plugin state recovers ownership after restart', async t => {
  const web = await fakePiWeb('http://127.0.0.1:10808/'); t.after(web.close); const h = setup(web.baseUrl); t.after(h.cleanup);
  // pre-seed state file as plugin-owned
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(h.dir, 'state.json'), JSON.stringify({ httpProxy: 'http://127.0.0.1:10808/' }));
  const ready = h.manager.acquire({}, () => {});
  await waitFor(() => h.callbacks);
  h.callbacks.onSnapshot(snapshot());
  assert.equal((await ready).mode, 'proxy');
  assert.equal(h.manager.owned, true);
  h.callbacks.onSnapshot(snapshot({ proxyEnable: false, connectionFlags: 1, proxyServer: '' }));
  await waitFor(() => h.manager.status.mode === 'direct');
  assert.equal(web.setting, '');
  h.manager.stop();
});

test('external change of Pi Web setting is not clobbered', async t => {
  const web = await fakePiWeb(); t.after(web.close); const h = setup(web.baseUrl); t.after(h.cleanup);
  const ready = h.manager.acquire({}, () => {});
  await waitFor(() => h.callbacks);
  h.callbacks.onSnapshot(snapshot()); await ready;
  web.setting = 'http://127.0.0.1:7890/';
  h.callbacks.onSnapshot(snapshot({ proxyEnable: false, connectionFlags: 1, proxyServer: '' }));
  await waitFor(() => h.manager.status.mode === 'external');
  assert.equal(web.setting, 'http://127.0.0.1:7890/');
  await h.manager.stop();
  assert.equal(web.setting, 'http://127.0.0.1:7890/');
});

test('unsupported Windows config disables plugin-owned setting and reports error', async t => {
  const web = await fakePiWeb(); t.after(web.close); const h = setup(web.baseUrl); t.after(h.cleanup);
  const ready = h.manager.acquire({}, () => {});
  await waitFor(() => h.callbacks);
  h.callbacks.onSnapshot(snapshot()); await ready;
  h.callbacks.onSnapshot(snapshot({ autoDetect: true }));
  await waitFor(() => h.manager.status.mode === 'error');
  assert.equal(web.setting, '');
});

test('release final restores native Pi Web setting', async t => {
  const web = await fakePiWeb(); t.after(web.close); const h = setup(web.baseUrl); t.after(h.cleanup);
  const token = {};
  const ready = h.manager.acquire(token, () => {});
  await waitFor(() => h.callbacks);
  h.callbacks.onSnapshot(snapshot()); await ready;
  assert.equal(web.setting, 'http://127.0.0.1:10808/');
  h.manager.release(token);
  await waitFor(() => web.setting === '');
  assert.equal(h.manager.status.mode, 'off');
});
