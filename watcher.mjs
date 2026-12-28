import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

export function watchWindowsProxy({ onSnapshot, onError, parentPid = process.pid } = {}) {
  const executable = fileURLToPath(new URL('../bin/ProxyWatch.exe', import.meta.url));
  if (!existsSync(executable)) throw new Error('ProxyWatch.exe is missing; run npm run build:native in the package directory');
  const child = spawn(executable, [String(parentPid)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stopped = false;
  let failed = false;
  let stderr = '';
  let pending;
  let debounce;
  const initialTimeout = setTimeout(() => fail(new Error('Windows proxy watcher did not provide its initial state within 5 seconds')), 5000);
  initialTimeout.unref();
  const lines = createInterface({ input: child.stdout });
  const fail = error => {
    if (stopped || failed) return;
    failed = true;
    clearTimeout(initialTimeout);
    clearTimeout(debounce);
    lines.close();
    child.kill();
    onError(error);
  };
  lines.on('line', line => {
    if (stopped || failed) return;
    try {
      if (line.length > 65536) throw new Error('Windows proxy notification exceeded the size limit');
      pending = JSON.parse(line);
      clearTimeout(initialTimeout);
      clearTimeout(debounce);
      // One-shot only after a real event: coalesce multi-field writes, not periodic polling.
      debounce = setTimeout(() => {
        if (!stopped && !failed) {
          try { onSnapshot(pending); } catch (error) { fail(error); }
        }
      }, 50);
    } catch (error) { fail(error); }
  });
  child.stderr.on('data', data => { stderr = (stderr + data.toString()).slice(-2048); });
  child.on('error', fail);
  child.on('exit', code => fail(new Error(`Windows proxy watcher exited (${code}); ${stderr.trim() || 'use /system-proxy retry to restart'}`)));
  return {
    pid: child.pid,
    stop() { if (!stopped) { stopped = true; clearTimeout(initialTimeout); clearTimeout(debounce); lines.close(); child.kill(); } },
  };
}
