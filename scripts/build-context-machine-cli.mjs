import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = path.join(root, 'packages/context-machine-cli');
const dist = path.join(pkg, 'dist');
const manifest = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
const runtime = path.join(dist, 'build/context-memory');
const bundledPackages = new Set();
for (const entry of ['cli', 'redact']) {
  const result = await build({ entryPoints: [path.join(root, 'src/context-memory', entry + '.ts')],
    absWorkingDir: root,
    outfile: path.join(runtime, entry + '.js'),
    bundle: true, platform: 'node', format: 'esm', target: 'node24', legalComments: 'eof', metafile: true,
    banner: entry === 'cli' ? { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' } : undefined,
    alias: { 'jsonc-parser': path.join(root, 'node_modules/jsonc-parser/lib/esm/main.js') } });
  for (const input of Object.keys(result.metafile.inputs)) {
    const match = /^(.*(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
    if (match) bundledPackages.add(path.resolve(root, match[1]));
  }
}
const licenses = [];
for (const directory of [...bundledPackages].sort()) {
  const license = fs.readdirSync(directory).find(file => /^licen[cs]e(?:\.(?:md|txt))?$/i.test(file));
  if (license) licenses.push(path.basename(directory) + '\n\n' + fs.readFileSync(path.join(directory, license), 'utf8'));
}
fs.writeFileSync(path.join(dist, 'THIRD-PARTY-LICENSES.txt'), licenses.join('\n\n'));
fs.chmodSync(path.join(runtime, 'cli.js'), 0o755);
const redactorSha256 = createHash('sha256').update(fs.readFileSync(path.join(runtime, 'redact.js'))).digest('hex');
for (const file of ['skills/context-machine-memory/SKILL.md', 'integrations/opencode/context-memory.js',
  'integrations/opencode/context-machine-memory.md', 'LICENSE']) {
  const target = path.join(dist, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const source = path.join(root, file);
  if (file === 'integrations/opencode/context-memory.js') {
    fs.writeFileSync(target, fs.readFileSync(source, 'utf8').replace('__CONTEXT_MEMORY_REDACTOR_SHA256__', redactorSha256));
  } else fs.copyFileSync(source, target);
}
for (const skill of ['contextengine', 'team-project-memory', 'team-memory-search', 'team-memory-capture', 'team-memory-maintenance']) {
  const source = skill === 'contextengine' ? path.join(root, 'skills', skill) :
    path.join(root, 'packages/team-project-memory-skill/skills', skill);
  fs.cpSync(source, path.join(dist, 'skills', skill), { recursive: true });
}
fs.copyFileSync(path.join(root, 'node_modules/zod/LICENSE'), path.join(dist, 'LICENSE-zod'));
fs.copyFileSync(path.join(root, 'node_modules/jsonc-parser/LICENSE.md'), path.join(dist, 'LICENSE-jsonc-parser'));
fs.writeFileSync(path.join(dist, 'package.json'), JSON.stringify({ name: manifest.name, version: manifest.version,
  type: 'module', contextMachineRuntime: true, redactorSha256 }) + '\n');
