// What goes behind the person in a shot, on generated recordings whose matte is drawn too, so that where the person is is
// known. The editor's preview and the export draw each backdrop the same. The person keeps the recording's own pixels, and
// what is behind them is only there. A blur box still hides what is under it. A recording with nobody in it says so.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-backdrop.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {matteName} from '../server/mattes.ts';
import {matteKey} from '../shared/backdrop.ts';
import {clipSpans} from '../shared/texts.ts';
import {BACKDROP_TYPES} from '../shared/types.ts';
import {base, inEditor, makeProject, previewLikeExport, together, withRenderer} from './editor-page.mjs';
import {readRgb, sharpest} from './img.mjs';

const [W, H] = [270, 480];
const FRAME = {width: W, height: H};
const BOX = {x: 0.35, y: 0.35, w: 0.45, h: 0.2}; // over the secret, and 3 px more. Half of it is on the person

const encode = (file, picture) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=c=black:size=${W}x${H}:rate=30`,
  '-vf', picture, '-t', '3', '-c:v', 'libx264', '-crf', '8', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', file]);
// The person is an upright oval that walks across: 1 inside, 0 outside, soft over a few pixels.
const centre = (time) => W * (0.35 + 0.1 * time);
const OVAL = {rx: 60, ry: 170, y: 270};
const inside = `clip((1-hypot((X-${W * 0.35}-${W * 0.1}*T)/${OVAL.rx},(Y-${OVAL.y})/${OVAL.ry}))*12+0.5,0,1)`;

async function footage({project, folder}) {
  encode(path.join(folder, 'raw/walk.mp4'), `geq=lum='if(gt(${inside},0.5),150+40*mod(floor(X/9)+floor(Y/9),2),60+60*mod(floor(X/15)+floor(Y/15)+floor(N/6),2))':cb='if(gt(${inside},0.5),110,150)':cr='if(gt(${inside},0.5),160,110)'`);
  const secret = `between(X,${W * BOX.x + 3},${W * (BOX.x + BOX.w) - 4})*between(Y,${H * BOX.y + 3},${H * (BOX.y + BOX.h) - 4})`;
  encode(path.join(folder, 'raw/secret.mp4'), `geq=lum='if(${secret},40+170*mod(floor(X/5)+floor(Y/5),2),125)':cb=128:cr=128`);
  encode(path.join(folder, 'raw/nobody.mp4'), `geq=lum='60+120*Y/${H}':cb='100+50*X/${W}':cr=128`);
  fs.mkdirSync(path.join(folder, 'mattes'), {recursive: true});
  for (const src of ['raw/walk.mp4', 'raw/secret.mp4']) {
    const {stem} = await matteName(project, src, src);
    encode(path.join(folder, 'mattes', stem + '.mp4'), `geq=lum='16+219*${inside}':cb=128:cr=128`);
  }
}
const mattes = async ({project}) => Object.fromEntries((await fetch(`${base}/api/project/${project}`).then((r) => r.json())).media.filter((m) => m.matte).map((m) => [matteKey(m.src), `${base}/media/${project}/${m.matte}`]));
const withMattes = async (made) => {
  const found = await mattes(made);
  assert.equal(Object.keys(found).length, 2, 'the drawn mattes are the ones the server looks for');
  return {...made, urls: (edit) => ({...made.urls(edit), ...found})};
};
const word = (clip, extra = {}) => ({id: 'w-' + clip, kind: 'title', clip, text: 'BEHIND\nTHEM', behind: true, dur: 1, x: 0.5, y: 0.4, w: 1, align: 'center', enter: 'none', exit: 'none', scale: 1.4, ...extra});

async function checkPicture(project) {
  await footage(project);
  const made = await withMattes(project);
  const shot = (id, extra) => ({id, src: 'raw/walk.mp4', in: 0.5, out: 1.5, ...extra});
  const edit = made.save({...FRAME, texts: [word('words'), word('both', {start: 0.2, dur: 5}), word('moving')], clips: [
    ...BACKDROP_TYPES.map((type) => shot(type, {backdrop: {type}})),
    shot('half', {backdrop: {type: 'blur', amount: 0.3}, zoom: {scale: 1.4, x: 0.3, y: 0.6}, speed: 1.5}),
    shot('words', {}),
    shot('both', {backdrop: {type: 'color', color: '#1144CC'}, transition: {type: 'push-left'}}),
    shot('moving', {effects: {look: {type: 'golden'}, move: {type: 'push-in'}}, transition: {type: 'fade'}, blur: [{x: 0.3, y: 0.3, w: 0.4, h: 0.1}]}),
  ]});
  const moments = clipSpans(edit).flatMap(({clip, from, len}) => [3, len - 4].map((at) => ({frame: from + at, name: `${clip.id} at its frame ${at}`})));
  console.log(`Preview passed · ${await previewLikeExport(made, edit, moments, 0.004)}`);

  // Each pixel by where it is: well inside the oval, or well outside.
  const plain = {...edit, texts: [], clips: edit.clips.map(({backdrop: _, ...clip}) => clip)};
  await withRenderer(made, edit, async (still) => {
    const picture = async (cut, frame, name) => readRgb(await still(cut, frame, path.join(made.folder, name + '.png')));
    const spans = new Map(clipSpans(edit).map((span) => [span.clip.id, span]));
    const at = 14; // of the shot: past every transition
    const where = (x, y) => Math.hypot((x - centre(0.5 + at / 30)) / OVAL.rx, (y - OVAL.y) / OVAL.ry);
    const compare = (a, b, test) => {
      let worst = 0;
      let sum = 0;
      let n = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (!test(where(x, y))) continue;
        for (let c = 0; c < 3; c++) {
          const off = Math.abs(a.data[(y * W + x) * 3 + c] - (Array.isArray(b) ? b[c] : b.data[(y * W + x) * 3 + c]));
          worst = Math.max(worst, off);
          sum += off;
          n++;
        }
      }
      return {worst, mean: sum / n};
    };
    const person = (r) => r < 0.9;
    const room = (r) => r > 1.12;
    for (const type of BACKDROP_TYPES) {
      const frame = spans.get(type).from + at;
      const [drawn, filmed] = [await picture(edit, frame, 'drawn'), await picture(plain, frame, 'filmed')];
      const kept = compare(drawn, filmed, person);
      assert.ok(kept.worst <= 4 && kept.mean < 1, `${type}: the person is up to ${kept.worst} of 255 off the recording, ${kept.mean.toFixed(2)} on average`);
      assert.ok(compare(drawn, filmed, room).mean > 15, `${type}: the room is as it was`);
      if (type === 'color') assert.ok(compare(drawn, [0xff, 0xe1, 0x4d], room).worst <= 8, 'the color is not the one asked for');
    }
    const frame = spans.get('words').from + at;
    const [drawn, filmed, front] = [await picture(edit, frame, 'drawn'), await picture(plain, frame, 'filmed'), await picture({...edit, texts: [word('words', {behind: undefined})]}, frame, 'front')];
    assert.ok(compare(drawn, filmed, person).worst <= 8, 'words behind the person show on them');
    assert.ok(compare(front, filmed, person).mean > 5, 'without it they do');
    assert.ok(compare(drawn, front, room).worst <= 8, 'beside the person they look as they do in front');
  });
  console.log('Person passed · their pixels are the recording’s own, and words and rooms stay behind them');
}

async function checkBlur(project) {
  await footage(project);
  const made = await withMattes(project);
  const looks = [...BACKDROP_TYPES.map((type) => ({backdrop: {type}})), {backdrop: {type: 'grey', amount: 0.4}, effects: {move: {type: 'shake'}}}, {}];
  const shots = (blur) => looks.map((look, i) => ({id: 's' + i, src: 'raw/secret.mp4', in: 0, out: 1, ...look, ...(i ? {transition: {type: 'whip-left'}} : {}), ...(blur ? {blur: [BOX]} : {})}));
  const hidden = made.save({...FRAME, clips: shots(true), texts: [word('s5', {y: 0.05, scale: 0.6})]});
  const bare = {...hidden, clips: shots(false)};
  let worst = 0;
  await withRenderer(made, hidden, async (still) => {
    const file = path.join(made.folder, 'still.png');
    const mask = path.join(made.folder, 'masked.png');
    // Only around the box: the oval's own edge on a plain color is sharp, and so are words.
    const around = (from) => {
      execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', from, '-vf', `crop=${Math.round(W * BOX.w) - 24}:${Math.round(H * BOX.h) - 24}:${Math.round(W * BOX.x) + 12}:${Math.round(H * BOX.y) + 12}`, mask]);
      return sharpest(mask);
    };
    for (const {from, index} of clipSpans(hidden)) {
      const name = JSON.stringify(looks[index]);
      const open = around(await still(bare, from + 20, file));
      assert.ok(open > 25, `${name}: without its box the secret is sharp (${open})`);
      for (const at of [14, 20, 29]) {
        const seen = around(await still(hidden, from + at, file));
        worst = Math.max(worst, seen);
        assert.ok(seen < 9, `${name} at its frame ${at}: something sharp shows from under the blur box (${seen}, ${open} without it)`);
      }
    }
  });
  console.log(`Blur boxes passed · ${looks.length} backdrops, the sharpest detail left is ${worst.toFixed(1)} of 170`);
}

async function checkEditor(made) {
  await footage(made);
  made.save({...FRAME, clips: [{id: 'none', src: 'raw/nobody.mp4', in: 0, out: 2}, {id: 'one', src: 'raw/walk.mp4', in: 0, out: 2}], texts: [word('one', {behind: undefined})]});
  await inEditor(made, 'media', async ({page, q, click}) => {
    const clip = (index) => page.evaluate(`window.__studio.edit.clips[${index}].backdrop ?? null`);
    await click('[data-clip-id="one"]');
    await click('.strip-btn[aria-label="Transform"]');
    await click('[data-field="backdrop"] button:nth-child(2)');
    assert.deepEqual(await clip(1), {type: 'blur'});
    await page.waitFor('document.querySelectorAll(".player-wrap video").length > 3', {what: 'the person in front of the room'});
    await click('[data-field="backdrop"] button:nth-child(5)');
    assert.deepEqual(await clip(1), {type: 'color'});
    assert.equal(await page.evaluate(q('input[aria-label="Background color"]') + '.value.toUpperCase()'), '#FFE14D');
    await click('[data-field="backdrop"] button:nth-child(1)');
    assert.equal(await clip(1), null);

    // Words behind them, from the text's own properties.
    await click('[data-lane-id="w-one"]');
    await click('.strip-btn[aria-label="Position"]');
    await page.evaluate(`[...document.querySelectorAll('.inspector .field.check')].find((one) => one.innerText === 'Behind the person').setAttribute('data-wanted', '')`);
    await click('[data-wanted] input');
    assert.equal(await page.evaluate('window.__studio.edit.texts[0].behind'), true);
    await page.waitFor('document.querySelectorAll(".player-wrap video").length > 3', {what: 'the words behind them'});

    // Nobody to find: it says so and offers the way back.
    await click('[data-clip-id="none"]');
    await click('.strip-btn[aria-label="Transform"]');
    await click('[data-field="backdrop"] button:nth-child(4)');
    await page.waitFor('!!document.querySelector("[data-matte-failed]")', {timeout: 120000, what: 'the answer that nobody is in it'});
    assert.match(await page.evaluate(q('[data-matte-failed]') + '.innerText'), /found no person in nobody\.mp4/);
    await click('[data-matte-failed] button');
    assert.equal(await clip(0), null);
    assert.equal(await page.evaluate('!!document.querySelector("[data-matte-failed]")'), false);
  });
  console.log('Editor passed · a backdrop set, changed and taken off, and a recording with nobody in it');
}

const projects = await Promise.all(['backdrop-picture', 'backdrop-blur', 'backdrop-editor'].map((name) => makeProject(name, () => {})));
await together(projects, [checkPicture(projects[0]), checkBlur(projects[1]), checkEditor(projects[2])]);
