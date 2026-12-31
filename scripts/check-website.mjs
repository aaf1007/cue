// Give the production ES modules a web origin without starting a server or fetching external resources.
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {extname} from 'node:path';
import {cameraPaths} from '../shared/pixelCamera.ts';
import {installer} from '../website/src/project.ts';
import {launch} from './cdp.mjs';

const output = new URL('../website/dist/', import.meta.url);
const favicon = readFileSync(new URL('cue.svg', output), 'utf8');
for (const path of Object.values(cameraPaths)) assert.ok(favicon.includes(path), 'Favicon differs from Cue’s camera');
const index = new URL((process.env.SITE_BASE || '/').replace(/\/?$/, '/'), 'https://cue.test/');
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.mp4': 'video/mp4',
};
const page = await launch({autoplay: false});
const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
const requests = [];

page.on('Fetch.requestPaused', ({requestId, request}) => {
  const {origin, pathname} = new URL(request.url);
  const file = new URL(pathname.slice(index.pathname.length) || 'index.html', output);
  const type = mime[extname(file.pathname)];
  if (origin !== index.origin || !pathname.startsWith(index.pathname) || !file.href.startsWith(output.href) || !type || !existsSync(file)) {
    page.errors.push('Unexpected request for ' + request.url);
    return page.send('Fetch.failRequest', {requestId, errorReason: 'BlockedByClient'});
  }
  requests.push(pathname);
  return page.send('Fetch.fulfillRequest', {
    requestId, responseCode: 200, responseHeaders: [{name: 'Content-Type', value: type}],
    body: readFileSync(file).toString('base64'),
  });
});

async function center(selector) {
  const rect = await page.evaluate(`(() => {
    const target = ${query(selector)};
    target.scrollIntoView({block: 'center', behavior: 'instant'});
    const {x, y, width, height} = target.getBoundingClientRect();
    const cx = x + width / 2, cy = y + height / 2;
    return {cx, cy, width, height, reachable: target.contains(document.elementFromPoint(cx, cy))};
  })()`);
  assert.ok(rect.reachable, 'Missing or covered control ' + selector);
  return rect;
}

async function click(selector) {
  const {cx, cy} = await center(selector);
  await page.click(cx, cy);
}

async function selectExample(number, scene) {
  await click('.choice:nth-child(' + number + ') button');
  await page.waitFor(query('.stage') + '.dataset.scene === "' + scene + '"');
}

async function checkSkills() {
  await selectExample(4, 'skills');
  const preview = query('.postcard-photo img');
  const caption = query('.postcard-title');
  const toggle = '[role="switch"][aria-label="Postcard Skill"]';
  assert.equal(await page.evaluate('new URL(location).searchParams.get("feature")'), 'skills');
  for (const [shot, title] of [['Arrival', 'Pacific Coast'], ['Paddle', 'Paddle out'], ['Swell', 'One more wave']]) {
    const target = '.postcard-shots button[aria-label="' + shot + '"]';
    await click(target);
    await page.waitFor(`${preview}.src.endsWith('/${shot.toLowerCase()}.webp') && ${preview}.naturalWidth > 0`);
    assert.ok(await page.evaluate(query(target) + '.ariaPressed === "true"'));
    assert.equal(await page.evaluate(caption + '.textContent'), title);
    assert.ok(await page.evaluate(`${caption}.offsetWidth < ${preview}.offsetWidth * .95`), 'Title runs to photo edges on mobile');
  }
  await click(toggle);
  assert.equal(await page.evaluate(query(toggle) + '.ariaChecked'), 'false');
  assert.equal(await page.evaluate('!!' + caption), false);
  await click('.postcard-shots button[aria-label="Paddle"]');
  await selectExample(1, 'direct');
  await selectExample(4, 'skills');
  assert.equal(await page.evaluate(query(toggle) + '.ariaChecked'), 'false');
  assert.ok(await page.evaluate(preview + '.src.endsWith("/paddle.webp")'));
  await click(toggle);
  assert.equal(await page.evaluate(caption + '.textContent'), 'Paddle out');
  assert.equal(await page.evaluate('document.getAnimations().length'), 0, 'Skill animated with reduced motion enabled');
  await page.key('Enter');
  assert.equal(await page.evaluate('!!' + caption), false);
}

async function checkFilm(selector) {
  await click(selector);
  const video = query('#viewer video');
  await page.waitFor(`${query('dialog')}.open && ${video}.currentTime > 0 && !${video}.paused`, {what: selector + ' playback'});
  assert.equal(await page.evaluate(video + '.muted'), false);
  await page.key('Escape');
  await page.waitFor(`!${query('dialog')}.open && ${video}.paused && !${video}.hasAttribute("src")`, {what: 'viewer dismissal'});
  assert.equal(await page.evaluate('document.activeElement.matches(' + JSON.stringify(selector) + ')'), true);
}

async function checkInlineDemo() {
  const video = query('.editor video');
  const playing = `!${video}.hidden && !${video}.paused && ${video}.currentTime > 0`;
  const restored = `${video}.hidden && ${video}.paused && !${query('.shot-rows')}.hidden`;
  const before = await page.evaluate('location.href');
  const {cx, cy} = await center('.recording');
  const y = await page.evaluate('scrollY');
  await page.click(cx, cy);
  await page.waitFor(playing, {what: 'inline demo playback'});
  assert.ok(await page.evaluate(`${video}.playsInline && ${video}.muted && !${query('#viewer')}.open`));
  assert.ok(await page.evaluate(query('.shot-rows') + '.hidden'));
  assert.equal(await page.evaluate('scrollY'), y);
  await click('.editor');
  await page.waitFor(video + '.paused && !' + video + '.hidden');
  await page.key('Enter');
  await page.waitFor(playing, {what: 'resume demo from the editor'});
  await page.evaluate(video + '.currentTime = ' + video + '.duration - 0.1');
  await page.waitFor(restored, {what: 'restore storyboard at end of demo'});
  assert.equal(await page.evaluate('location.href'), before);

  await click('.editor');
  await page.waitFor(playing, {what: 'replay demo from the editor'});
  assert.ok(await page.evaluate('!' + query('#viewer') + '.open'));
  await click('.switcher button:first-child');
  await page.waitFor(restored, {what: 'stop demo on view selection'});
}

async function checkDesktop() {
  const tidy = query('.tidy');
  const arrival = '.arrival .small-window';
  const shot = query('.screen[data-view="storyboard"]');
  const expectShot = async name => {
    const src = name === 'swell' ? 'storyboard.webp' : name + '-storyboard.webp';
    await page.waitFor(`new URL(location).searchParams.get('shot') === "${name}" &&
      ${shot}.src.endsWith('/${src}') && ${shot}.naturalWidth === 1440 && ${shot}.getAttribute('aria-hidden') === 'false'`,
    {what: name + ' storyboard'});
    assert.ok(await page.evaluate('!document.querySelector("dialog[open], :popover-open, [data-moving], [data-drop]")'));
  };
  await click('.wallpaper');
  assert.ok(await page.evaluate(query('.hero') + '.hasAttribute("data-night")'));
  await click('.wallpaper');
  await click('.garden .put-away');
  assert.ok(await page.evaluate(query('.garden') + '.hidden && !' + tidy + '.hidden'));
  await click('.tidy');
  assert.ok(await page.evaluate('!' + query('.garden') + '.hidden && ' + tidy + '.hidden'));
  await page.evaluate(query(arrival) + '.focus()');
  await page.key('ArrowRight');
  assert.ok(await page.evaluate('!' + tidy + '.hidden'));
  await page.key('Home');
  assert.ok(await page.evaluate(tidy + '.hidden'));

  const {cx, cy} = await center(arrival);
  const y = await page.evaluate(query('.editor') + '.getBoundingClientRect().top + 60');
  await page.drag(cx, cy, 700, y);
  await expectShot('arrival');
  assert.ok(await page.evaluate(tidy + '.hidden'), 'dropping a photo changed the layout');
  await click('.shot-row[data-select-shot="1"]');
  await expectShot('paddle');
  await page.evaluate('history.back()');
  await expectShot('arrival');
  await click('.footage');
  await page.waitFor(query('#shot-bin') + '.style.top !== ""', {what: 'Footage position'});
  await click('#shot-bin [data-select-shot="2"]');
  await expectShot('swell');
  await click('.footage');
  await page.waitFor(query('#shot-bin') + '.style.top !== ""', {what: 'Footage position'});
  const thumbnail = await center('#shot-bin [data-select-shot="1"] img');
  await page.drag(thumbnail.cx, thumbnail.cy, 700, y);
  await expectShot('paddle');

  await page.viewport(390, 844);
  await click(arrival);
  await click('.slides figure:not([hidden]) .preview-shot');
  await expectShot('arrival');
  await page.viewport(1440, 900);
}

try {
  await page.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]});
  await page.send('Fetch.enable');
  await page.goto(index.href);
  await page.evaluate('document.fonts.ready.then(() => true)');
  assert.equal(await page.evaluate('document.querySelectorAll("astro-island[client=visible][ssr]").length'), 1);
  assert.ok(!requests.some(url => /Features\.|\/client\.|\.mp4$/.test(url)), 'demo code or video loaded before needed');
  assert.equal(await page.evaluate('document.fonts.check("600 32px Inter")'), true);
  assert.ok(await page.evaluate('[...document.querySelectorAll("video")].every(video => !video.currentSrc)'), 'no videos on first paint');
  const links = await page.evaluate('[...document.links].map(a => a.getAttribute("href"))');
  assert.equal(await page.evaluate('document.querySelector("link[rel=icon]").href'), new URL('cue.svg', index).href);
  const controls = await page.evaluate(`[...document.querySelectorAll('use[href^="#control-"]')].map(icon => ({
    target: icon.getAttribute('href'),
    exists: !!document.querySelector(icon.getAttribute('href')),
    decorative: icon.closest('svg').getAttribute('aria-hidden') === 'true',
  }))`);
  assert.ok(controls.length > 0);
  for (const icon of controls) assert.ok(icon.exists && icon.decorative, icon.target);
  assert.deepEqual(readFileSync(new URL('media/phosphor-license.txt', output)),
    readFileSync(new URL('../website/node_modules/@phosphor-icons/react/LICENSE', import.meta.url)));
  for (const href of links) {
    if (href.startsWith('#')) assert.ok(await page.evaluate('!!' + query(href)), href);
    else if (!href.startsWith('https://')) assert.ok(existsSync(new URL(href, output)), href);
  }
  const downloads = await page.evaluate('[...document.querySelectorAll("a[download]")].map(a => a.href)');
  assert.deepEqual(downloads, [installer, installer, installer]);
  assert.match(downloads[0], /^https:\/\/github\.com\/aaf1007\/cue\/releases\/download\/v([\d.]+)\/Cue-\1-arm64\.dmg$/);
  const requirements = await page.evaluate('[...document.querySelectorAll(".requirements")].map(el => el.innerText)');
  assert.equal(requirements.length, 2);
  for (const label of requirements) assert.match(label, /Public beta.*macOS 26.*Apple silicon/);

  for (const [width, height] of [[320, 640], [390, 844], [620, 800], [621, 800], [768, 1024], [1280, 720], [1440, 900]]) {
    await page.viewport(width, height);
    assert.equal(await page.evaluate('document.documentElement.scrollWidth'), width, 'horizontal overflow at ' + width);
    for (const target of ['.arrival .small-window', '.garden .small-window', '.footage', '.plane', '.wallpaper', '.actions .download', '.film', '.editor', '.recording', '.shuffle', '.more', '.outro .download']) {
      await center(target);
    }
    if (width <= 620) {
      await click('.menu');
      await page.key('Tab');
      assert.equal(await page.evaluate('document.activeElement.getAttribute("href")'), '#features');
      await page.key('Escape');
      assert.equal(await page.evaluate(query('.menu') + '.getAttribute("aria-expanded")'), 'false');
    }
  }

  await checkDesktop();
  await checkFilm('.reel .small-window');
  await checkFilm('.film');
  await checkInlineDemo();
  await click('.arrival .small-window');
  await page.key('ArrowRight');
  assert.match(await page.evaluate(query('#viewer-title') + '.textContent'), /Paddle/);
  const slide = await center('.slides');
  await page.drag(slide.cx + 60, slide.cy, slide.cx - 60, slide.cy);
  assert.match(await page.evaluate(query('#viewer-title') + '.textContent'), /Swell/);
  await click('[aria-label="Close viewer"]');
  await click('.switcher button:last-child');
  const visible = query('.screen[aria-hidden="false"]');
  await page.waitFor(visible + '.dataset.view === "timeline" && ' + visible + '.naturalWidth === 1440');
  await page.key('ArrowLeft');
  await page.waitFor(visible + '.dataset.view === "storyboard"');
  assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-pressed")'), 'true');

  await center('.shuffle');
  await page.waitFor('!document.querySelector("astro-island[ssr]")', {what: 'editing demo hydration'});
  await click('.shuffle');
  assert.match(await page.evaluate(query('.bubble') + '.textContent'), /sunset/);
  await selectExample(2, 'trim');
  await click('input[type=range]');
  for (const [key, shot] of [['Home', 'arrival'], ['End', 'swell']]) {
    await page.key(key);
    assert.ok(await page.evaluate(query('.scrub-shot') + '.src.endsWith("' + shot + '.webp")'));
  }
  await click('[aria-label="Play sample"]');
  await page.waitFor(query('.ruler input') + '.valueAsNumber < 90');
  await click('[aria-label="Pause sample"]');
  const paused = await page.evaluate(query('.ruler input') + '.valueAsNumber');
  assert.ok(paused < 105);

  await page.viewport(390, 844);
  await selectExample(3, 'draw');
  await click('[data-ink="Pink"]');
  const {cx, cy} = await center('canvas');
  const snapshot = () => page.evaluate('document.querySelector("canvas").toDataURL()');
  const initial = await snapshot();
  await page.drag(cx - 24, cy - 20, cx + 24, cy + 20);
  const painted = await snapshot();
  assert.ok(painted !== initial, 'stroke did not appear');
  await selectExample(2, 'trim');
  assert.equal(await page.evaluate(query('.ruler input') + '.valueAsNumber'), paused);
  await selectExample(3, 'draw');
  assert.ok(await snapshot() === painted, 'switching examples cleared the drawing');
  await click('[aria-label="Replay drawing"]');
  await page.waitFor(query('.undo') + '.disabled && ' + query('canvas') + '.toDataURL().length < ' + painted.length);
  await page.waitFor('!' + query('.undo') + '.disabled', {what: 'stroke replay'});
  assert.ok(await snapshot() === painted, 'replay changed the drawing');
  await click('.undo');
  assert.ok(await snapshot() === initial, 'undo did not restore the previous drawing');
  await checkSkills();
  await click('details summary');
  assert.equal(await page.evaluate(query('details') + '.open'), true);
  await click('.plane');
  assert.equal(await page.evaluate('document.getAnimations().length'), 0, 'motion shown with reduced motion enabled');

  await page.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'no-preference'}]});
  await page.goto(index.href + '?view=timeline&feature=draw&utm_source=launch#features');
  await page.waitFor(visible + '.dataset.view === "timeline" && ' + query('.stage') + '.dataset.scene === "draw"');
  await selectExample(2, 'trim');
  assert.equal(await page.evaluate('location.search'), '?view=timeline&feature=trim&utm_source=launch');
  assert.equal(await page.evaluate('location.pathname'), index.pathname);
  await page.evaluate('history.back()');
  await page.waitFor(query('.stage') + '.dataset.scene === "draw"');
  await page.goto(index.href + '?feature=skills&utm_source=launch#features');
  await page.waitFor(query('.stage') + '.dataset.scene === "skills"');
  assert.equal(await page.evaluate(query('.postcard-title') + '.textContent'), 'Pacific Coast');
  await selectExample(3, 'draw');
  assert.equal(await page.evaluate('location.search'), '?feature=draw&utm_source=launch');
  await page.evaluate('history.back()');
  await page.waitFor(query('.stage') + '.dataset.scene === "skills"');
  const window = await center('.arrival .small-window');
  await page.mouse('mouseMoved', window.cx + 20, window.cy + 15);
  await page.waitFor(query('.arrival .small-window') + '.style.transform.includes("rotateX")', {what: 'card tilt'});
  for (let i = 0; i < 2; i++) {
    await click('.plane');
    await page.waitFor(`['take-off', 'draw-line'].every(name =>
      ${query('.plane')}.getAnimations({subtree: true}).some(a => a.animationName === name))`, {what: 'airplane and trail replay'});
    await page.evaluate(`${query('.plane')}.getAnimations({subtree: true}).forEach(a => a.finish())`);
  }

  await page.send('Emulation.setScriptExecutionDisabled', {value: true});
  await page.goto(index.href);
  assert.equal(await page.evaluate('document.querySelectorAll("a[download]").length'), 3);
  assert.ok(await page.evaluate(query('.film') + '.href.endsWith("Cue-Desktop.mp4")'));
  assert.ok(await page.evaluate(query('.recording') + '.href.endsWith("Cue-edit.mp4")'));
  assert.equal(await page.evaluate('[...document.querySelectorAll(".choice .answer")].filter(el => el.offsetHeight > 0).length'), 4);
  await click('details summary');
  assert.ok(await page.evaluate(query('details') + '.open'));
  assert.deepEqual(page.errors, []);
  console.log('Checked Astro, the deferred React demo, layout, links, draggable desktop, shot previews, movies, keyboard, swipes, history, timeline, drawing, Skills, FAQ, motion and no-script fallback.');
} finally {
  await page.close();
}
