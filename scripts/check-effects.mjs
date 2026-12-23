// Effects on generated recordings, three ways. The editor's preview and the export draw each of them the same. A blur box
// stays on what it hides under every one, also as the camera moves and during a transition. And they are added, changed and
// removed in the editor.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-effects.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {RECIPES, readEffects} from '../shared/effects.ts';
import {clipSpans} from '../shared/texts.ts';
import {LOOK_TYPES, MOVE_TYPES, OVER_TYPES} from '../shared/types.ts';
import {inEditor, makeProject, previewLikeExport, together, withRenderer} from './editor-page.mjs';
import {readRgb} from './img.mjs';

const [W, H] = [270, 480];
const FRAME = {width: W, height: H};
const BOX = {x: 0.3, y: 0.4, w: 0.4, h: 0.2}; // over the one part of the recording with anything sharp in it, and 3 px more
const ALL = [
  ...LOOK_TYPES.map((type) => ({name: type, effects: {look: {type}}})),
  ...MOVE_TYPES.map((type) => ({name: type, effects: {move: {type}}})),
  ...OVER_TYPES.map((type) => ({name: type, effects: {over: [{type}]}})),
  ...RECIPES,
];

const encode = (folder, name, picture) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=c=black:size=${W}x${H}:rate=30`,
  '-vf', picture, '-t', '3', '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
  path.join(folder, 'raw', name)]);
function footage(folder) {
  encode(folder, 'colours.mp4', `geq=lum='50+140*Y/${H}+20*mod(floor(X/30)+floor(Y/30),2)':cb='90+70*X/${W}':cr='160-60*Y/${H}'`);
  const inside = `between(X,${W * BOX.x + 3},${W * (BOX.x + BOX.w) - 4})*between(Y,${H * BOX.y + 3},${H * (BOX.y + BOX.h) - 4})`;
  encode(folder, 'secret.mp4', `geq=lum='if(${inside},40+170*mod(floor(X/5)+floor(Y/5),2),125)':cb=128:cr=128`);
}

// The strongest detail anywhere in a picture: over blocks of 12 by 12, how much a pixel differs from its neighbour.
function sharpest(file) {
  const {data} = readRgb(file);
  const grey = (x, y) => data[(y * W + x) * 3 + 1];
  let most = 0;
  for (let top = 0; top + 12 < H; top += 6) {
    for (let left = 0; left + 12 < W; left += 6) {
      let steps = 0;
      for (let y = top; y < top + 12; y++) for (let x = left; x < left + 12; x++) steps += Math.abs(grey(x + 1, y) - grey(x, y));
      most = Math.max(most, steps / 144);
    }
  }
  return most;
}

async function checkLooks(made) {
  const edit = made.save({...FRAME, clips: ALL.map(({effects}, i) => ({id: 'e' + i, src: 'raw/colours.mp4', in: 0.1, out: 1.1, effects, ...(i % 4 ? {} : {zoom: {scale: 1.2, x: 0.4, y: 0.6}}), ...(i % 5 === 1 ? {transition: {type: 'push-left'}} : {})}))});
  const moments = clipSpans(edit).flatMap(({from}, i) => [4, 19].map((at) => ({frame: from + at, name: `${ALL[i].name} at its frame ${at}`})));
  console.log(`Preview passed · ${ALL.length} effects, ${await previewLikeExport(made, edit, moments, 0.002)}`);
}

// Without the effects on top that are sharp themselves: they are drawn over the box.
async function checkBlur(made) {
  const moving = [...MOVE_TYPES.map((type) => ({name: type, effects: {move: {type}}})), ...RECIPES, {name: 'noir', effects: {look: {type: 'noir'}}}]
    .map(({name, effects}) => ({name, effects: readEffects({...effects, over: effects.over?.filter(({type}) => ['vignette', 'light-leak'].includes(type))})}));
  const shots = (blur) => moving.map(({effects}, i) => ({id: 'm' + i, src: 'raw/secret.mp4', in: 0, out: 1, effects, ...(i ? {transition: {type: i % 2 ? 'whip-left' : 'zoom-in'}} : {}), ...(blur ? {blur: [BOX]} : {})}));
  const hidden = made.save({...FRAME, clips: shots(true)});
  const bare = {...hidden, clips: shots(false)};
  let worst = 0;
  await withRenderer(made, hidden, async (still) => {
    const file = path.join(made.folder, 'still.png');
    for (const {from, index} of clipSpans(hidden)) {
      const {name} = moving[index];
      const open = sharpest(await still(bare, from + 20, file));
      assert.ok(open > 25, `${name}: without its box the secret is sharp (${open})`);
      for (const at of [1, 5, 13, 20, 29]) {
        const seen = sharpest(await still(hidden, from + at, file));
        worst = Math.max(worst, seen);
        assert.ok(seen < 9, `${name} at its frame ${at}: something sharp shows from under the blur box (${seen}, ${open} without it)`);
      }
    }
  });
  console.log(`Blur boxes passed · ${moving.length} effects, the sharpest detail left is ${worst.toFixed(1)} of 170`);
}

async function checkEditor(made) {
  made.save({...FRAME, clips: [1, 2, 3].map((n) => ({id: 'shot' + n, src: 'raw/colours.mp4', in: 0, out: 2}))});
  await inEditor(made, 'effects', async ({page, q, click, playsOnce}) => {
    const tile = async (name) => {
      await page.evaluate(`[...document.querySelectorAll('.cut-tile')].forEach(t => t.toggleAttribute('data-wanted', t.querySelector('.preset-name').innerText === ${JSON.stringify(name)}))`);
      await click('[data-wanted]');
    };
    const effects = (index) => page.evaluate(`window.__studio.edit.clips[${index}].effects ?? null`);
    const heading = () => page.evaluate(q('.cut-head h3') + '.innerText');
    const pressed = () => page.evaluate(`[...document.querySelectorAll('.cut-tile[aria-pressed="true"]')].map(t => t.querySelector('.preset-name').innerText)`);

    // The shot at the playhead, until another is selected.
    assert.equal(await heading(), 'Shot 1');
    assert.deepEqual(await pressed(), ['None']);
    await click('[data-clip-id="shot2"]');
    assert.equal(await heading(), 'Shot 2');

    // A colour goes on without playing. A move plays the shot once.
    await tile('Golden hour');
    assert.deepEqual(await effects(1), {look: {type: 'golden'}});
    assert.equal(await page.evaluate('window.__studio.player.isPlaying()'), false);
    const back = await page.evaluate('window.__studio.frame');
    assert.ok(back >= 60 && back < 120, 'the playhead is on the shot: ' + back);
    await tile('Push in');
    await playsOnce(back, 1);
    await tile('Grain');
    await tile('Cinema bars');
    assert.deepEqual(await effects(1), {look: {type: 'golden'}, move: {type: 'push-in'}, over: [{type: 'grain'}, {type: 'bars'}]});
    assert.deepEqual(await pressed(), ['Golden hour', 'Push in', 'Grain', 'Cinema bars']);

    // How strong, as one step to undo, and off again.
    await click('[data-effect="golden"] input[type="number"]');
    await page.key('a', 4, ['selectAll']);
    await page.type('40');
    await page.key('Enter');
    assert.equal((await effects(1)).look.amount, 0.4);
    await click('[data-effect="grain"] .icon-btn');
    assert.deepEqual((await effects(1)).over, [{type: 'bars'}]);
    await page.key('z', 4);
    assert.deepEqual((await effects(1)).over, [{type: 'grain'}, {type: 'bars'}]);

    // On every shot, and off every one.
    await click('.cut-all');
    assert.deepEqual(await effects(0), await effects(1));
    assert.deepEqual(await effects(2), await effects(1));
    assert.equal(await page.evaluate(q('.cut-all') + '.disabled'), true);
    await tile('None');
    assert.equal(await effects(1), null);
    await click('.cut-all');
    assert.deepEqual([await effects(0), await effects(2)], [null, null]);

    // Several at once.
    await tile('Home video');
    assert.deepEqual(await effects(1), RECIPES.find(({name}) => name === 'Home video').effects);
    assert.deepEqual(await pressed(), ['Home video', 'Retro', 'Scan lines', 'Camcorder']);
  });
  console.log('Editor passed · effects added, played, changed, put on every shot, removed and undone');
}

const [looks, blur, editor] = await Promise.all(['effect-looks', 'effect-blur', 'effect-editor'].map((name) => makeProject(name, footage)));
await together([looks, blur, editor], [checkLooks(looks), checkBlur(blur), checkEditor(editor)]);
