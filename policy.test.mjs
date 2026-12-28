import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSnapshot, compileBypass, isLoopback, childNoProxy } from '../src/policy.mjs';

export const snapshot = overrides => ({ proxyEnable: true, proxyServer: '127.0.0.1:10808', proxyOverride: '<local>;localhost;127.*', autoConfigUrl: '', autoDetect: false, connectionFlags: 3, ...overrides });

test('static, disabled and protocol-specific proxy settings', () => {
  assert.equal(parseSnapshot(snapshot()).https, 'http://127.0.0.1:10808/');
  assert.equal(parseSnapshot(snapshot({ proxyEnable: false, proxyServer: '' })).mode, 'direct');
  assert.equal(parseSnapshot(snapshot({ proxyServer: 'http=127.0.0.1:1;https=127.0.0.1:2' })).https, 'http://127.0.0.1:2/');
});
test('PAC/WPAD and malformed settings never silently become direct', () => {
  for (const settings of [{ autoDetect: true }, { connectionFlags: 5 }, { connectionFlags: null, autoConfigUrl: 'http://example.test/a.pac' }, { proxyServer: '' }, { proxyServer: 'socks=127.0.0.1:1' }, { proxyServer: 'http://user:pass@localhost:1' }, { proxyServer: 'http://localhost:1/path' }]) assert.throws(() => parseSnapshot(snapshot(settings)));
  assert.throws(() => parseSnapshot({}));
  assert.equal(parseSnapshot(snapshot({ autoConfigUrl: 'http://stale.test/a.pac', connectionFlags: 3 })).mode, 'proxy');
});
test('Windows bypass syntax, ports, IPv6 and no implicit private-network bypass', () => {
  const bypass = compileBypass('<local>;127.*;*.example.test;10.*;[2001:db8::1]:8080');
  for (const url of ['http://printer/', 'http://127.4.5.6/', 'https://a.example.test/', 'http://10.2.3.4/', 'http://[2001:db8::1]:8080/']) assert.equal(bypass(new URL(url)), true, url);
  for (const url of ['http://172.20.30.40/', 'http://example.test/', 'http://evil-example.test/', 'http://[2001:db8::1]:8081/']) assert.equal(bypass(new URL(url)), false, url);
});
test('loopback always bypasses without blanket private-network bypass', () => {
  for (const host of ['localhost', 'a.localhost', '127.0.0.1', '127.255.255.254', '[::1]', '[::ffff:7f00:1]']) assert.equal(isLoopback(host), true, host);
  for (const host of ['172.20.30.40', '127.evil.test', 'localhost.evil.test']) assert.equal(isLoopback(host), false, host);
});
test('child bypass export does not pretend to support Windows IP globs', () => {
  const { value, omitted } = childNoProxy('<local>;127.*;*.example.test', 'existing.test');
  assert.ok(omitted.includes('127.*'));
  assert.ok(omitted.includes('<local>'));
  assert.ok(value.includes('existing.test'));
  assert.ok(!value.includes('192.168'));
});
