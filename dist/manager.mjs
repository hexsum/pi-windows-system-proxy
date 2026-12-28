import { getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { SystemProxyDispatcher } from './dispatcher.mjs';
import { watchWindowsProxy } from './watcher.mjs';
import { EXPLICIT_PROXY_KEYS, PROXY_ENV_KEYS, parseSnapshot, policyKey, childNoProxy } from './policy.mjs';
import { detectPiWebApi, PiWebProxyManager } from './piweb.mjs';

export class ProxyManager {
  constructor({ env = process.env, platform = process.platform, getDispatcher = getGlobalDispatcher,
    setDispatcher = setGlobalDispatcher, makeDispatcher = options => new SystemProxyDispatcher(options),
    watch = watchWindowsProxy } = {}) {
    Object.assign(this, { env, platform, getDispatcher, setDispatcher, makeDispatcher, watch });
    this.implementationVersion = '0.2.0';
    this.clients = new Map();
    this.status = { mode: 'inactive', message: 'Not started' };
    this.router = null;
    this.watcher = null;
    this.generation = 0;
    this.enabled = true;
    this.ready = Promise.resolve(this.status);
  }

  publish(status) {
    this.status = status;
    if (status.mode !== 'waiting' && this.resolveReady) {
      this.resolveReady(status);
      this.resolveReady = null;
    }
    for (const client of this.clients.values()) { try { client.notify(status); } catch {} }
  }

  acquire(token, notify, settings = {}) {
    const first = this.clients.size === 0;
    this.clients.set(token, { notify, settings });
    if (settings.httpProxy?.trim() && this.router) {
      this.stop('A session supplied explicit httpProxy; automatic following yielded to host configuration');
      if (!this.detached) this.publish({ mode: 'external', message: 'A session supplied explicit httpProxy; automatic following yielded to host configuration' });
    } else if (first) {
      this.start(settings);
      notify(this.status);
    } else notify(this.status);
    return this.ready;
  }

  release(token, { handoff = false } = {}) {
    this.clients.delete(token);
    // A reload/new/resume/fork immediately replaces the session runtime. Keep the process lease across that gap.
    if (this.clients.size === 0 && !handoff) this.stop('No active sessions');
  }

  explicitProxy(settings) {
    return EXPLICIT_PROXY_KEYS.some(key => this.env[key]?.trim()) || Boolean(settings.httpProxy?.trim());
  }

  start(settings = {}) {
    if (this.router || this.watcher) return;
    if (this.detached) return this.publish({ mode: 'conflict', message: 'Dispatcher ownership was lost; restart Pi Web before reconnecting this adapter' });
    if (!this.enabled) return this.publish({ mode: 'off', message: 'Automatic following is disabled for this process' });
    if (this.platform !== 'win32') return this.publish({ mode: 'unsupported', message: 'Windows only; existing networking unchanged' });
    if (this.explicitProxy(settings) || [...this.clients.values()].some(client => client.settings.httpProxy?.trim())) return this.publish({ mode: 'external', message: 'Explicit proxy environment/httpProxy setting takes priority; existing networking unchanged' });
    // Windows main-thread process.env is case-insensitive. Never manage upper/lower aliases separately.
    this.envKeys = [...new Set(PROXY_ENV_KEYS.map(key => key.toUpperCase()))];
    this.originalEnv = Object.fromEntries(this.envKeys.map(key => [key, this.env[key]]));
    this.writtenEnv = {};
    this.previousDispatcher = this.getDispatcher();
    let timeoutMs = settings.httpIdleTimeoutMs ?? 300_000;
    if (timeoutMs === 'disabled') timeoutMs = 0;
    timeoutMs = Number(timeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) timeoutMs = 300_000;
    this.ready = new Promise(resolve => { this.resolveReady = resolve; });
    this.router = this.makeDispatcher({ timeoutMs });
    this.setDispatcher(this.router);
    this.publish({ mode: 'waiting', message: 'Waiting for the initial Windows proxy snapshot' });
    const generation = ++this.generation;
    try {
      this.watcher = this.watch({
        onSnapshot: snapshot => { if (generation === this.generation) this.apply(snapshot); },
        onError: error => { if (generation === this.generation) this.fail(error); },
      });
    } catch (error) { this.fail(error); }
  }

  checkOwnership() {
    if (!this.router || this.getDispatcher() === this.router) return true;
    if (this.router.state?.mode === 'waiting') {
      this.router.update({ mode: 'error', error: 'Global dispatcher ownership changed during Windows proxy initialization' });
    }
    if (this.status.mode !== 'conflict') this.publish({ mode: 'conflict', message: 'Another component replaced the global dispatcher; not overwriting it. Restart the backend to resolve the conflict.' });
    return false;
  }

  checkEnvironmentOwnership() {
    // Validate every logical key BEFORE the first write, including a direct -> proxy transition.
    for (const key of this.envKeys) {
      const expected = Object.hasOwn(this.writtenEnv, key) ? this.writtenEnv[key] : this.originalEnv[key];
      if (this.env[key] !== expected) throw new Error(`Proxy environment ${key} changed externally; refusing to overwrite it`);
    }
  }

  writeEnv(key, value) {
    if (value === undefined) delete this.env[key];
    else this.env[key] = value;
    this.writtenEnv[key] = value;
  }

  restoreEnv() {
    if (!this.writtenEnv) return;
    for (const key of Object.keys(this.writtenEnv)) {
      if (this.env[key] !== this.writtenEnv[key]) continue;
      if (this.originalEnv[key] === undefined) delete this.env[key];
      else this.env[key] = this.originalEnv[key];
    }
    this.writtenEnv = {};
  }

  apply(snapshot) {
    if (!this.router || !this.checkOwnership()) return;
    try {
      const policy = parseSnapshot(snapshot);
      if (policyKey(policy) === policyKey(this.currentPolicy)) return;
      // ProxyServer may define separate HTTP/HTTPS endpoints; partial mappings have inconsistent child-client semantics.
      if (policy.mode === 'proxy' && (!policy.http || !policy.https)) throw new Error('Partial HTTP/HTTPS proxy mapping is unsupported; configure both protocols');
      const childBypass = childNoProxy(policy.bypass, this.originalEnv.NO_PROXY ?? '');
      this.checkEnvironmentOwnership();
      if (policy.mode === 'proxy') {
        for (const [key, value] of Object.entries({ HTTP_PROXY: policy.http,
          HTTPS_PROXY: policy.https, NO_PROXY: childBypass.value })) this.writeEnv(key, value);
      } else this.restoreEnv();
      this.router.update(policy);
      this.currentPolicy = policy;
      this.publish({ mode: policy.mode, message: policy.mode === 'direct' ? 'Windows static proxy is off; HTTP proxy bypassed (TUN/routing still applies)' : `Following Windows proxy: ${policy.http === policy.https ? policy.http : `HTTP ${policy.http}, HTTPS ${policy.https}`}`,
        childBypassLimited: policy.mode === 'proxy' && (childBypass.omitted.length > 0 || Boolean(policy.bypass.trim())),
        watcherPid: this.watcher?.pid });
    } catch (error) { this.fail(error); }
  }

  fail(error) {
    this.currentPolicy = null;
    if (this.router) this.router.update({ mode: 'error', error: error.message });
    this.publish({ mode: 'error', message: error.message, childEnvironmentMayBeStale: true });
  }

  stop(message = 'Stopped') {
    ++this.generation;
    this.watcher?.stop();
    this.watcher = null;
    const router = this.router;
    const owned = router && this.getDispatcher() === router;
    if (owned) this.setDispatcher(this.previousDispatcher);
    else if (router?.state?.mode === 'waiting') router.update({ mode: 'error', error: 'Windows proxy initialization stopped after dispatcher ownership changed' });
    this.router = null;
    this.currentPolicy = null;
    this.restoreEnv();
    if (owned) void router.close().catch(() => {});
    else if (router) {
      // Another dispatcher may wrap/delegate to this router. Do not close a possibly borrowed object.
      this.detached = true;
      return this.publish({ mode: 'conflict', message: 'Global dispatcher changed externally; borrowed router left intact. Restart Pi Web to finish cleanup.' });
    }
    this.publish({ mode: 'off', message });
  }

  setEnabled(enabled) {
    if (this.router && !this.checkOwnership()) return;
    this.enabled = enabled;
    this.stop(enabled ? 'Restarting' : 'Automatic following disabled; baseline dispatcher restored');
    if (enabled && this.clients.size) this.start(this.clients.values().next().value.settings);
  }
}

const KEY = Symbol.for('pi-windows-system-proxy.manager.v1');
export function getProcessManager() {
  // One object shared even when Pi loads the module separately for multiple sessions.
  if (globalThis[KEY]) return globalThis[KEY];
  const piWeb = detectPiWebApi();
  return globalThis[KEY] = piWeb ? new PiWebProxyManager(piWeb) : new ProxyManager();
}
