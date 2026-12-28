// Isolated host/lifecycle smoke test. Never run this inside an existing Pi server process.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { getGlobalDispatcher } from 'undici';
import extension from '../src/index.ts';
import { getProcessManager } from '../src/manager.mjs';

const baseline = getGlobalDispatcher();
function host() {
  const handlers = {}, commands = {};
  const pi = { on(name, handler) { handlers[name] = handler; }, registerCommand(name, command) { commands[name] = command; }, getSettings() { return {}; } };
  extension(pi);
  return { handlers, commands };
}
const a = host(), b = host(), manager = getProcessManager();
const ctx = { hasUI: false };
try {
  await a.handlers.session_start({}, ctx);
  await b.handlers.session_start({}, ctx);
  const deadline = Date.now() + 7000;
  while (manager.status.mode === 'waiting' && Date.now() < deadline) await delay(20);
  assert.ok(['direct', 'proxy', 'external'].includes(manager.status.mode), JSON.stringify(manager.status));
  assert.equal(manager.clients.size, 2);
  assert.ok(a.commands['system-proxy']);
  const pid = manager.watcher?.pid;
  await a.handlers.session_shutdown({}, ctx);
  assert.equal(manager.clients.size, 1);
  assert.equal(manager.watcher?.pid, pid);
  await b.handlers.session_shutdown({}, ctx);
  assert.equal(manager.clients.size, 0);
  assert.equal(getGlobalDispatcher(), baseline);
  console.log(JSON.stringify({ ok: true, twoSessionLifecycle: true, watcherPid: pid, baselineRestored: true }));
} finally { manager.stop(); }
