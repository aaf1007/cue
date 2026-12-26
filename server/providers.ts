import {spawn} from 'node:child_process';
import {realpathSync, statSync, type Stats} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {Provider, ProviderAvailability, ProviderStatus} from '../shared/providers.ts';
import {DESKTOP, STATE, VIDEOS} from './paths.ts';

type CommandName = 'claude' | 'codex' | 'node';
type Executable = {file: string; dir: string; identity: string};
type Tool = {provider: Provider; cli: Executable; node?: Executable; env: NodeJS.ProcessEnv; profile?: string};
type Command = {cwd: string; signal: AbortSignal; timeout: number};
type Result = {code: number | null; stdout: string; stderr: string};

// Login checks, turns and picture requests share the server's lifetime. An
// Electron shutdown must also prevent a pending check from starting a turn.
const shutdown = new AbortController();

export function shutdownProviders(): void {
  shutdown.abort();
}

function onTermination(signal: NodeJS.Signals): void {
  shutdownProviders();
  // The once listener displaced Node's default handler. Restore signal exit
  // semantics unless another owner is already handling this signal.
  if (!process.listenerCount(signal)) process.kill(process.pid, signal);
}

process.once('SIGINT', onTermination);
process.once('SIGTERM', onTermination);
process.once('exit', shutdownProviders);

// Only fixed, provider-independent diagnostics may reach desktop clients.
export class ProviderFailure extends Error {}

class ProviderError extends ProviderFailure {
  status: Exclude<ProviderStatus, 'ready'>;

  constructor(provider: Provider, status: Exclude<ProviderStatus, 'ready'>) {
    const name = provider === 'Claude' ? 'Claude Code' : 'Codex';
    super({
      missing: name + ' isn’t on this Mac. Install it and sign in, then try again.',
      'signed-out': 'Sign in to ' + name + ' in Terminal with “' + (provider === 'Claude' ? 'claude auth login' : 'codex login') + '”, then try again.',
      unknown: 'Couldn’t check ' + name + '. Check the CLI installation and sign-in in Terminal, then try again.',
    }[status]);
    this.status = status;
  }
}

const nodeInstalls = [
  ['.nvm/versions/node', 'bin'],
  ['.local/share/fnm/node-versions', 'installation/bin'],
  ['Library/Application Support/fnm/node-versions', 'installation/bin'],
  ['.local/share/mise/installs/node', 'bin'],
  ['.local/share/vite-plus/js_runtime/node', 'bin'],
] as const;

async function nodeBins(root: string, suffix: string): Promise<string[]> {
  const versions = await fs.readdir(root).catch(() => []);
  return versions.filter(name => /^v?\d+\.\d+\.\d+$/.test(name))
    .sort((a, b) => b.localeCompare(a, 'en', {numeric: true})).map(name => path.join(root, name, suffix));
}

// Finder doesn't run shell startup files. Never use a project's PATH, a login
// shell, or a renderer-provided command to find tools in the desktop app.
async function desktopBins(home: string): Promise<string[]> {
  const versions = await Promise.all(nodeInstalls.map(([root, suffix]) => nodeBins(path.join(home, root), suffix)));
  return [
    path.join(home, '.local/bin'), ...(sandbox() ? [] : ['/opt/homebrew/bin', '/usr/local/bin']),
    ...['.npm-global/bin', '.volta/bin', '.local/share/vite-plus/bin', '.bun/bin', 'Library/pnpm', '.local/share/pnpm'].map(dir => path.join(home, dir)),
    ...versions.flat(),
  ];
}

function trustedTarget(name: CommandName, file: string, home: string, bins: string[]): boolean {
  // Native installs, npm and Homebrew link their launchers into bin/.
  const roots = [
    ...bins, ...(sandbox() ? [] : ['/opt/homebrew', '/usr/local']),
    ...(name === 'codex' ? [path.join(codexHome(), 'packages/standalone')] : []),
    ...['.local/share/claude/versions', '.local/lib/node_modules', '.npm-global/lib/node_modules',
      '.bun/install/global', ...nodeInstalls.map(([root]) => root)]
      .map(dir => path.join(home, dir)),
  ];
  return roots.some(root => file.startsWith(root + '/'));
}

// A desktop test library must never probe real CLIs or use the owner's sign-in.
function sandbox(): string | undefined {
  return DESKTOP ? process.env.CUE_TEST_ROOT : undefined;
}

export function codexHome(): string {
  const root = sandbox();
  return root ? path.join(root, '.codex') : process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

function trustedOwner(info: Stats): boolean {
  return (info.mode & 0o002) === 0 && (info.uid === 0 || info.uid === process.getuid?.());
}

function executableIdentity(file: string, target: string, info: Stats): string {
  return [file, target, info.dev, info.ino, info.mtimeMs, info.ctimeMs].join(':');
}

// Check again without yielding between the last lookup and spawn. Resolving
// Node or preparing a probe directory can give a CLI updater time to relink.
function unchanged({file, identity: expected}: Executable): boolean {
  try {
    const target = realpathSync.native(file);
    return executableIdentity(file, target, statSync(target)) === expected;
  } catch {
    return false;
  }
}

async function findExecutable(name: CommandName, home: string, bins: string[]): Promise<Executable | 'missing' | 'unknown'> {
  let status: 'missing' | 'unknown' = 'missing';
  for (const dir of bins) {
    try {
      const file = path.join(dir, name);
      const target = await fs.realpath(file);
      const info = await fs.stat(target);
      const trusted = !DESKTOP || (trustedTarget(name, target, home, bins) && trustedOwner(info) &&
        trustedOwner(await fs.stat(dir)) && trustedOwner(await fs.stat(path.dirname(target))));
      if (!info.isFile() || !trusted || dir.includes(path.delimiter)) {
        status = 'unknown';
        continue;
      }
      await fs.access(target, fs.constants.X_OK);
      // Volta and similar shims dispatch on argv[0]. Check the resolved target,
      // but launch the selected name and bind both paths to the login check.
      return {file, dir, identity: executableIdentity(file, target, info)};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') status = 'unknown';
    }
  }
  return status;
}

// --ignore-user-config leaves global instructions enabled in Codex. Keep sign-in
// in the CLI's own profile, but deny access to personal instructions and Cue's
// data. The only project material it needs is on stdin or in the turn folder.
export function providerProfile({home, config, videos, state}: {
  home: string; config: string; videos: string; state: string;
}): string {
  const profile = path.dirname(state);
  const privatePaths = [
    videos, state, ...['Local Storage','IndexedDB','Session Storage'].map(dir => path.join(profile, dir)),
    path.join(home, '.agents', 'skills'), path.join(config, 'skills'), path.join(config, 'commands'),
    ...['AGENTS.md','AGENTS.override.md','CLAUDE.md','CLAUDE.local.md'].map(name => path.join(config, name)),
  ];
  const denied = new Set<string>();
  for (const file of privatePaths) {
    denied.add(file);
    try {
      denied.add(realpathSync.native(file));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const filters = [...denied].map(file => '(subpath ' + JSON.stringify(file) + ')');
  return '(version 1)(allow default)(deny file-read* file-write* ' + filters.join(' ') + ')';
}

export function codexArgs(task: 'chat' | 'picture'): string[] {
  const disabled = ['shell_tool', 'apps', 'memories', 'plugins', 'browser_use'];
  if (DESKTOP) disabled.push('view_image', 'computer_use');
  return ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--no-subagents',
    '--sandbox', 'read-only', ...disabled.flatMap(name => ['--disable', name]),
    task === 'picture' ? '--enable' : '--disable', 'image_generation', '-c', 'web_search="disabled"'];
}

async function resolveTool(provider: Provider): Promise<Tool> {
  if (provider !== 'Claude' && provider !== 'Codex') throw new Error('Choose a supported agent.');
  const requestedHome = sandbox() ?? os.homedir();
  const home = DESKTOP ? await fs.realpath(requestedHome).catch(() => requestedHome) : requestedHome;
  const bins = DESKTOP ? await desktopBins(home) : (process.env.PATH ?? '').split(path.delimiter)
    .filter(dir => path.isAbsolute(dir) && path.resolve(dir) !== process.cwd() && !dir.endsWith('/node_modules/.bin'));
  const cli = await findExecutable(provider === 'Claude' ? 'claude' : 'codex', home, bins);
  if (typeof cli === 'string') throw new ProviderError(provider, cli);
  if (!DESKTOP) return {provider, cli, env: process.env};

  const env: NodeJS.ProcessEnv = {HOME: home, PATH: '/usr/bin:/bin'};
  // npm launchers use /usr/bin/env node. Verify that interpreter too, preferring
  // the matching installation. An unrelated project must never supply Node.
  const interpreter = await findExecutable('node', home, [cli.dir, ...bins]);
  const node = typeof interpreter === 'string' ? undefined : interpreter;
  if (node) env.PATH = node.dir + ':' + env.PATH;
  const config = provider === 'Claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME';
  for (const key of ['USER', 'LOGNAME', 'LANG', 'TMPDIR', ...(sandbox() ? [] : [config])]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const directory = env[config] ?? path.join(home, provider === 'Claude' ? '.claude' : '.codex');
  const profile = process.platform === 'darwin'
    ? providerProfile({home, config: path.resolve(directory), videos: VIDEOS, state: STATE})
    : undefined;
  return {provider, cli, node, env, profile};
}

function execute(tool: Tool, args: string[], {cwd, signal, timeout, input}: Command & {input?: string}): Promise<Result> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    if (DESKTOP && ((tool.node && !unchanged(tool.node)) || !unchanged(tool.cli))) {
      throw new ProviderError(tool.provider, 'unknown');
    }
    // npm wrappers can spawn the native CLI. Stop the whole process group together.
    const command = tool.profile ? '/usr/bin/sandbox-exec' : tool.cli.file;
    const launchArgs = tool.profile ? ['-p', tool.profile, tool.cli.file, ...args] : args;
    const child = spawn(command, launchArgs, {cwd, env: tool.env, detached: true, stdio: 'pipe'});
    let stdout = '';
    let stderr = '';
    let stopped = false;
    const killGroup = (): void => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    };
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      killGroup();
    };
    // A wrapper can exit before its worker, even with the worker's pipes open.
    child.once('exit', () => { if (!stopped) killGroup(); });
    signal.addEventListener('abort', stop, {once: true});
    const timer = setTimeout(stop, timeout);
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      if (stopped) return;
      stdout += data;
      if (stdout.length > (input === undefined ? 64_000 : 4_000_000)) stop();
    });
    child.stderr.setEncoding('utf8').on('data', (data: string) => { stderr = (stderr + data).slice(-4096); });
    child.stdin.on('error', () => {}); // reported on close if the CLI exited early
    child.once('error', () => reject(new ProviderError(tool.provider, 'unknown')));
    child.once('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(signal.reason);
      if (stopped) return reject(new ProviderFailure(tool.provider + ' took too long or returned too much output.'));
      resolve({code, stdout, stderr});
    });
    child.stdin.end(input);
  });
}

// These are local CLI status commands only. Their output can contain account
// details, so only the state leaves this module. Never probe alongside samples.
async function checkLogin(tool: Tool, signal: AbortSignal): Promise<ProviderStatus> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-status-'));
  try {
    const claude = tool.provider === 'Claude';
    const {code, stdout, stderr} = await execute(tool, [claude ? 'auth' : 'login', 'status'], {cwd, signal, timeout: 4000});
    if (claude) {
      const status = JSON.parse(stdout);
      if (code === 0 && status?.loggedIn === true) return 'ready';
      if (code === 1 && status?.loggedIn === false) return 'signed-out';
    } else {
      const message = stdout + '\n' + stderr;
      if (code === 0 && /^Logged in\b/im.test(message)) return 'ready';
      if (code === 1 && /^Not logged in\b/im.test(message)) return 'signed-out';
    }
    return 'unknown';
  } catch {
    signal.throwIfAborted();
    return 'unknown';
  } finally {
    await fs.rm(cwd, {recursive: true, force: true});
  }
}

export async function discoverProviders(request?: AbortSignal): Promise<ProviderAvailability> {
  const signal = request ? AbortSignal.any([request, shutdown.signal]) : shutdown.signal;
  const check = async (provider: Provider): Promise<ProviderStatus> => {
    try {
      return await checkLogin(await resolveTool(provider), signal);
    } catch (error) {
      signal.throwIfAborted();
      return error instanceof ProviderError ? error.status : 'unknown';
    }
  };
  signal.throwIfAborted();
  const [Claude, Codex] = await Promise.all([check('Claude'), check('Codex')]);
  return {Claude, Codex};
}

type Turn<T> = Command & {label: string; answer: (output: string) => T; beforeDispatch?: () => Promise<void>};

export async function runCli<T>(provider: Provider, args: string[], input: string, {cwd, signal: request, timeout, label, answer, beforeDispatch}: Turn<T>): Promise<T> {
  const signal = AbortSignal.any([request, shutdown.signal]);
  signal.throwIfAborted();
  const tool = await resolveTool(provider);
  if (DESKTOP) {
    const status = await checkLogin(tool, signal);
    if (status !== 'ready') throw new ProviderError(provider, status);
    // A self-update or symlink change during the probe invalidates the check.
    const current = await resolveTool(provider);
    if (current.cli.identity !== tool.cli.identity || current.node?.identity !== tool.node?.identity) {
      throw new ProviderError(provider, 'unknown');
    }
  }
  // A local login check can take seconds. No asynchronous work may intervene
  // between the consent check and execute's synchronous identity check and spawn.
  if (beforeDispatch) await beforeDispatch();
  const line = DESKTOP && input.endsWith('\n') ? input : input + '\n';
  const {code, stdout, stderr} = await execute(tool, args, {cwd, signal, timeout, input: line});
  signal.throwIfAborted();
  try {
    const result = answer(stdout);
    if (code === 0) return result;
  } catch {
    // Error events, stderr and even JSON parse failures may contain private text.
  }
  const failure = stderr + '\n' + stdout.slice(-4096);
  if (/not logged in|sign in again|\b401\b|unauthorized|invalid api key|token (?:has )?expired|run \/login/i.test(failure)) {
    throw new ProviderError(provider, 'signed-out');
  }
  if (/usage limit/i.test(failure)) throw new ProviderFailure(label + ' stopped. You hit your usage limit.');
  throw new ProviderFailure(label + ' stopped. Check the CLI in Terminal and try again.');
}
