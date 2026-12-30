// Launch via NSWorkspace, as on a Mac without a terminal's PATH. Test homes contain only status fixtures.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {connectPage, sleep} from './cdp.mjs';
import {cueRequest, defaultApp, desktopControls, desktopSample, makeCueRoot, verifyNumberedShots} from './desktop-test.mjs';
import {exportDesktopCut} from './desktop-motion.mjs';

const app = await realpath(process.argv[2] ?? defaultApp);
const fixture = await readFile(new URL('./desktop-agent-cli.mjs',import.meta.url),'utf8');
// Keep a handle on exactly this instance so teardown can't close a creator's other windows.
const launcher = `
import AppKit

let bundle = URL(fileURLWithPath: CommandLine.arguments[1])
guard Bundle(url: bundle)?.bundleIdentifier == "com.aaf1007.cue" else { exit(1) }
let root = CommandLine.arguments[2]
let config = NSWorkspace.OpenConfiguration()
config.activates = false
config.hides = true
config.createsNewApplicationInstance = true
config.addsToRecentItems = false
config.arguments = ["--mute-audio", "--no-first-run", "--remote-debugging-port=0"]
config.environment = ["HOME":root,"CUE_TEST_ROOT":root,"TMPDIR":root,"PATH":"/usr/bin:/bin","LANG":"en_US.UTF-8"]
let task: NSRunningApplication = try await NSWorkspace.shared.openApplication(at: bundle, configuration: config)
for _ in 0..<400 {
  if task.isTerminated || task.isFinishedLaunching { break }
  try await Task.sleep(nanoseconds: 50_000_000)
}
guard !task.isTerminated, task.bundleIdentifier == "com.aaf1007.cue", task.bundleURL?.path == bundle.path else { exit(2) }
_ = readLine()
let requested = Date()
if !task.isTerminated { task.terminate() }
for _ in 0..<400 {
  if task.isTerminated {
    print("Test instance exited in", Int(Date().timeIntervalSince(requested) * 1000), "ms")
    exit(0)
  }
  try await Task.sleep(nanoseconds: 50_000_000)
}
exit(3)
`;

async function windowTarget(root, proc) {
  const until = Date.now()+60000;
  let failure;
  while (Date.now() < until && proc.exitCode === null && !proc.signalCode) {
    try {
      const [port, socket] = (await readFile(path.join(root,'userData/DevToolsActivePort'),'utf8')).trim().split('\n');
      if (!/^\d+$/.test(port) || !socket?.startsWith('/devtools/browser/')) {
        await sleep(60);
        continue;
      }
      const read = name => fetch('http://127.0.0.1:'+port+'/json/'+name, {signal:AbortSignal.timeout(2000)}).then(r=>r.json());
      const instance = await read('version');
      assert.equal(new URL(instance.webSocketDebuggerUrl).pathname,socket);
      const target = (await read('list')).find(t=>t.type==='page' && t.url==='cue://app/');
      if (target) return target;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.cause?.code !== 'ECONNREFUSED' && error.name !== 'TimeoutError') throw error;
      failure = error;
    }
    await sleep(60);
  }
  throw new Error('Cue did not open its isolated window through Launch Services.', {cause:failure});
}

// Follow the eight-second practice cut from a new window through the first MP4.
// No chat, prepared project, injected edits or developer PATH in this workflow.
async function firstCut(page, root) {
  await page.viewport(1440, 855);
  await page.choose('.nv-add', desktopSample(root));
  await page.waitFor('document.querySelector(".nv-page").innerText.includes("Numbered source.mp4")');
  await page.press('.nv-create');
  await page.press('button[aria-label="Find a moment"]');
  await page.press('.cm-source');
  for (const [edge, value] of [['In', '5'], ['Out', '13']]) {
    await page.press('[aria-label="' + edge + ' seconds"]');
    await page.key('a', 4, ['selectAll']);
    await page.type(value);
  }
  await page.press('.cm-play button');
  await page.waitFor(`(() => {
    const video = document.querySelector('.cm-audition video');
    return video && !video.seeking && !video.paused && video.currentTime > 5 && video.currentTime < 13;
  })()`, {what: 'Play range inside the green section'});
  await page.press('.cm-audition .cue-primary');
  const clean = '!__studio.dirty && !__studio.saving';
  const correct = '__studio.edit.clips.length === 1 && __studio.edit.clips[0].in === 5 && __studio.edit.clips[0].out === 13';
  await page.waitFor(correct + ' && ' + clean);
  await page.press('.cue-video-bar [aria-label="Show tracks"]');
  const edge = await page.point('[data-clip-id] .handle.r');
  await page.drag(edge.x, edge.y, edge.x - 36, edge.y);
  await page.waitFor('__studio.edit.clips[0].out < 13 && ' + clean);
  await page.key('z', 4);
  await page.waitFor(correct + ' && ' + clean);
  const {videos} = await cueRequest(page, '/api/desktop/library');
  assert.equal(videos.length, 1);
  const id = videos[0].id;
  const file = await exportDesktopCut(page, '/api/project/' + id, path.join(root, 'videos', id));
  verifyNumberedShots(file, [{frames: 240, channel: 1, hz: 640}]);
  console.log('ok    Manual trim, Undo and export with neither tool produced exactly eight seconds of green with audio');
}

async function check(executable, names) {
  const root = await makeCueRoot();
  const bin = path.join(root,'.local/bin');
  await mkdir(bin,{recursive:true});
  await writeFile(path.join(root,'calls.jsonl'),'');
  for (const name of names) await writeFile(path.join(bin,name),'#!'+process.execPath+'\n'+fixture,{mode:0o700});
  // The launcher can pass on developer flags like ELECTRON_RUN_AS_NODE to a GUI application.
  const proc = spawn(executable,[app,root],{
    env:{PATH:'/usr/bin:/bin', HOME:root, TMPDIR:root, LANG:'en_US.UTF-8', CUE_TEST_ROOT:root},
    stdio:['pipe','inherit','inherit'],
  });
  const done = once(proc,'close');
  let page;
  try {
    const target = await windowTarget(root,proc);
    page = desktopControls(await connectPage({page:target,proc,discard:async()=>{}}));
    await page.press('.welcome-link');
    const provider = names.includes('codex') ? 'Codex' : 'Claude';
    const status = names.length ? 'ready' : 'missing';
    const account = '.welcome-provider[data-provider=' + provider + ']';
    await page.waitFor('!!document.querySelector(' + JSON.stringify(account + ' [data-status=' + status + ']') + ')');
    if (names.length) {
      await page.press(account);
      await page.press('.welcome-primary');
      await page.press('[data-step=privacy] .welcome-primary');
    } else {
      await page.press('.welcome-skip');
    }
    await page.waitFor('document.querySelector(".cue-desktop")?.dataset.view==="new"');
    assert.equal((await cueRequest(page,'/api/desktop/storage')).location,root);
    assert.deepEqual(await cueRequest(page,'/api/agents'),{
      Claude:names.includes('claude')?'ready':'missing',
      Codex:names.includes('codex')?'ready':'missing',
    });
    if (names.length === 0) await firstCut(page, root);
    const calls = (await readFile(path.join(root,'calls.jsonl'),'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
    assert.deepEqual(new Set(calls.map(call=>call.provider)), new Set(names));
    assert.ok(calls.every(call=>call.status && !call.input && !call.files.length));
    assert.deepEqual(page.errors,[]);
  } finally {
    await page?.close();
    proc.stdin.end();
    const [code] = await done;
    assert.equal(code,0,'The test instance did not quit normally. Check '+root);
    await rm(root,{recursive:true,force:true,maxRetries:5});
  }
  console.log('ok    Launch Services found', names.join(' and ') || 'neither tool', 'with no project content sent');
}

// Build once. The four new homes share no caches, profiles or installed CLIs.
const tools = await makeCueRoot();
try {
  const script = path.join(tools,'launch.swift');
  const executable = path.join(tools,'launch');
  await writeFile(script, launcher);
  execFileSync('/usr/bin/swiftc',[script,'-o',executable],{timeout:90000});
  for (const names of [[], ['claude'], ['codex'], ['claude','codex']]) await check(executable,names);
} finally {
  await rm(tools,{recursive:true,force:true,maxRetries:5});
}
