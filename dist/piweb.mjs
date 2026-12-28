import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { EXPLICIT_PROXY_KEYS, childNoProxy, parseSnapshot } from './policy.mjs';
import { watchWindowsProxy } from './watcher.mjs';

function normalizeProxy(value) {
  if (!value || typeof value !== 'string') return '';
  try {
    const url = new URL(value.includes('://') ? value : `http://${value}`);
    return url.href;
  } catch { return ''; }
}

export function detectPiWebApi(argv = process.argv, env = process.env) {
  const looksLikePiWeb = env.PI_WEB_LAUNCHER_IPC === '1' || argv.some(arg => /(?:^|[\\/])(?:next-server\.js|pi-web(?:\.js)?)$/i.test(arg) || /\\@agegr\\pi-web\\/i.test(arg));
  if (!looksLikePiWeb) return null;
  let port = env.PORT || '';
  let host = env.PI_WEB_HOSTNAME || '127.0.0.1';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '-p' && /^\d+$/.test(argv[i + 1] || '')) port = argv[i + 1];
    if (argv[i] === '-H' && argv[i + 1]) host = argv[i + 1];
  }
  if (!/^\d+$/.test(String(port)) || Number(port) <= 0) return null;
  if (host === 'localhost' || host === '0.0.0.0' || host === '::' || host === '[::]') host = '127.0.0.1';
  const wrappedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return { baseUrl: `http://${wrappedHost}:${port}`, port: Number(port) };
}

export function piWebRequest(baseUrl, method, pathname, body, timeoutMs = 5000) {
  const url = new URL(pathname, baseUrl);
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = { accept: 'application/json' };
    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(payload);
    }
    const req = lib.request({
      protocol: url.protocol, hostname: url.hostname, port: url.port || undefined,
      path: url.pathname + url.search, method, headers, timeout: timeoutMs,
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; if (text.length > 1_000_000) req.destroy(new Error('Pi Web API response too large')); });
      res.on('end', () => {
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch {}
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const reason = parsed && typeof parsed === 'object' ? (parsed.error || parsed.reason) : '';
          return reject(new Error(`Pi Web API ${method} ${url.pathname} failed (${res.statusCode})${reason ? `: ${reason}` : ''}`));
        }
        if (parsed === null) return reject(new Error('Pi Web API returned invalid JSON'));
        resolve(parsed);
      });
    });
    req.on('timeout', () => req.destroy(new Error(`Pi Web API ${method} ${url.pathname} timed out`)));
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function defaultStateFile(env = process.env) {
  const dir = env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent');
  return path.join(dir, 'pi-windows-system-proxy-state.json');
}

export class PiWebProxyManager {
  constructor({ baseUrl, env = process.env, platform = process.platform,
    watch = watchWindowsProxy, request = piWebRequest, stateFile = defaultStateFile(env),
    onStateChange } = {}) {
    if (!baseUrl) throw new Error('PiWebProxyManager requires a Pi Web API baseUrl');
    Object.assign(this, { baseUrl, env, platform, watch, request, stateFile, onStateChange });
    this.implementationVersion = '0.2.1';
    this.clients = new Map();
    this.status = { mode: 'inactive', message: 'Not started' };
    this.ready = Promise.resolve(this.status);
    this.router = null; // Pi Web owns the dispatcher in this mode.
    this.watcher = null;
    this.generation = 0;
    this.enabled = true;
    this.processing = false;
    this.latestSnapshot = null;
    this.owned = false;
    this.ownedValue = '';
    this.originalNoProxy = undefined;
    this.wroteNoProxy = false;
  }

  setStatus(mode, message, extra = {}) {
    this.status = { mode, message, ...extra };
    if (mode !== 'waiting') this.resolveReady?.(this.status);
    this.onStateChange?.(this.status);
  }

  publish(statusOrMode, message, extra = {}) {
    if (typeof statusOrMode === 'string') this.setStatus(statusOrMode, message, extra);
    else this.setStatus(statusOrMode.mode, statusOrMode.message, statusOrMode);
    for (const client of this.clients.values()) { try { client.notify(this.status); } catch {} }
  }

  acquire(token, notify, settings = {}) {
    const first = this.clients.size === 0;
    this.clients.set(token, { notify, settings });
    if (!this.enabled) {
      this.status = { mode: 'off', message: 'Automatic following is disabled for this process' };
      this.ready = Promise.resolve(this.status);
      notify(this.status);
    } else if (first && !this.started) {
      this.started = true;
      this.start();
    } else notify(this.status);
    return this.ready;
  }

  release(token, { handoff = false } = {}) {
    this.clients.delete(token);
    if (this.clients.size === 0 && !handoff) {
      this.started = false;
      void this.stop('No active sessions');
    }
  }

  async start() {
    if (this.watcher || this.starting) return;
    this.ready = new Promise(resolve => { this.resolveReady = resolve; });
    if (this.platform !== 'win32') {
      this.publish('unsupported', 'Windows only; existing networking unchanged');
      return;
    }
    if (EXPLICIT_PROXY_KEYS.some(key => this.env[key]?.trim())) {
      this.publish('external', 'Explicit proxy environment takes priority; existing networking unchanged');
      return;
    }
    this.generation++;
    const gen = this.generation;
    this.started = true;
    this.starting = true;
    this.latestSnapshot = null;
    this.owned = false;
    this.ownedValue = '';
    this.publish('waiting', 'Waiting for Windows system proxy state');
    try {
      const current = await this.request(this.baseUrl, 'GET', '/api/http-proxy');
      if (gen !== this.generation) return;
      const saved = this.readState();
      if (current.enabled && current.displayAddress) {
        if (saved && normalizeProxy(saved.httpProxy) === normalizeProxy(current.displayAddress)) {
          this.owned = true;
          this.ownedValue = normalizeProxy(saved.httpProxy);
        } else {
          this.publish('external', 'Pi Web has an explicit proxy setting; automatic following yielded');
          this.starting = false;
          return;
        }
      } else if (current.sources && ['http', 'https'].some(protocol => current.sources[protocol] && !['direct', 'settings'].includes(current.sources[protocol]))) {
        this.publish('external', 'Pi Web is using an environment proxy; automatic following yielded');
        this.starting = false;
        return;
      } else if (saved) {
        this.removeState();
      }
      if (this.env.NO_PROXY === undefined) this.originalNoProxy = undefined;
      else this.originalNoProxy = this.env.NO_PROXY;
      if (this.env.no_proxy !== undefined && this.env.no_proxy !== this.env.NO_PROXY) this.originalNoProxy = this.env.no_proxy;
      this.wroteNoProxy = false;
      this.watcher = this.watch({
        onSnapshot: snapshot => this.receiveSnapshot(snapshot, gen),
        onError: error => { if (gen === this.generation) void this.fail(error); },
      });
      this.starting = false;
    } catch (error) {
      this.starting = false;
      if (gen === this.generation) await this.fail(error);
    }
  }

  readState() {
    try {
      const data = JSON.parse(readFileSync(this.stateFile, 'utf8'));
      return data && typeof data.httpProxy === 'string' ? data : null;
    } catch { return null; }
  }

  writeState(value) {
    try {
      mkdirSync(path.dirname(this.stateFile), { recursive: true });
      writeFileSync(this.stateFile, JSON.stringify({ httpProxy: value }), 'utf8');
    } catch {}
  }

  removeState() {
    try { unlinkSync(this.stateFile); } catch {}
  }

  setNoProxy(value) {
    this.env.NO_PROXY = value;
    if (this.env.no_proxy !== undefined && Object.is(this.env, process.env)) this.env.no_proxy = value;
    this.wroteNoProxy = true;
  }

  restoreNoProxy() {
    if (!this.wroteNoProxy) return;
    if (this.originalNoProxy === undefined) delete this.env.NO_PROXY;
    else this.env.NO_PROXY = this.originalNoProxy;
    if (this.env.no_proxy !== undefined && Object.is(this.env, process.env)) {
      if (this.originalNoProxy === undefined) delete this.env.no_proxy;
      else this.env.no_proxy = this.originalNoProxy;
    }
    this.wroteNoProxy = false;
  }

  receiveSnapshot(snapshot, gen) {
    if (gen !== this.generation) return;
    this.latestSnapshot = snapshot;
    if (this.processing) return;
    this.processing = true;
    queueMicrotask(async () => {
      try {
        while (this.latestSnapshot && gen === this.generation) {
          const next = this.latestSnapshot;
          this.latestSnapshot = null;
          await this.apply(next, gen);
        }
      } finally {
        this.processing = false;
        if (this.latestSnapshot && this.watcher) {
          const pending = this.latestSnapshot;
          this.latestSnapshot = null;
          this.receiveSnapshot(pending, this.generation);
        }
      }
    });
  }

  async apply(snapshot, gen) {
    if (gen !== this.generation) return;
    try {
      const policy = parseSnapshot(snapshot);
      if (policy.mode === 'proxy' && (!policy.http || !policy.https || policy.http !== policy.https)) {
        throw new Error('Pi Web supports a single HTTP/HTTPS proxy address; different HTTP and HTTPS proxies are unsupported');
      }
      const current = await this.request(this.baseUrl, 'GET', '/api/http-proxy');
      if (gen !== this.generation) return;
      const currentValue = normalizeProxy(current.displayAddress);
      if (current.enabled && currentValue && currentValue !== normalizeProxy(this.ownedValue)) {
        this.publish('external', 'Pi Web proxy setting was changed externally; automatic following yielded');
        return;
      }
      if (policy.mode === 'direct') {
        if (current.enabled) {
          if (!this.owned || currentValue !== this.ownedValue) {
            this.publish('external', 'Pi Web has an explicit proxy setting; automatic following yielded');
            return;
          }
          await this.request(this.baseUrl, 'PUT', '/api/http-proxy', { enabled: false });
          if (gen !== this.generation) return;
        }
        this.owned = false;
        this.ownedValue = '';
        this.removeState();
        this.restoreNoProxy();
        this.publish('direct', 'Windows static proxy is off; Pi Web proxy disabled (TUN/routing still applies)');
        return;
      }
      if (!policy.http) throw new Error('Windows proxy is enabled but has no HTTP address');
      const childBypass = childNoProxy(policy.bypass, this.originalNoProxy ?? '');
      this.setNoProxy(childBypass.value);
      if (current.enabled && currentValue === normalizeProxy(policy.http)) {
        // Already configured (including a recovered plugin-owned setting).
        this.owned = true;
      } else {
        await this.request(this.baseUrl, 'PUT', '/api/http-proxy', { enabled: true, httpProxy: policy.http });
        if (gen !== this.generation) return;
        this.owned = true;
      }
      this.ownedValue = normalizeProxy(policy.http);
      this.writeState(this.ownedValue);
      this.publish('proxy', `Following Windows proxy via Pi Web network proxy: ${policy.http}`, {
        childBypassLimited: Boolean(policy.bypass.trim()),
        watcherPid: this.watcher?.pid,
      });
    } catch (error) {
      if (gen === this.generation) await this.fail(error);
    }
  }

  async fail(error) {
    this.watcher?.stop();
    this.watcher = null;
    this.removeState();
    this.restoreNoProxy();
    if (this.owned) {
      try { await this.request(this.baseUrl, 'PUT', '/api/http-proxy', { enabled: false }); } catch {}
      this.owned = false;
    }
    this.publish('error', error?.message || String(error));
  }

  async stop(message = 'Stopped') {
    const gen = ++this.generation;
    this.watcher?.stop();
    this.watcher = null;
    this.starting = false;
    this.started = false;
    this.latestSnapshot = null;
    this.restoreNoProxy();
    this.removeState();
    const shouldDisable = this.owned;
    const ownedValue = this.ownedValue;
    this.owned = false;
    this.ownedValue = '';
    this.ready = new Promise(resolve => { this.resolveReady = resolve; });
    if (shouldDisable) {
      try {
        const current = await this.request(this.baseUrl, 'GET', '/api/http-proxy');
        if (current.enabled && normalizeProxy(current.displayAddress) === normalizeProxy(ownedValue)) {
          await this.request(this.baseUrl, 'PUT', '/api/http-proxy', { enabled: false });
        }
      } catch {}
    }
    if (gen === this.generation) this.publish('off', message);
  }

  checkOwnership() { return true; }

  async setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled) return this.stop('Automatic following disabled; Pi Web proxy setting restored');
    if (this.clients.size === 0) return;
    if (this.watcher) {
      await this.stop('Restarting');
      this.started = true;
      await this.start();
    } else {
      this.started = true;
      await this.start();
    }
  }
}
