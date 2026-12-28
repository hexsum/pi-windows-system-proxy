import { isIP } from 'node:net';

export const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy'];
export const EXPLICIT_PROXY_KEYS = PROXY_ENV_KEYS.filter(k => !/no_proxy/i.test(k));

export function isLoopback(host) {
  host = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' ||
    (isIP(host) === 4 && host.startsWith('127.')) ||
    /^::ffff:127\./.test(host) || /^::ffff:7f[0-9a-f]{2}:/.test(host);
}

function glob(pattern) {
  return new RegExp('^' + pattern.split('*').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
}

// Windows bypass entries are glob patterns, not NO_PROXY suffixes or CIDRs.
export function compileBypass(value = '') {
  const entries = value.split(';').map(v => v.trim()).filter(Boolean);
  const rules = entries.map(entry => {
    if (entry.toLowerCase() === '<local>') return host => !isIP(host) && !host.includes('.');
    let hostPattern = entry;
    let port;
    const ipv6 = entry.match(/^\[([^\]]+)\](?::(\d+))?$/);
    const withPort = entry.match(/^([^:]+):(\d+)$/);
    if (ipv6) { hostPattern = ipv6[1]; port = ipv6[2]; }
    else if (withPort) { hostPattern = withPort[1]; port = withPort[2]; }
    const matcher = glob(hostPattern);
    return (host, targetPort) => (!port || String(targetPort) === port) && matcher.test(host);
  });
  return url => {
    const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    const port = url.port || (url.protocol === 'https:' || url.protocol === 'wss:' ? '443' : '80');
    return isLoopback(host) || rules.some(rule => rule(host, port));
  };
}

function proxyUrl(value) {
  const url = new URL(value.includes('://') ? value : `http://${value}`);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password ||
      (url.pathname && url.pathname !== '/') || url.search || url.hash) {
    throw new Error('Unsupported proxy address: use a static HTTP(S) proxy without embedded credentials');
  }
  return url.href;
}

export function parseSnapshot(snapshot) {
  if (!snapshot || typeof snapshot.proxyEnable !== 'boolean' || typeof snapshot.proxyServer !== 'string' ||
      typeof snapshot.proxyOverride !== 'string' || typeof snapshot.autoConfigUrl !== 'string' ||
      typeof snapshot.autoDetect !== 'boolean' ||
      !(snapshot.connectionFlags === null || Number.isInteger(snapshot.connectionFlags))) {
    throw new Error('Invalid Windows proxy snapshot');
  }
  const flags = snapshot.connectionFlags;
  const pacActive = flags === null ? Boolean(snapshot.autoConfigUrl.trim()) : Boolean(flags & 4);
  if (pacActive || snapshot.autoDetect) throw new Error('PAC/WPAD is not supported; automatic direct fallback is disabled');
  if (!snapshot.proxyEnable) return { mode: 'direct', http: '', https: '', bypass: snapshot.proxyOverride };
  const server = snapshot.proxyServer.trim();
  if (!server) throw new Error('System proxy is enabled but ProxyServer is empty');
  let http = '', https = '';
  if (!server.includes('=')) http = https = proxyUrl(server);
  else {
    for (const entry of server.split(';').filter(s => s.trim())) {
      const match = entry.trim().match(/^([a-z]+)\s*=\s*(.+)$/i);
      if (!match) throw new Error('Invalid protocol-specific Windows proxy');
      const protocol = match[1].toLowerCase();
      if (protocol === 'http') http = proxyUrl(match[2].trim());
      else if (protocol === 'https') https = proxyUrl(match[2].trim());
      else if (protocol !== 'ftp') throw new Error(`Unsupported Windows proxy protocol: ${protocol}`);
    }
    if (!http && !https) throw new Error('No supported HTTP(S) proxy is configured');
  }
  return { mode: 'proxy', http, https, bypass: snapshot.proxyOverride };
}

// Only export portable entries. Do not pretend Windows <local>/IP globs have identical NO_PROXY semantics.
export function childNoProxy(bypass = '', original = '') {
  const out = new Set(['localhost', '127.0.0.1', '::1']);
  const omitted = [];
  for (const entry of bypass.split(';').map(s => s.trim()).filter(Boolean)) {
    if (/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*(?::\d+)?$/i.test(entry) || /^\*\.[a-z0-9_.-]+$/i.test(entry) || entry === '*') out.add(entry);
    else omitted.push(entry);
  }
  for (const entry of original.split(/[,\s]+/).filter(Boolean)) out.add(entry);
  return { value: [...out].join(','), omitted };
}

export function policyKey(policy) {
  return policy ? JSON.stringify([policy.mode, policy.http, policy.https, policy.bypass, policy.error]) : '';
}
