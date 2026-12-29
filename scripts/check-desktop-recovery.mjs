// node scripts/check-desktop-recovery.mjs [--staged]
import assert from 'node:assert/strict';
import {chmod, readdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {desktopSample, makeCueRoot, pressText, startCue} from './desktop-test.mjs';

const staged = process.argv.includes('--staged');
const root = await makeCueRoot();
const clean = '!__studio.dirty && !__studio.saving';
const preview = 'document.querySelector(".player-wrap video")?.readyState >= 2';
const dialog = 'dialog.cue-recovery[open]';
const quote = JSON.stringify;
const draft = video => `JSON.parse(localStorage.getItem(${quote('studio.recovery.' + video.id)}))`;
const editPath = video => path.join(root, 'videos', video.id, 'edit.json');
const disk = video => readFile(editPath(video), 'utf8');
const recent = video => `.cue-recent button[aria-label^="${video.title} ·"]`;
let page;
let interrupted;

// startCue owns the process until it returns. If stopped during launch, clean up as soon as it does.
function stop(reason) {
  interrupted = new Error(reason);
  page?.proc.kill('SIGKILL');
}

async function launch() {
  if (interrupted) throw interrupted;
  page = await startCue({root, staged});
  if (interrupted) throw interrupted;
  assert.equal(await page.evaluate('location.href'), 'cue://app/');
  await page.viewport(1440, 855);
}

async function close() {
  await page.close();
  assert.deepEqual(page.dialogs, []);
  assert.deepEqual(page.errors, []);
  page = undefined;
}

const button = (scope, name) => pressText(page, scope + ' button', name);

async function type(selector, text) {
  await page.press(selector);
  await page.key('a', 4, ['selectAll']);
  await page.type(text);
}

async function editor(video) {
  await page.waitFor(`document.querySelector('.cue-path strong')?.innerText === ${quote(video.title)}
    && document.querySelector('.cue-workspace .edit:not(.edit-loading)') && !!window.__studio?.edit`,
    {what: 'editor for ' + video.title});
}

async function create(kind, body) {
  return page.evaluate(`fetch('/api/desktop/${kind}', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(${quote(body)})
  }).then(async response => {
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  })`);
}

async function setup() {
  await page.choose('.nv-add', desktopSample(root));
  await type('[aria-label="Video title"]', 'Opening cut');
  await page.press('.nv-create');
  await editor({title: 'Opening cut'});
  const {videos: [video]} = await page.evaluate('fetch("/api/desktop/library").then(r => r.json())');
  assert.match(video.id, /^v-[a-f0-9-]+$/);
  assert.equal(video.title, 'Opening cut');
  assert.equal(video.mediaIds.length, 1);
  await page.press('[aria-label="Find a moment"]');
  await page.press('.cm-source');
  await type('[aria-label="In seconds"]', '5');
  await type('[aria-label="Out seconds"]', '13');
  await page.press('.cm-audition .cue-primary');
  await page.waitFor(`__studio.edit.clips.length === 1 && ${clean} && ${preview}`);
  const [clip] = JSON.parse(await disk(video)).clips;
  assert.deepEqual([clip.in, clip.out], [5, 13]);

  const sibling = await create('videos', {projectId: video.projectId, title: 'Sibling', mediaIds: video.mediaIds});
  const other = await create('projects', {title: 'Independent project'});
  const healthy = await create('videos', {projectId: other.id, title: 'Healthy cut', mediaIds: []});
  assert.equal(sibling.projectId, video.projectId);
  assert.deepEqual(sibling.mediaIds, video.mediaIds);
  assert.notEqual(healthy.projectId, video.projectId);
  return {video, sibling, healthy};
}

async function crashWhileTyping(video, text) {
  const saved = await disk(video);
  const base = await page.evaluate('__studio.savedHash');
  assert.equal(await page.evaluate(draft(video)), null);
  await page.press('.cue-video-bar [aria-label="Show tracks"]');
  await page.waitFor('document.querySelector(".timeline")?.offsetWidth > 0');
  await page.send('Inspector.enable');
  await page.key('t');
  await page.waitFor("document.activeElement?.dataset?.typing?.endsWith(':text')");
  await page.type(text);
  // The first checkpoint may still contain the selected placeholder. Wait for the actual typed text.
  await page.waitFor(`${draft(video)}?.edit.texts.some(t => t.text === ${quote(text)})`,
    {what: 'local checkpoint of ' + text, timeout: 3000, interval: 20});
  const checkpoint = await page.evaluate(draft(video));
  assert.deepEqual(checkpoint, {project: video.id, base, edit: await page.evaluate('__studio.edit')});
  assert.ok(await page.evaluate('__studio.dirty && !__studio.saving && !!__studio.typing'));

  // Page.crash can leave the call unanswered until the socket closes. Require the crash event itself.
  let crashed = false;
  page.on('Inspector.targetCrashed', () => { crashed = true; });
  let failure;
  const crash = page.send('Page.crash').catch(error => { failure = error; });
  for (let i = 0; !crashed && i < 100; i++) await sleep(50);
  assert.ok(crashed, failure?.message ?? 'No renderer crash reported by CDP');
  await close();
  await crash;
  assert.equal(await disk(video), saved, 'autosave won the race with the renderer crash');
  return checkpoint;
}

async function recoverUnsaved(video) {
  const original = await disk(video);
  const checkpoint = await crashWhileTyping(video, 'First unsaved caption');
  await launch();
  await editor(video);
  await page.waitFor('document.querySelector(".banner.recovered")?.offsetWidth > 0');
  assert.match(await page.evaluate('document.querySelector(".banner.recovered").innerText'), /edit.json has not changed/);
  assert.deepEqual(await page.evaluate(draft(video)), checkpoint);
  assert.deepEqual(await page.evaluate('__studio.edit'), checkpoint.edit);
  assert.ok(await page.evaluate('__studio.dirty && !__studio.saving'));
  assert.equal(await disk(video), original);
  await button('.banner.recovered', 'Keep recovered work');
  await page.waitFor(`${clean} && !document.querySelector('.banner.recovered') && !${draft(video)}`);
  const saved = await disk(video);
  assert.deepEqual(JSON.parse(saved), checkpoint.edit);
  console.log('ok    Renderer crash preserved unsaved text until Keep recovered work saved it');
  return saved;
}

async function waitForHistory(directory, saved) {
  // The file watcher snapshots the current cut after the save has already returned.
  for (let i = 0; i < 100; i++) {
    const latest = (await readdir(directory)).filter(name => /^edit-\d{13}\.json$/.test(name)).sort().at(-1);
    if (latest && await readFile(path.join(directory, latest), 'utf8') === saved) return;
    await sleep(50);
  }
  assert.fail('Recovered cut never appeared as the latest automatic version');
}

async function heading(text) {
  await page.waitFor(`document.querySelector('${dialog} h2')?.innerText === ${quote(text)}`,
    {what: 'recovery dialog · ' + text});
}

async function checkAccess({video, sibling, healthy}, status) {
  for (const row of [video, sibling, healthy]) {
    const code = await page.evaluate(`fetch('/api/project/${row.id}').then(r => r.status)`);
    assert.equal(code, row === healthy ? 200 : status, 'editor access for ' + row.title);
  }
}

async function repair(fixture, {fromDraft, expected, before}) {
  const {video, healthy, sibling} = fixture;
  await launch();
  await page.waitFor('document.querySelector(".cl-damage")?.offsetWidth > 0');
  assert.equal(await page.evaluate('!!document.querySelector(".cue-workspace")'), false);
  assert.deepEqual(await page.evaluate(draft(video) + '?.edit'), fromDraft ? expected : undefined);
  await checkAccess(fixture, 423);
  await page.press(recent(healthy));
  await editor(healthy);
  assert.equal(await page.evaluate(draft(healthy)), null);
  assert.deepEqual(await page.evaluate('__studio.edit'), JSON.parse(await disk(healthy)));
  await page.press(recent(sibling));
  await heading('This project needs repair');
  await button(dialog, 'Close');
  await button('.cue-nav-list', 'Library');
  await button('.cl-damage', 'Review recovery');
  await heading('This project needs repair');
  const repairs = [];
  await page.send('Network.enable');
  page.on('Network.requestWillBeSent', ({request}) => {
    if (request.method === 'POST' && request.url.endsWith('/recovery')) repairs.push(request.postData);
  });
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${dialog} li strong')].map(e=>e.innerText)`), [video.title]);
  await page.press(dialog + ' summary');
  const reason = fromDraft ? 'Missing' : 'Damaged';
  assert.equal(await page.evaluate(`document.querySelector('${dialog} details p').innerText`), 'Current cut · ' + reason);
  const choice = fromDraft ? 'Review draft' : 'Review repair';
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${dialog} li button')].map(b=>b.innerText)`), [choice]);
  const checkbox = dialog + ' input[type="checkbox"]';
  const restore = dialog + ' footer .cue-primary';
  async function consent() {
    await button(dialog, choice);
    await heading(fromDraft ? 'Restore this draft?' : 'Restore this version?');
    const description = await page.evaluate(`document.querySelector('${dialog}').innerText`);
    assert.match(description, fromDraft ? /Draft kept on this Mac\s+1 clip · 2 texts · 0:08 · 0 privacy masks/
      : /Automatic version from [^\n]+\s+1 clip · 1 text · 0:08/);
    assert.match(description, /Some privacy masks may be lost[\s\S]*other videos/);
    assert.deepEqual(await page.evaluate(`[document.querySelector('${checkbox}').checked, document.querySelector('${restore}').disabled]`),
      [false, true], 'each review requires fresh consent');
    await page.press(checkbox);
    assert.equal(await page.evaluate(`document.querySelector('${restore}').disabled`), false);
  }
  await consent();
  await button(dialog, 'Back');
  await consent();
  assert.deepEqual(repairs, [], 'reviewing and accepting the warning must not submit a repair');
  if (fromDraft) await assert.rejects(disk(video), {code: 'ENOENT'});
  else assert.equal(await disk(video), before);
  await button(dialog, fromDraft ? 'Restore draft' : 'Restore version');
  await heading('Project available');
  assert.equal(repairs.length, 1, 'repair must be submitted exactly once');
  const request = JSON.parse(repairs[0]);
  assert.equal(request.videoId, video.id);
  assert.equal(request.acceptUnverifiedMasks, true);
  assert.equal(!!request.draftReceipt, fromDraft);
  assert.match(await page.evaluate(`document.querySelector('${dialog} [role=status]').innerText`), /was repaired.*missing masks/);
  assert.deepEqual(JSON.parse(await disk(video)), expected);
  if (fromDraft) assert.deepEqual(await page.evaluate(draft(video) + '.edit'), expected);
  await checkAccess(fixture, 200);
  await button(dialog, 'Open video');
  await editor(video);
  await page.waitFor(`${preview} && ${clean} && !${draft(video)}`);
  assert.deepEqual(await page.evaluate('__studio.edit'), expected);
  assert.equal(await page.evaluate('!!document.querySelector(".banner.recovered")'), false);
  console.log('ok    ' + reason + ' edit restored with fresh mask consent, sibling locked during repair, independent project open');
}

// Refuse real file creation only inside this disposable video's directory.
// A failed write must leave both the saved bytes and the newer local draft available.
async function retryDeniedSave(video) {
  const folder = path.dirname(editPath(video));
  const previous = await disk(video);
  const mode = (await stat(folder)).mode & 0o777;
  const note = 'Keep the last reaction';
  if (await page.evaluate('document.querySelector(".cue-desktop").dataset.view === "timeline"')) {
    await page.press('[aria-label="Back to Agent"]');
  }
  await button('.cue-range-tools', 'Comment here');
  await page.press('[data-placing]');
  await type('.comment-box textarea', note);
  try {
    await chmod(folder, mode & ~0o222);
    await page.key('Enter');
    await page.waitFor('document.querySelector(".save-failure button")?.offsetWidth > 0', {what: 'Retry after a refused write'});
    const message = await page.evaluate('document.querySelector(".save-failure").innerText');
    assert.ok(!message.includes(root) && !message.includes(video.id), message);
    assert.equal(await disk(video), previous);
    assert.equal(await page.evaluate(draft(video) + '.edit.comments.at(-1).text'), note);
    await page.press('.cue-nav-footer .cue-nav-link');
    await page.waitFor('document.querySelector(".hidden-save-problem")?.offsetWidth > 0');
  } finally {
    await chmod(folder, mode);
  }
  await button('.hidden-save-problem', 'Open video');
  await button('.save-failure', 'Retry');
  await page.waitFor(`${clean} && !${draft(video)} && !document.querySelector(".save-failure")`);
  assert.equal(JSON.parse(await disk(video)).comments.at(-1).text, note);
  console.log('ok    A real write denial preserved the draft and saved bytes, stayed visible in Settings and recovered with Retry');
}

async function run() {
  await launch();
  const fixture = await setup();
  const {video, sibling, healthy} = fixture;
  const siblingsEdit = await disk(sibling);
  const healthyEdit = await disk(healthy);
  const history = path.join(root, 'videos', video.id, '.studio', 'history');
  const saved = await recoverUnsaved(video);
  await waitForHistory(history, saved);
  await close();

  // Damage only our synthetic cut, and only between launches.
  const broken = '{"version":2,"clips":[';
  await writeFile(editPath(video), broken);
  await repair(fixture, {fromDraft: false, expected: JSON.parse(saved), before: broken});
  assert.equal(await disk(video), saved);
  const aside = path.join(root, 'videos', video.id, '.studio', 'damaged');
  const preserved = (await readdir(aside)).filter(name => name.startsWith('edit.json.'));
  assert.equal(preserved.length, 1);
  assert.equal(await readFile(path.join(aside, preserved[0]), 'utf8'), broken);

  const checkpoint = await crashWhileTyping(video, 'Only in the local draft');
  await rename(editPath(video), path.join(root, 'lost-edit.json'));
  await rename(history, path.join(root, 'lost-history'));
  await repair(fixture, {fromDraft: true, expected: checkpoint.edit});
  await close();
  await launch();
  await editor(video);
  await page.waitFor(`${preview} && ${clean}`);
  assert.deepEqual(await page.evaluate('__studio.edit'), checkpoint.edit);
  assert.equal(await page.evaluate(draft(video)), null);
  assert.equal(await disk(sibling), siblingsEdit);
  assert.equal(await disk(healthy), healthyEdit);
  await retryDeniedSave(video);
  // Open video in the off-screen save warning takes us to the timeline.
  await page.press('[aria-label="Back to Agent"]');
  await page.press(recent(sibling));
  await editor(sibling);
  assert.deepEqual(await page.evaluate('__studio.edit'), JSON.parse(siblingsEdit));
  assert.equal(await page.evaluate(draft(sibling)), null);
  await close();
  console.log('ok    Relaunch kept the repaired cut and left the other edits unchanged');
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const deadline = setTimeout(() => stop('Desktop recovery exceeded three minutes'), 180_000);
try {
  await run();
  if (interrupted) throw interrupted;
} catch (error) {
  if (page?.errors.length || page?.dialogs.length) console.error(page.errors, page.dialogs);
  throw interrupted ?? error;
} finally {
  clearTimeout(deadline);
  if (page) {
    // A failed assertion while editing must never raise a native unsaved-work prompt.
    page.proc.kill('SIGKILL');
    await page.close();
  }
  await rm(root, {recursive: true, force: true, maxRetries: 5});
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
}
