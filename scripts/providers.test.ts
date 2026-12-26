// Only temporary installations may run, even on a Mac with both CLIs installed.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, {after, afterEach, beforeEach, mock, type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {MODELS, type StudioModel} from '../shared/assistant.ts';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cue "providers"-')));
after(() => fs.rm(root, {recursive: true, force: true}));
const originalSpawn = childProcess.spawn;
const exec = promisify(childProcess.execFile);
const browserEnv = {HTTPS_PROXY: 'https://proxy.invalid', ANTHROPIC_API_KEY: 'synthetic-a', OPENAI_API_KEY: 'synthetic-b'};
const realpath = fs.realpath;
let home: string;
let bin: string;
let decoy: string;
let log: string;
const prompt = 'private draft';
const reply = {
  claude: {type: 'result', result: 'claude answer'},
  codex: {type: 'item.completed', item: {type: 'agent_message', text: 'codex answer'}},
};
type Cli = keyof typeof reply;
type Call = {name: Cli; args: string[]; input: string; cwd: string; files: string[]; env: string[]};

afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
});

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(root, 'home-'));
  bin = path.join(home, '.local/bin');
  decoy = path.join(home, 'project/bin');
  log = path.join(home, 'calls');
  await fs.writeFile(log, '');
  process.env.HOME = home;
  process.env.PATH = decoy;
  process.env.TMPDIR = root;
  process.env.CUE_DESKTOP_ROOT = path.join(home, 'Cue.app');
  process.env.STUDIO_STATE = path.join(home, 'state');
  delete process.env.CUE_TEST_ROOT;
  process.env.STUDIO_REPO = path.join(home, 'project');
  process.env.CODEX_HOME = path.join(home, '.codex');
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  process.env.CUE_TEST_SECRET = 'never forward';
  Object.assign(process.env, browserEnv);
  // Hide system installations and independently guard every child launch.
  mock.method(fs, 'realpath', async (file: string) => {
    if (!file.startsWith(root + '/')) throw Object.assign(new Error('outside sandbox'), {code: 'ENOENT'});
    return realpath(file);
  });
  mock.method(childProcess, 'spawn', (file: string, args: string[], options: childProcess.SpawnOptions) => {
    // On macOS Cue restricts the child before exec. The executable must still
    // be one of this test's temporary installations.
    if (file === '/usr/bin/sandbox-exec') {
      assert.equal(args[0], '-p');
      assert.ok(args[2].startsWith(root + '/'), 'unexpected CLI launch');
    } else assert.ok(file.startsWith(root + '/'), 'unexpected launch: ' + file);
    return originalSpawn(file, args, options);
  });
  syncBuiltinESMExports();
});

async function install(name: Cli, {directory = bin, status, send, shebang = process.execPath}: {
  directory?: string; status?: string; send?: string; shebang?: string;
} = {}): Promise<string> {
  await fs.mkdir(directory, {recursive: true});
  const file = path.join(directory, name);
  const ready = name === 'claude' ? 'console.log(JSON.stringify({loggedIn:true,email:"private@example.org"}))' : 'console.error("Logged in using ChatGPT")';
  await fs.writeFile(file, `#!${shebang}
const fs = require('node:fs');
const args = process.argv.slice(2);
const input = fs.readFileSync(0, "utf8");
const cwd = process.cwd();
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({name:"${name}", args, input, cwd, files:fs.readdirSync(cwd), env:Object.keys(process.env)}) + "\\n");
if (args[1] === "status") {
  ${status ?? ready}
} else {
  ${send ?? `console.log(JSON.stringify(${JSON.stringify(reply[name])}))`}
}
`, {mode: 0o755});
  return file;
}

async function calls(): Promise<Call[]> {
  return (await fs.readFile(log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
}

async function ask(provider: StudioModel['provider'], signal = new AbortController().signal): Promise<string> {
  const {runProvider} = await import('../server/assistantProvider.ts');
  return runProvider({model: MODELS.find(model => model.provider === provider)!, prompt, samples: [], signal});
}

function isolatedEnv(): NodeJS.ProcessEnv {
  return {HOME: home, TMPDIR: root, PATH: bin, STUDIO_REPO: home, STUDIO_STATE: path.join(home, 'state'), STUDIO_PORT: '0'};
}

const browserTurn = `
  import {runProvider} from './server/assistantProvider.ts';
  import {MODELS} from './shared/assistant.ts';
  const ask = provider => runProvider({
    model: MODELS.find(model => model.provider === provider), prompt: 'test', samples: [], signal: new AbortController().signal,
  });
`;

test('browser turns inherit proxy and provider credentials without an extra login check', async () => {
  await install('claude');
  await install('codex');
  await exec(process.execPath, ['--input-type=module', '-e', browserTurn + 'await ask("Claude"); await ask("Codex");'],
    {env: {...isolatedEnv(), ...browserEnv}});
  const attempts = await calls();
  assert.deepEqual(attempts.map(call => call.input), ['test\n', 'test\n']);
  for (const call of attempts) {
    for (const key of Object.keys(browserEnv)) assert.ok(call.env.includes(key), key);
  }
});

test('a native launcher receives the selected path in argv[0] even through a symlink', async () => {
  await fs.mkdir(bin, {recursive: true});
  const launcher = path.join(bin, 'codex');
  await fs.symlink(process.execPath, launcher);
  const {stdout} = await exec(process.execPath, ['--input-type=module', '-e', `
    import {runCli} from './server/providers.ts';
    const name = await runCli('Codex', ['-p', 'process.argv0'], '', {
      cwd: process.env.HOME, signal: new AbortController().signal, timeout: 4000, label: 'Codex', answer: output => output,
    });
    process.stdout.write(name);
  `], {env: isolatedEnv()});
  assert.equal(stdout.trim(), launcher);
});

for (const [provider, name] of [['Claude', 'claude'], ['Codex', 'codex']] as const) {
  test('Finder launches only the selected ' + provider + ', ignoring a spoofed PATH', async () => {
    await install('claude');
    await install('codex');
    await install(name, {directory: decoy, send: 'console.log("spoof")'});
    assert.equal(await ask(provider), name + ' answer');
    const attempts = await calls();
    assert.deepEqual(attempts.map(call => call.name), [name, name]);
    assert.deepEqual(attempts.map(call => call.input), ['', prompt + '\n']);
    assert.equal(attempts[1].args.includes(prompt), false);
    for (const attempt of attempts) {
      for (const key of ['CUE_TEST_SECRET', ...Object.keys(browserEnv)]) assert.equal(attempt.env.includes(key), false, key);
    }
  });

  test(provider + ' sees its prompt but cannot read Cue files or pull personal instructions into that prompt',
    {skip: process.platform !== 'darwin'}, async () => {
      const {VIDEOS, STATE} = await import('../server/paths.ts');
      for (const dir of [VIDEOS, STATE]) assert.ok(dir.startsWith(root + '/'));
      const config = path.join(home, 'Provider settings (custom)');
      process.env[provider === 'Codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'] = config;
      const files = [
        path.join(VIDEOS,'project','edit.json'), path.join(STATE,'context'),
        path.join(path.dirname(STATE),'Local Storage','history'),
        path.join(config,'skills','agent','SKILL.md'), path.join(home,'.agents','skills','local','SKILL.md'),
        path.join(config,'AGENTS.override.md'), path.join(config,'AGENTS.md'), path.join(config,'CLAUDE.md'),
      ];
      for (const file of files) {
        await fs.mkdir(path.dirname(file),{recursive:true});
        await fs.writeFile(file,'outside the reviewed message');
      }
      const check = `
        for (const file of ${JSON.stringify(files)}) {
          try { fs.readFileSync(file); process.exit(31); }
          catch (error) { if (!['EPERM','EACCES'].includes(error.code)) throw error; }
        }
      `;
      const ready = name === 'claude' ? 'console.log(JSON.stringify({loggedIn:true}))' : 'console.error("Logged in")';
      await install(name,{status:check + ready, send:check + 'console.log(JSON.stringify(' + JSON.stringify(reply[name]) + '))'});
      assert.equal(await ask(provider), name + ' answer');
      const records = await calls();
      assert.equal(records[1].input, prompt + '\n');
      if (name === 'codex') {
        const args = records[1].args;
        for (const feature of ['view_image', 'computer_use']) assert.ok(args.some((arg,i) => arg === '--disable' && args[i+1] === feature));
      }
    });

  test('a missing ' + provider + ' never sends to the other agent', async () => {
    await install(name === 'claude' ? 'codex' : 'claude');
    await assert.rejects(ask(provider), /install/i);
    assert.deepEqual(await calls(), []);
  });
}

test('Check again sees installs and removals without a restart and never sends project data', async () => {
  const {discoverProviders} = await import('../server/providers.ts');
  assert.deepEqual(await discoverProviders(), {Claude: 'missing', Codex: 'missing'});
  const claude = await install('claude');
  assert.deepEqual(await discoverProviders(), {Claude: 'ready', Codex: 'missing'});
  await install('codex');
  assert.deepEqual(await discoverProviders(), {Claude: 'ready', Codex: 'ready'});
  await fs.unlink(claude);
  assert.deepEqual(await discoverProviders(), {Claude: 'missing', Codex: 'ready'});
  const checks = await calls();
  assert.equal(checks.length, 4);
  for (const check of checks) {
    assert.deepEqual(check.args, [check.name === 'claude' ? 'auth' : 'login', 'status']);
    assert.deepEqual(check.input, '');
    assert.deepEqual(check.files, []);
    assert.equal(check.env.includes('CUE_TEST_SECRET'), false);
    assert.equal(check.env.includes('STUDIO_REPO'), false);
    assert.equal(check.env.includes(check.name === 'claude' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'), false);
    await assert.rejects(fs.stat(check.cwd), {code: 'ENOENT'});
  }
});

test('signed out is distinct from absent, and a rejected sign-in receives no draft', async () => {
  const {discoverProviders} = await import('../server/providers.ts');
  await install('claude', {status: 'console.log(JSON.stringify({loggedIn:false})); process.exitCode=1'});
  await install('codex', {status: 'console.error("Not logged in"); process.exitCode=1'});
  assert.deepEqual(await discoverProviders(), {Claude: 'signed-out', Codex: 'signed-out'});
  await assert.rejects(ask('Codex'), /sign in.*Codex/i);
  await assert.rejects(ask('Claude'), /sign in.*Claude/i);
  assert.deepEqual((await calls()).map(call => call.input), ['', '', '', '']);
});

test('an unsupported status or a broken CLI cannot leak output or trigger a send', async () => {
  const {discoverProviders} = await import('../server/providers.ts');
  await install('claude', {status: 'console.log("private@example.org")'});
  await install('codex', {status: 'console.error("private@example.org"); process.exitCode=1'});
  assert.deepEqual(await discoverProviders(), {Claude: 'unknown', Codex: 'unknown'});
  await assert.rejects(ask('Claude'), /check.*Claude/i);
  assert.equal((await calls()).length, 3);
});

for (const location of ['.nvm/versions/node/v22.14.0/bin', '.local/share/vite-plus/js_runtime/node/26.15.1/bin', 'Library/Application Support/fnm/node-versions/v22.14.0/installation/bin']) {
  test('a Node shebang resolves with an empty GUI path in ' + location, async () => {
    const {discoverProviders} = await import('../server/providers.ts');
    process.env.PATH = '';
    const directory = path.join(home, location);
    await install('codex', {directory, shebang: '/usr/bin/env node'});
    await fs.writeFile(path.join(directory, 'node'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, {mode: 0o755});
    assert.deepEqual(await discoverProviders(), {Claude: 'missing', Codex: 'ready'});
    assert.equal(await ask('Codex'), 'codex answer');
  });
}

test('cancellation before dispatch launches nothing', async () => {
  await install('claude');
  await assert.rejects(ask('Claude', AbortSignal.abort()), {name: 'AbortError'});
  assert.deepEqual(await calls(), []);
});

test('an expired login during a turn is actionable, private and never retried', async () => {
  await install('codex', {send: 'console.error("401 Unauthorized: private@example.org"); process.exitCode=1'});
  await install('claude');
  await assert.rejects(ask('Codex'), (error: Error) => {
    assert.match(error.message, /sign in.*Codex/i);
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
  assert.deepEqual((await calls()).map(call => call.name), ['codex', 'codex']);
});

test('aborting a running turn stops it and discards the working directory', async () => {
  await install('claude', {send: 'setTimeout(() => process.exit(1), 5000)'});
  const abort = new AbortController();
  const result = assert.rejects(ask('Claude', abort.signal), {name: 'AbortError'});
  for (let i = 0; i < 100 && (await calls()).length < 2; i++) await delay(20);
  abort.abort();
  await result;
  const attempts = await calls();
  assert.equal(attempts.length, 2);
  await assert.rejects(fs.stat(attempts[1].cwd), {code: 'ENOENT'});
});

// The wrapper and its child both ignore SIGTERM. Independent stdio lets an
// orphan keep working even when the server closes every pipe.
async function installWrapper(): Promise<void> {
  const worker = `
    process.on('SIGTERM', () => {});
    require('node:fs').writeFileSync(${JSON.stringify(path.join(home, 'pids'))}, JSON.stringify([Number(process.argv[1]), process.pid]));
    setTimeout(() => {}, 20000);
  `;
  await install('codex', {send: `
    process.on('SIGTERM', () => {});
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(worker)}, String(process.pid)], {stdio: 'ignore'});
  `});
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

async function runningGroup(t: TestContext): Promise<number[]> {
  const file = path.join(home, 'pids');
  for (let i = 0; i < 750; i++) {
    const pids = await fs.readFile(file, 'utf8').catch(() => '');
    if (!pids) {
      await delay(20);
      continue;
    }
    const group: number[] = JSON.parse(pids);
    t.after(() => {
      for (const pid of group) if (alive(pid)) process.kill(pid, 'SIGKILL');
    });
    assert.ok(group.every(alive));
    return group;
  }
  assert.fail('The synthetic CLI did not start');
}

async function assertStopped(group: number[]): Promise<void> {
  for (let i = 0; i < 50 && group.some(alive); i++) await delay(20);
  assert.deepEqual(group.filter(alive), [], 'CLI processes survived shutdown');
}

test('cancellation stops both the wrapper and its worker', async t => {
  await installWrapper();
  const abort = new AbortController();
  const result = assert.rejects(ask('Codex', abort.signal), {name: 'AbortError'});
  const group = await runningGroup(t);
  abort.abort();
  await result;
  await assertStopped(group);
});

test('an early wrapper exit cannot leave a billable worker behind', async t => {
  await installWrapper();
  const result = assert.rejects(ask('Codex'), /stopped/i);
  const group = await runningGroup(t);
  process.kill(group[0], 'SIGKILL');
  await result;
  await assertStopped(group);
});

for (const how of ['SIGINT', 'SIGTERM', 'exit', 'shutdown'] as const) {
  test(how + ' stops an active CLI and its worker', async t => {
    await installWrapper();
    const env = isolatedEnv();
    const desktop = how === 'shutdown';
    if (desktop) {
      env.CUE_TEST_ROOT = home;
      env.CUE_DESKTOP_ROOT = path.join(home, 'desktop/Cue.app');
      await fs.writeFile(path.join(home, '.cue-test-root'), 'isolated\n');
      await fs.mkdir(path.join(env.CUE_DESKTOP_ROOT, 'ui'), {recursive: true});
      await fs.writeFile(path.join(env.CUE_DESKTOP_ROOT, 'ui/index.html'), '<html></html>');
      await fs.mkdir(path.join(home, 'videos/demo/raw'), {recursive:true});
      await fs.writeFile(path.join(home, 'videos/demo/edit.json'),
        JSON.stringify({version: 2, width: 1080, height: 1920, fps: 30, clips: [], texts: []}));
    }
    // Stand in for Electron's utility process API and hold a real request open
    // until the host asks the server to quit.
    const program = desktop ? `
      process.parentPort = {
        on: (name, listener) => process.on(name, data => listener({data})),
        postMessage: ({port, token}) => fetch('http://127.0.0.1:' + port + '/api/project/demo/pictures/made', {
          method: 'POST', headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
          body: JSON.stringify({words: 'test', shape: 'wide'}),
        }),
      };
      await import('./server/index.ts');
    ` : browserTurn + `
      process.once('message', () => process.exit(0));
      await ask('Codex');
    `;
    const child = originalSpawn(process.execPath, ['--input-type=module', '-e', program],
      {env, stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
    const exited = once(child, 'exit');
    t.after(async () => { child.kill('SIGKILL'); await exited; });
    const group = await runningGroup(t);
    if (how === 'exit' || desktop) child.send(how);
    else child.kill(how);
    const outcome = await Promise.race([exited, delay(2200, null, {ref: false})]);
    assert.ok(outcome, 'server did not quit before the host kill deadline');
    assert.deepEqual(outcome, desktop || how === 'exit' ? [0, null] : [null, how]);
    await assertStopped(group);
  });
}

test('finishing repeated turns leaves no per-turn shutdown listeners', async () => {
  await install('claude');
  const counts = () => ['exit', 'SIGINT', 'SIGTERM'].map(event => process.listenerCount(event));
  await ask('Claude');
  const initial = counts();
  await Promise.all(Array.from({length: 4}, () => ask('Claude')));
  assert.deepEqual(counts(), initial);
});

test('a native Claude symlink is supported but a symlink into a project is refused', async () => {
  const {discoverProviders} = await import('../server/providers.ts');
  const native = await install('claude', {directory: path.join(home, '.local/share/claude/versions')});
  const spoof = await install('codex', {directory: decoy});
  await fs.mkdir(bin, {recursive: true});
  await fs.symlink(native, path.join(bin, 'claude'));
  await fs.symlink(spoof, path.join(bin, 'codex'));
  assert.deepEqual(await discoverProviders(), {Claude: 'ready', Codex: 'unknown'});
  assert.deepEqual((await calls()).map(call => call.name), ['claude']);
});

test('an env node launcher never runs a project interpreter through a symlink', async () => {
  const {discoverProviders} = await import('../server/providers.ts');
  await install('codex', {shebang: '/usr/bin/env node'});
  await fs.mkdir(decoy, {recursive: true});
  const badNode = path.join(decoy, 'node');
  await fs.writeFile(badNode, '#!/bin/sh\necho "Logged in using ChatGPT"\n', {mode: 0o755});
  await fs.symlink(badNode, path.join(bin, 'node'));
  assert.deepEqual(await discoverProviders(), {Claude: 'missing', Codex: 'unknown'});
});

test('a non-executable file, a directory and a broken link are never run', async () => {
  const {discoverProviders} = await import('../server/providers.ts');
  await fs.chmod(await install('claude'), 0o644);
  await fs.mkdir(path.join(bin, 'codex'));
  assert.deepEqual(await discoverProviders(), {Claude: 'unknown', Codex: 'unknown'});
  await fs.rmdir(path.join(bin, 'codex'));
  await fs.symlink(path.join(bin, 'gone'), path.join(bin, 'codex'));
  assert.deepEqual(await discoverProviders(), {Claude: 'unknown', Codex: 'missing'});
  assert.deepEqual(await calls(), []);
});

test('status times out independently of the other provider, even if it ignores SIGTERM', async t => {
  const {discoverProviders} = await import('../server/providers.ts');
  await install('claude', {status: 'process.on("SIGTERM", () => {}); setTimeout(() => {}, 15000)'});
  await install('codex');
  t.mock.timers.enable({apis: ['setTimeout']});
  const checking = discoverProviders();
  for (let i = 0; i < 100 && (await calls()).length < 2; i++) await delay(20);
  await delay(100);
  t.mock.timers.tick(5000);
  assert.deepEqual(await checking, {Claude: 'unknown', Codex: 'ready'});
});

test('picture creation uses only Codex and keeps the description off the command line', async () => {
  const {makePicture} = await import('../server/pictureMaker.ts');
  await install('claude');
  await install('codex', {send: 'console.log(JSON.stringify({type:"error", message:"You hit your usage limit."})); process.exitCode=1'});
  await assert.rejects(makePicture('test', prompt, 'wide', new AbortController().signal), /^Error: Codex stopped\. You hit your usage limit\.$/);
  const attempts = await calls();
  assert.deepEqual(attempts.map(call => call.name), ['codex', 'codex']);
  assert.equal(attempts[0].input, '');
  assert.ok(attempts[1].input.includes(prompt));
  assert.ok(attempts[1].args.includes('image_generation'));
  assert.ok(!attempts[1].args.join(' ').includes(prompt));
});

async function sandboxHome(): Promise<string> {
  const sandbox = path.join(home, 'test library');
  await fs.mkdir(sandbox);
  await fs.writeFile(path.join(sandbox, '.cue-test-root'), 'isolated\n');
  process.env.CUE_TEST_ROOT = sandbox;
  return sandbox;
}

test('a sandboxed desktop run never checks the developer’s installed accounts', async () => {
  const {discoverProviders} = await import('../server/providers.ts');
  await install('claude');
  const sandbox = await sandboxHome();
  assert.deepEqual(await discoverProviders(), {Claude: 'missing', Codex: 'missing'});
  await install('codex', {directory: path.join(sandbox, '.local/bin')});
  assert.deepEqual(await discoverProviders(), {Claude: 'missing', Codex: 'ready'});
  const attempts = await calls();
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].env.includes('CODEX_HOME'), false);
});

for (const layout of ['default', 'custom', 'sandbox']) {
  test('a native Codex link works from the ' + layout + ' Codex home', async () => {
    const directory = layout === 'sandbox' ? await sandboxHome() : home;
    const config = layout === 'custom' ? path.join(home, 'Codex "config"') : path.join(directory, '.codex');
    if (layout === 'default') delete process.env.CODEX_HOME;
    if (layout === 'custom') process.env.CODEX_HOME = config;
    const native = await install('codex', {directory: path.join(config, 'packages/standalone/1.2.3/bin')});
    const launchers = path.join(directory, '.local/bin');
    await fs.mkdir(launchers, {recursive: true});
    await fs.symlink(native, path.join(launchers, 'codex'));
    assert.equal(await ask('Codex'), 'codex answer');
    assert.deepEqual((await calls()).map(call => call.input), ['', prompt + '\n']);
  });
}

test('Codex standalone trust does not extend to other packages, providers or an escaped link', async () => {
  const {discoverProviders} = await import('../server/providers.ts');
  const config = path.join(home, '.codex/packages');
  const standalone = path.join(config, 'standalone');
  await fs.mkdir(bin, {recursive: true});
  await fs.symlink(await install('claude', {directory: standalone}), path.join(bin, 'claude'));
  const codex = path.join(bin, 'codex');
  await fs.symlink(await install('codex', {directory: path.join(config, 'standalone-copy')}), codex);
  assert.deepEqual(await discoverProviders(), {Claude: 'unknown', Codex: 'unknown'});
  await fs.unlink(codex);
  await fs.symlink(await install('codex', {directory: decoy}), path.join(standalone, 'codex'));
  await fs.symlink(path.join(standalone, 'codex'), codex);
  assert.deepEqual(await discoverProviders(), {Claude: 'unknown', Codex: 'unknown'});
  assert.deepEqual(await calls(), []);
});

test('a Volta script sees the original launcher name during login and dispatch', async () => {
  const directory = path.join(home, '.volta/bin');
  const launcher = await install('codex', {
    status: 'if (process.argv[1].endsWith("/codex")) console.error("Logged in");',
    send: 'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:process.argv[1]}}))',
  });
  await fs.mkdir(directory, {recursive: true});
  const shim = path.join(directory, 'volta-shim');
  await fs.rename(launcher, shim);
  const selected = path.join(directory, 'codex');
  await fs.symlink(shim, selected);
  assert.equal(await ask('Codex'), selected);
});

test('an executable in a world-writable installation directory is unsafe', async () => {
  const {discoverProviders} = await import('../server/providers.ts');
  await install('claude');
  await fs.chmod(bin, 0o777);
  assert.deepEqual(await discoverProviders(), {Claude: 'unknown', Codex: 'missing'});
  assert.deepEqual(await calls(), []);
});

test('a replacement CLI cannot inherit a login check and receive the draft', async () => {
  const pathToNew = await install('codex', {directory: decoy});
  await install('codex', {status: `fs.renameSync(${JSON.stringify(pathToNew)}, process.argv[1]); console.error("Logged in using ChatGPT")`});
  await assert.rejects(ask('Codex'), /check.*Codex/i);
  assert.deepEqual((await calls()).map(call => call.input), ['']);
});

test('a launcher retargeted while checking the Node interpreter cannot receive the draft', async () => {
  const native = await install('codex', {directory: path.join(home, '.codex/packages/standalone')});
  const replacement = await install('codex', {directory: decoy});
  await fs.mkdir(bin, {recursive: true});
  const launcher = path.join(bin, 'codex');
  await fs.symlink(native, launcher);
  const node = path.join(bin, 'node');
  await fs.writeFile(node, '', {mode: 0o755});
  const access = fs.access;
  let checks = 0;
  mock.method(fs, 'access', async (file: string, mode: number) => {
    await access(file, mode);
    if (file !== node || ++checks !== 2) return;
    await fs.unlink(launcher);
    await fs.symlink(replacement, launcher);
  });
  await assert.rejects(ask('Codex'), /check.*Codex/i);
  assert.deepEqual((await calls()).map(call => call.input), ['']);
});

test('cancel during sign-in check prevents dispatch and cleans the probe folder', async () => {
  await install('codex', {status: 'setTimeout(() => process.exit(1), 5000)'});
  const abort = new AbortController();
  const result = assert.rejects(ask('Codex', abort.signal), {name: 'AbortError'});
  for (let i = 0; i < 100 && !(await calls()).length; i++) await delay(20);
  abort.abort();
  await result;
  const attempts = await calls();
  assert.deepEqual(attempts.map(call => call.input), ['']);
  await assert.rejects(fs.stat(attempts[0].cwd), {code: 'ENOENT'});
});
