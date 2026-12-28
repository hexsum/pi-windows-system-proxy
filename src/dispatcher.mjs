import { Agent, ProxyAgent, Dispatcher, Client, Pool } from 'undici';
import { compileBypass, isLoopback, policyKey } from './policy.mjs';

function listenErrors(agent) {
  // A failed request is reported through its handler; avoid an unhandled EventEmitter error.
  agent.on('error', () => {});
  return agent;
}

export function protectedClient(origin, options) {
  return listenErrors(new Client(origin, options));
}

export function protectedOrigin(origin, options = {}) {
  return options.connections === 1 ? protectedClient(origin, options)
    : listenErrors(new Pool(origin, { ...options, factory: protectedClient }));
}

export class SystemProxyDispatcher extends Dispatcher {
  constructor({ timeoutMs = 300_000, directAgent, proxyFactory } = {}) {
    super();
    this.options = {
      allowH2: false, proxyTunnel: true,
      headersTimeout: timeoutMs, bodyTimeout: timeoutMs,
      connect: { autoSelectFamilyAttemptTimeout: 2000 },
    };
    this.direct = directAgent ?? listenErrors(new Agent({ ...this.options, factory: protectedOrigin }));
    this.proxyFactory = proxyFactory ?? (uri => listenErrors(new ProxyAgent({ ...this.options, uri,
      factory: protectedOrigin, clientFactory: protectedClient })));
    this.state = { mode: 'waiting' };
    this.pending = [];
    this.on('error', () => {});
    this.active = new Map();
    this.retired = new Set();
    this.stopped = false;
  }

  retire(agent) {
    this.retired.add(agent);
    // close() drains existing requests. Never destroy an active stream merely because settings changed.
    Promise.resolve().then(() => agent.close()).catch(() => {}).finally(() => this.retired.delete(agent));
  }

  update(policy) {
    if (this.stopped) throw new Error('System proxy dispatcher is closed');
    if (policyKey(policy) === policyKey(this.state)) return false;
    const next = new Map();
    try {
      if (policy.mode === 'proxy') {
        for (const uri of new Set([policy.http, policy.https].filter(Boolean))) next.set(uri, this.active.get(uri) ?? this.proxyFactory(uri));
      }
    } catch (error) {
      for (const [uri, agent] of next) if (!this.active.has(uri)) this.retire(agent);
      throw error;
    }
    const old = this.active;
    this.active = next;
    this.state = { ...policy, bypassTest: compileBypass(policy.bypass) };
    for (const [uri, agent] of old) if (!next.has(uri)) this.retire(agent);
    this.flushPending();
    return true;
  }

  enqueue(options, handler) {
    if (this.pending.length >= 128) throw new Error('Windows proxy initialization request queue is full');
    const request = { options, handler: null, cancelled: false };
    const controller = {
      real: null, aborted: false, reason: null, paused: false,
      pause() { this.paused = true; this.real?.pause(); },
      resume() { this.paused = false; this.real?.resume(); },
      abort: reason => {
        if (controller.aborted) return;
        controller.aborted = true;
        controller.reason = reason ?? new Error('Request aborted while waiting for Windows proxy initialization');
        if (controller.real) { controller.real.abort(controller.reason); return; }
        request.cancelled = true;
        const index = this.pending.indexOf(request);
        if (index >= 0) this.pending.splice(index, 1);
        queueMicrotask(() => {
          try {
            if (typeof handler.onResponseError === 'function') handler.onResponseError(controller, controller.reason);
            else handler.onError?.(controller.reason);
          } catch (error) { this.emit('error', error); }
        });
      },
    };
    request.handler = new Proxy(handler, {
      get(target, key) {
        if (key === 'onRequestStart') return real => {
          controller.real = real;
          if (controller.aborted) real.abort(controller.reason);
          else if (controller.paused) real.pause();
        };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    this.pending.push(request);
    // Register cancellation now, not after opening a connection. Suppress the second start callback on replay.
    try { handler.onRequestStart?.(controller, null); }
    catch (error) { controller.abort(error); }
    return false;
  }

  flushPending() {
    const pending = this.pending.splice(0);
    for (const request of pending) queueMicrotask(() => {
      if (!request.cancelled) this.dispatch(request.options, request.handler);
    });
  }

  dispatch(options, handler) {
    try {
      if (this.stopped) throw new Error('System proxy adapter is stopped');
      const url = new URL(options.origin);
      if (isLoopback(url.hostname)) return this.direct.dispatch(options, handler);
      if (this.state.mode === 'waiting') return this.enqueue(options, handler);
      if (this.state.mode === 'error') throw new Error(`Windows system proxy: ${this.state.error}`);
      if (this.state.mode === 'direct' || this.state.bypassTest(url)) return this.direct.dispatch(options, handler);
      const uri = url.protocol === 'https:' || url.protocol === 'wss:' ? this.state.https : this.state.http;
      return (uri ? this.active.get(uri) : this.direct).dispatch(options, handler);
    } catch (error) {
      if (typeof handler?.onResponseError !== 'function' && typeof handler?.onError !== 'function') throw error;
      try {
        if (typeof handler.onResponseError === 'function') handler.onResponseError(null, error);
        else handler.onError(error);
      } catch (handlerError) { this.emit('error', handlerError); }
      return false;
    }
  }

  async close() {
    if (this.stopped) return;
    this.stopped = true;
    this.flushPending();
    await Promise.allSettled([this.direct, ...this.active.values(), ...this.retired].map(agent => agent.close()));
  }

  async destroy(error) {
    this.stopped = true;
    this.flushPending();
    await Promise.allSettled([this.direct, ...this.active.values(), ...this.retired].map(agent => agent.destroy(error)));
  }
}
