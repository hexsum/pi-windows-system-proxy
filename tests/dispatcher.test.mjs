import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fetch, WebSocket, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { createHash } from 'node:crypto';
import { SystemProxyDispatcher, protectedClient, protectedOrigin } from '../src/dispatcher.mjs';

async function fixture(t, { initialize = true } = {}) {
  const sockets = new Set();
  async function listenSafe(server) {
    // fetch() rejects standard "bad ports" (e.g. 6000/6667/10080), so never bind to an OS-assigned one blindly.
    for (let attempt = 0; attempt < 20; attempt++) {
      const port = 30000 + Math.floor(Math.random() * 20000);
      try {
        await new Promise((resolve, reject) => {
          const onError = error => { server.off('listening', onListening); reject(error); };
          const onListening = () => { server.off('error', onError); resolve(); };
          server.once('error', onError); server.once('listening', onListening);
          server.listen(port, '127.0.0.1');
        });
        return;
      } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error;
      }
    }
    throw new Error('Could not bind a local test port');
  }
  const origin = http.createServer((req, res) => {
    if (req.url === '/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      setTimeout(() => res.end('data: last\n\n'), 100);
    } else res.end('origin-ok');
  });
  origin.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    socket.on('data', data => { if ((data[0] & 15) === 8) socket.end(Buffer.from([0x88, 0])); });
  });
  const proxy = http.createServer((_req, res) => { res.writeHead(500); res.end('CONNECT expected'); });
  let connections = 0;
  for (const server of [origin, proxy]) {
    server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
    await listenSafe(server);
  }
  proxy.on('connect', (_req, downstream, head) => {
    connections++;
    const upstream = net.connect(origin.address().port, '127.0.0.1', () => {
      downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(downstream); downstream.pipe(upstream);
    });
    sockets.add(upstream); upstream.on('close', () => sockets.delete(upstream));
    upstream.on('error', () => downstream.destroy());
    downstream.on('error', () => upstream.destroy());
    downstream.on('close', () => upstream.destroy());
  });
  const router = new SystemProxyDispatcher({ timeoutMs: 2000 });
  const policy = { mode: 'proxy', http: `http://127.0.0.1:${proxy.address().port}/`, https: `http://127.0.0.1:${proxy.address().port}/`, bypass: '<local>;127.*' };
  if (initialize) router.update(policy);
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await router.destroy();
    await Promise.all([origin, proxy].map(server => new Promise(resolve => server.close(resolve))));
  });
  return { router, policy, origin, proxy, get connections() { return connections; } };
}

test('a request issued immediately after loading waits for initial proxy state', { timeout: 10000 }, async t => {
  const f = await fixture(t, { initialize: false });
  let settled = false;
  const pending = fetch('http://remote.invalid/startup', { dispatcher: f.router }).then(response => { settled = true; return response; });
  await delay(30);
  assert.equal(settled, false); assert.equal(f.connections, 0);
  f.router.update(f.policy);
  assert.equal(await (await pending).text(), 'origin-ok'); assert.equal(f.connections, 1);
});
test('initialization failure rejects queued requests with the actual error', { timeout: 10000 }, async t => {
  const f = await fixture(t, { initialize: false });
  const pending = assert.rejects(fetch('http://remote.invalid/', { dispatcher: f.router }), error => error.cause?.message.includes('watcher initialization failed'));
  await delay(10); f.router.update({ mode: 'error', error: 'watcher initialization failed' });
  await pending; assert.equal(f.connections, 0);
});
test('initialization queue has a fixed bound and releases failures on shutdown', async () => {
  const router = new SystemProxyDispatcher(); let errors = 0;
  for (let i = 0; i < 129; i++) router.dispatch({ origin: 'http://remote.invalid' }, { onResponseError() { errors++; } });
  assert.equal(router.pending.length, 128); assert.equal(errors, 1);
  await router.close(); await delay(0); assert.equal(errors, 129);
});
test('cancellation before initial proxy state remains safe', { timeout: 10000 }, async t => {
  const f = await fixture(t, { initialize: false }), controller = new AbortController();
  const pending = assert.rejects(fetch('http://remote.invalid/', { dispatcher: f.router, signal: controller.signal }));
  controller.abort(); await pending;
  f.router.update(f.policy); await delay(20);
  assert.equal(f.connections, 0);
});
test('CONNECT proxy path works while loopback bypasses it', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  assert.equal(await (await fetch('http://remote.invalid/test', { dispatcher: f.router })).text(), 'origin-ok');
  assert.equal(f.connections, 1);
  assert.equal(await (await fetch(`http://127.0.0.1:${f.origin.address().port}/`, { dispatcher: f.router })).text(), 'origin-ok');
  assert.equal(f.connections, 1);
});
test('settings change drains an in-flight stream without aborting it', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const response = await fetch('http://remote.invalid/stream', { dispatcher: f.router });
  f.router.update({ mode: 'direct', bypass: '' });
  assert.equal(await response.text(), 'data: first\n\ndata: last\n\n');
  assert.equal(f.connections, 1);
});
test('invalid state blocks non-loopback instead of silently falling back', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  f.router.update({ mode: 'error', error: 'test failure' });
  await assert.rejects(fetch('http://remote.invalid/', { dispatcher: f.router }), error => error.cause?.message.includes('test failure'));
  assert.equal(f.connections, 0);
  assert.equal(await (await fetch(`http://127.0.0.1:${f.origin.address().port}/`, { dispatcher: f.router })).text(), 'origin-ok');
});
test('global dispatcher affects bundled Node fetch without patching global fetch', { timeout: 10000 }, async t => {
  const f = await fixture(t), baseline = getGlobalDispatcher(), originalFetch = globalThis.fetch;
  try {
    setGlobalDispatcher(f.router);
    assert.equal(await (await globalThis.fetch('http://remote.invalid/')).text(), 'origin-ok');
    assert.equal(globalThis.fetch, originalFetch);
  } finally { setGlobalDispatcher(baseline); }
});
test('new undici WebSocket can use the proxy dispatcher', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const ws = new WebSocket('ws://remote.invalid/socket', { dispatcher: f.router });
  await once(ws, 'open');
  assert.equal(f.connections, 1);
  ws.close(); await once(ws, 'close');
});
test('internal Client and Pool have error listeners', async () => {
  const client = protectedClient('http://127.0.0.1:1', {});
  const pool = protectedOrigin('http://127.0.0.1:1', {});
  assert.doesNotThrow(() => client.emit('error', new Error('simulated internal error')));
  assert.doesNotThrow(() => pool.emit('error', new Error('simulated internal error')));
  await Promise.all([client.destroy(), pool.destroy()]);
});
test('aborting a streaming response reports request error without crashing the process', { timeout: 10000 }, async t => {
  const f = await fixture(t), controller = new AbortController();
  const response = await fetch('http://remote.invalid/stream', { dispatcher: f.router, signal: controller.signal });
  controller.abort();
  await assert.rejects(response.text());
});
test('proxy failure does not retry the target directly', { timeout: 10000 }, async t => {
  const f = await fixture(t);
  const temporary = net.createServer(); temporary.listen(0, '127.0.0.1'); await once(temporary, 'listening');
  const port = temporary.address().port; await new Promise(resolve => temporary.close(resolve));
  f.router.update({ ...f.policy, http: `http://127.0.0.1:${port}/`, https: `http://127.0.0.1:${port}/` });
  await assert.rejects(fetch('http://remote.invalid/', { dispatcher: f.router }));
  assert.equal(f.connections, 0);
});
