import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const source = new URL('../src/', import.meta.url);
const output = new URL('../dist/', import.meta.url);
await mkdir(output, { recursive: true });
for (const name of await readdir(source)) {
  if (!name.endsWith('.mjs') && name !== 'index.ts') continue;
  const input = await readFile(new URL(name, source), 'utf8');
  const content = name === 'index.ts' ? stripTypeScriptTypes(input, { mode: 'strip', sourceMap: false }) : input;
  await writeFile(new URL(name === 'index.ts' ? 'index.js' : name, output), content.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, ''), 'utf8');
}
console.log(`Built JavaScript: ${fileURLToPath(output)}`);
