// Read-only test against the actual Windows proxy key. Does not modify networking or dispatchers.
import assert from 'node:assert/strict';
import { watchWindowsProxy } from '../src/watcher.mjs';
import { parseSnapshot } from '../src/policy.mjs';

let watcher;
try {
  const snapshot = await new Promise((resolve, reject) => {
    watcher = watchWindowsProxy({ onSnapshot: resolve, onError: reject });
  });
  assert.equal(typeof snapshot.proxyEnable, 'boolean');
  assert.equal(typeof snapshot.proxyServer, 'string');
  try {
    const policy = parseSnapshot(snapshot);
    console.log(JSON.stringify({ ok: true, helperPid: watcher.pid, proxyMode: policy.mode, autoDetect: snapshot.autoDetect, connectionFlags: snapshot.connectionFlags }));
  } catch (error) {
    console.log(JSON.stringify({ ok: true, helperPid: watcher.pid, unsupportedSystemConfiguration: error.message }));
  }
} finally { watcher?.stop(); }
