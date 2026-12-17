import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { setupContextMemory } from './setup.js';
import { setupCopilotContextMemory } from './copilot-setup.js';
import { setupOpenCodeContextMemory } from './opencode-setup.js';
import { installAgentComponents } from './components.js';
import { enrollWorkspace, inspectWorkspace } from './workspace.js';

const runtimeRedactor = 'build/context-memory/redact.js';

const clients = ['codex', 'claude', 'opencode', 'copilot'] as const;
type Client = typeof clients[number];
function runtimeFiles(root: string): string[] {
  const files = ['package.json', 'THIRD-PARTY-LICENSES.txt', 'build/context-memory/cli.js', runtimeRedactor, 'skills/context-machine-memory/SKILL.md',
    'integrations/opencode/context-memory.js', 'integrations/opencode/context-machine-memory.md'];
  for (const skill of ['contextengine', 'team-project-memory', 'team-memory-search', 'team-memory-capture', 'team-memory-maintenance']) {
    const directory = path.join(root, 'skills', skill);
    if (!fs.existsSync(directory)) continue;
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const target = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) throw new Error('Unsafe bundled skill');
        if (entry.isDirectory()) walk(target);
        else if (entry.isFile()) files.push(path.relative(root, target));
      }
    };
    walk(directory);
  }
  return files;
}

export class RuntimeIntegrityError extends Error {}

function readRuntimeRedactor(file: string, checksum: unknown): Buffer {
  try {
    if (fs.lstatSync(file).isFile()) {
      const content = fs.readFileSync(file);
      if (createHash('sha256').update(content).digest('hex') === checksum) return content;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new RuntimeIntegrityError('Missing runtime redactor (redact.js)');
  }
  throw new RuntimeIntegrityError('Invalid runtime redactor (redact.js)');
}

// Hooks need a durable path after npx removes its cache.
export function installRuntime(cli: string, create = true): string {
  const root = path.resolve(path.dirname(cli), '../..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const base = path.join(os.homedir(), '.context-machine-cli');
  const installedRoot = fs.realpathSync(root);
  const isInstalled = fs.existsSync(base) && path.dirname(installedRoot) === fs.realpathSync(base);
  if (!isInstalled && (manifest.name !== '@mhrj/context-machine' || !manifest.contextMachineRuntime)) return cli;
  const files = runtimeFiles(root).map(file => {
    const target = path.join(root, file);
    return [file, file === runtimeRedactor ? readRuntimeRedactor(target, manifest.redactorSha256) : fs.readFileSync(target)] as const;
  });
  const hash = createHash('sha256');
  for (const [file, content] of files) hash.update(file).update(content);
  const address = hash.digest('hex');
  if (isInstalled && path.basename(installedRoot) !== address)
    throw new RuntimeIntegrityError('Runtime content does not match its installation directory');
  if (!create && !fs.existsSync(base)) return cli;
  if (create) fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(base);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 ||
      (process.getuid && stat.uid !== process.getuid())) throw new Error('CLI directory must be private and owned by you');
  const destination = path.join(base, address);
  if (!fs.existsSync(destination)) {
    if (!create) return cli;
    const staging = fs.mkdtempSync(path.join(base, 'install-'));
    try {
      for (const [file, content] of files) {
        const target = path.join(staging, file);
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        fs.writeFileSync(target, content, { mode: 0o600, flag: 'wx' });
      }
      try { fs.renameSync(staging, destination); }
      catch (error) {
        if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code || '')) throw error;
      }
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  for (const [file, content] of files) {
    let directory = base;
    const parts = file.split('/');
    const name = parts.pop()!;
    for (const part of [path.basename(destination), ...parts]) {
      directory = path.join(directory, part);
      if (!fs.lstatSync(directory).isDirectory()) throw new Error('Unsafe CLI installation path');
    }
    const target = path.join(directory, name);
    if (file === runtimeRedactor) readRuntimeRedactor(target, manifest.redactorSha256);
    else if (!fs.lstatSync(target).isFile() || !fs.readFileSync(target).equals(content))
      throw new Error('Existing CLI installation differs from the package');
  }
  return fs.realpathSync(path.join(destination, 'build/context-memory/cli.js'));
}

function executable(name: string): string | undefined {
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.resolve(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* Continue searching PATH. */ }
  }
  return undefined;
}

export function detectAgents(): Record<Client, string[]> {
  const found: Record<Client, string[]> = { codex: [], claude: [], opencode: [], copilot: [] };
  for (const client of clients) if (executable(client)) found[client].push('CLI');
  const code = executable('code') || executable('code-insiders');
  let extension = false;
  if (code) {
    try {
      extension = execFileSync(code, ['--list-extensions'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
        .split(/\r?\n/).some(id => /^github\.copilot(?:-chat)?$/i.test(id.trim()));
    } catch { /* The editor CLI may be unavailable. */ }
  }
  for (const dir of ['.vscode/extensions', '.vscode-insiders/extensions']) {
    try {
      extension ||= fs.readdirSync(path.join(os.homedir(), dir)).some(name => /^github\.copilot(?:-chat)?-/i.test(name));
    } catch { /* No extension directory. */ }
  }
  const bundled = [
    ...['/Applications', path.join(os.homedir(), 'Applications')].flatMap(dir =>
      ['Visual Studio Code.app', 'Visual Studio Code - Insiders.app'].map(app =>
        path.join(dir, app, 'Contents/Resources/app/extensions/copilot/package.json'))),
    ...['/usr/share/code', '/usr/share/code-insiders', '/opt/visual-studio-code'].map(dir =>
      path.join(dir, 'resources/app/extensions/copilot/package.json')),
  ];
  if (code) {
    try {
      const real = fs.realpathSync(code);
      if (!/cursor/i.test(real)) bundled.unshift(path.resolve(path.dirname(real), '../extensions/copilot/package.json'));
    }
    catch { /* The editor CLI may be a broken link. */ }
  }
  for (const file of bundled) {
    if (extension) break;
    try {
      const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
      extension = /^github$/i.test(manifest.publisher) && /^copilot(?:-chat)?$/i.test(manifest.name);
    } catch { /* No bundled Copilot extension at this location. */ }
  }
  if (extension) found.copilot.push('VS Code Copilot');
  if (!found.codex.length && process.platform === 'darwin' &&
      ['/Applications/Codex.app', path.join(os.homedir(), 'Applications/Codex.app')].some(p => fs.existsSync(p)))
    found.codex.push('Codex desktop');
  return found;
}

export async function setupWizard(cli: string, home: string, yes: boolean, dryRun: boolean, global = true): Promise<void> {
  if (process.platform === 'win32') throw new Error('Project hooks currently require macOS or Linux');
  const workspace = global ? { root: os.homedir(), repoName: 'all projects' } : inspectWorkspace(process.cwd(), [], home);
  const found = detectAgents();
  const detected = clients.filter(client => found[client].length);
  console.log('Context Machine setup for ' + workspace.repoName);
  clients.forEach((client, i) => console.log(`${i + 1}. ${client} (${found[client].join(', ') || 'not detected'})`));
  let selected: Client[];
  if (yes) selected = detected;
  else {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Use setup --yes for noninteractive setup or --client to select an agent');
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = (await terminal.question('Select numbers separated by commas, or press Enter for detected agents: ')).trim();
      if (!answer) selected = detected;
      else if (answer.toLowerCase() === 'all') selected = [...clients];
      else {
        const numbers = answer.split(',').map(n => n.trim());
        if (numbers.some(n => !/^[1-4]$/.test(n))) throw new Error('Invalid selection');
        selected = [...new Set(numbers.map(n => clients[Number(n) - 1]))];
      }
    } finally { terminal.close(); }
  }
  if (!selected.length) throw new Error('No agents selected. Use setup --client codex|claude|opencode|copilot to choose one');
  const skillsRoot = path.resolve(path.dirname(cli), '../../skills');
  const componentPreviews = new Map(selected.map(client => [client,
    installAgentComponents({ cwd: workspace.root, client, skillsRoot, global, dryRun: true })]));
  if (global && selected.includes('copilot'))
    installAgentComponents({ cwd: workspace.root, client: 'copilot', skillsRoot, global, vscode: true, dryRun: true });
  if (dryRun) {
    console.log(global ? 'Would configure globally: ' + selected.join(', ') : 'Would enroll ' + workspace.root + ' and configure ' + selected.join(', '));
    for (const client of selected) {
      const files = componentPreviews.get(client) || [];
      console.log(`${client}: would install team skills and ContextEngine MCP (${files.length} component files)`);
    }
    return;
  }
  if (!global) enrollWorkspace(workspace.root, home);
  const common = { cwd: workspace.root, node: process.execPath, cli, global,
    skill: path.resolve(path.dirname(cli), '../../skills/context-machine-memory/SKILL.md') };
  for (const client of selected) {
    let memoryInstalled = true;
    try {
      const changes = client === 'copilot' ? setupCopilotContextMemory({ ...common, client }) :
        client === 'opencode' ? setupOpenCodeContextMemory({ ...common, client }) : setupContextMemory({ ...common, client });
      console.log(`${client}: configured (${changes.length} files changed)`);
    } catch (error) {
      memoryInstalled = false;
      console.error(`${client}: ${error instanceof Error ? error.message : 'setup failed'}`);
      process.exitCode = 1;
    }
    if (!memoryInstalled) continue;
    try {
      const changes = installAgentComponents({ cwd: workspace.root, client, skillsRoot, global });
      if (global && client === 'copilot') changes.push(...installAgentComponents({ cwd: workspace.root, client, skillsRoot, global, vscode: true }));
      console.log(`${client}: installed team skills and ContextEngine MCP (${changes.length} files changed)`);
    } catch (error) {
      console.error(`${client}: bundled components failed: ${error instanceof Error ? error.message : 'setup failed'}`);
      process.exitCode = 1;
    }
  }
  console.log(process.exitCode ? 'Setup finished with errors; review the messages above and rerun after resolving them.'
    : 'Personal checkpoints, team skills and ContextEngine MCP are installed for the selected agents.');
  console.log('Review the project hooks and approve them in each agent when prompted.');
}
