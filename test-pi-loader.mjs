// Loads only this extension through the actual Pi loader; does not start a session or change networking.
import assert from 'node:assert/strict';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const root = process.argv[2];
if (!root) throw new Error('Usage: node scripts/test-pi-loader.mjs <pi-coding-agent package directory>');
const { loadExtensions } = await import(pathToFileURL(resolve(root, 'dist/core/extensions/loader.js')).href);
const entry = process.argv[3] ? resolve(process.argv[3]) : fileURLToPath(new URL('../src/index.ts', import.meta.url));
const result = await loadExtensions([entry], fileURLToPath(new URL('..', import.meta.url)));
assert.deepEqual(result.errors, []);
assert.equal(result.extensions.length, 1);
console.log(JSON.stringify({ ok: true, piLoader: true, loadedExtensions: result.extensions.length, errors: result.errors }));
