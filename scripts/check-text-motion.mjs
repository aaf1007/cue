// How texts come on and go, three ways. On their way, the editor's preview and the export draw the same picture. At rest,
// an animated text looks exactly like the text without its animation, in every style and place. And in the editor:
// pick, play, shake, copy to the others, and drag or align one while it is on its way.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-text-motion.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {MOTION_KEYS, MOTION_NAMES} from '../shared/motion.ts';
import {STYLE_NAMES, TEXT_MOTIONS} from '../shared/types.ts';
import {sleep} from './cdp.mjs';
import {inEditor, makeProject, previewLikeExport, together, withRenderer} from './editor-page.mjs';
import {readRgb} from './img.mjs';

const footage = (folder) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x31506e:size=270x480:rate=30', '-t', '6', '-pix_fmt', 'yuv420p', path.join(folder, 'raw', 'plain.mp4')]);
const shot = (id, seconds) => ({id, src: 'raw/plain.mp4', in: 0, out: seconds});

// Every animation in one picture, as labels under each other that all come and go together.
async function checkMoving(made) {
  const texts = TEXT_MOTIONS.map((motion, i) => ({
    id: motion, kind: 'label', time: `9:${10 + i} am`, text: `*${MOTION_NAMES[motion]}* here`, dur: 2, x: i % 2 ? 0.7 : 0.3, y: 0.04 + i * 0.075, enter: motion, exit: motion, ...(i % 4 ? {} : {shake: true}),
  }));
  const edit = made.save({style: 'bold', clips: [shot('a', 2)], texts});
  const moments = [0, 2, 5, 9, 15, 30, 48, 53, 56, 59].map((frame) => ({frame, name: 'frame ' + frame}));
  console.log(`Moving passed · ${TEXT_MOTIONS.length} animations, ${await previewLikeExport(made, edit, moments, 0.0005)}`);
}

async function checkResting(made) {
  const places = [{}, {x: 0.2, align: 'left'}, {x: 0.55, w: 0.4, align: 'center', scale: 0.8}, {x: 0.9, w: 0.5, align: 'right', font: 'Caveat'}];
  const cuts = STYLE_NAMES.map((style, i) => {
    const text = (kind, top, words) => ({id: kind, kind, dur: 4, ...places[(i + top) % places.length], ...(top % 2 || i % 2 ? {y: 0.05 + top * 0.17} : {}), ...words});
    const texts = [
      text('label', 0, {time: '9:00 am', text: 'a *desk* and a longer line that wraps around'}), text('caption', 1, {text: 'one two *three* four\nfive'}), text('bubble', 2, {text: 'on my way'}),
      text('title', 3, {text: 'day in\nthe *life*', sub: 'of an intern who types'}), text('end', 4, {text: 'follow for *more*'}),
    ];
    return {style, plain: {...made.save({style, clips: [shot('a', 4)], texts})}};
  });
  let compared = 0;
  await withRenderer(made, cuts[0].plain, async (still) => {
    const left = [...cuts.entries()];
    const page = async () => {
      for (let next = left.shift(); next; next = left.shift()) {
        const [i, {style, plain}] = next;
        const moving = {...plain, texts: plain.texts.map((text, k) => ({...text, enter: TEXT_MOTIONS[(i * 5 + k * 2) % TEXT_MOTIONS.length], exit: TEXT_MOTIONS[(i * 5 + k * 2 + 1) % TEXT_MOTIONS.length]}))};
        const [a, b] = [await still(plain, 90, path.join(made.folder, style + '-plain.png')), await still(moving, 90, path.join(made.folder, style + '-moving.png'))].map(readRgb);
        let differ = 0; // by more than rounding: 2 of a colour's 255 steps
        for (let at = 0; at < a.data.length; at++) if (Math.abs(a.data[at] - b.data[at]) > 2) differ++;
        assert.equal(differ, 0, `${style}: ${moving.texts.map(({kind, enter, exit}) => `${kind} ${enter}/${exit}`).join(', ')} at rest`);
        compared += plain.texts.length;
      }
    };
    await Promise.all([page(), page()]);
  });
  console.log(`Resting passed · ${compared} texts in ${cuts.length} styles are the same without their animation`);
}

async function checkEditor(made) {
  made.save({
    clips: [shot('one', 2), shot('two', 2)],
    texts: [
      {id: 'first', kind: 'caption', clip: 'one', text: 'a longer *line* of words'}, {id: 'second', kind: 'caption', clip: 'two', text: 'another', exit: 'none'},
      {id: 'ask', kind: 'popup', clip: 'two', start: 0.2, dur: 1.5, text: 'hello'}, {id: 'big', kind: 'title', text: 'day', dur: 1, y: 0.1},
    ],
  });
  await inEditor(made, 'media', async ({page, q, at, click, playsOnce, seek}) => {
    const text = (id) => page.evaluate(`window.__studio.edit.texts.find(t => t.id === ${JSON.stringify(id)})`);
    const moves = async (id) => Object.fromEntries(Object.entries(await text(id)).filter(([key]) => MOTION_KEYS.includes(key)));
    const tile = (side, motion) => click(`[data-side="${side}"] [data-motion="${motion}"]`);
    const outline = () => at('[data-outline="first"]');
    const near = (a, b, what) => ['left', 'top', 'right', 'bottom'].forEach((edge) => assert.ok(Math.abs(a[edge] - b[edge]) < 0.6, `${what}: its ${edge} edge is at ${b[edge]}, not ${a[edge]}`));

    // Each choice plays once and stops where the text is at rest: 12 frames in.
    await click('[data-lane-id="first"]');
    await click('.strip-btn[aria-label="Animation"]');
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.motion-tile.on')].map(t => t.innerText)`), ['Auto', 'Auto']);
    await tile('enter', 'slide');
    assert.deepEqual(await moves('first'), {enter: 'slide'});
    await playsOnce(12);
    await tile('exit', 'fall');
    assert.deepEqual(await moves('first'), {enter: 'slide', exit: 'fall'});
    await playsOnce(12, 1);
    await click('.field.check .switch');
    assert.deepEqual(await moves('first'), {enter: 'slide', exit: 'fall', shake: true});
    await playsOnce(12);
    await click('.field.check .switch');
    assert.deepEqual(await moves('first'), {enter: 'slide', exit: 'fall'});
    await playsOnce(12);

    // It is measured, dragged, resized and aligned where it comes to rest, whatever moment is on screen.
    const settled = await outline();
    const act = async (frame, work) => {
      await seek(frame);
      const before = await outline();
      near(settled, before, `on frame ${frame}`);
      await work(before);
      await sleep(60);
      const {x, y, w, scale, align} = await text('first');
      await page.key('z', 4);
      await page.waitFor(`!('x' in window.__studio.edit.texts[0]) && !('scale' in window.__studio.edit.texts[0])`, {what: 'the undo'});
      return {x, y, w, scale, align};
    };
    const works = {
      drag: ({x, y}) => page.drag(x, y, x + 31, y - 47, {modifiers: 4}),
      'drag to a guide': ({x, y}) => page.drag(x, y, x + 24, y - 47),
      resize: async () => {
        const {x, y} = await at('[data-handle="se"]');
        await page.drag(x, y, x + 20, y + 8);
      },
    };
    for (const [name, work] of Object.entries(works)) {
      const [atRest, onTheWay, leaving] = [await act(12, work), await act(2, work), await act(57, work)];
      assert.ok(atRest.x !== undefined || atRest.scale !== undefined, name + ' changed something');
      assert.deepEqual([onTheWay, leaving], [atRest, atRest], `${name}: the same on its way as at rest`);
    }
    // Picked where it is seen: on its first frames it is left of its place.
    await click('[data-lane-id="big"]');
    await seek(3);
    const drawn = await page.evaluate(`(() => {const r = ${q('.player-wrap [data-text-id="first"] [data-text-part]')}.getBoundingClientRect(); return {x: r.left + 4, y: r.top + r.height / 2};})()`);
    assert.ok(drawn.x < settled.left - 6, 'the text is away from its place');
    await page.click(drawn.x, drawn.y);
    await page.waitFor(`window.__studio.selection?.id === 'first'`, {what: 'the text under the pointer'});
    await click('.strip-btn[aria-label="Text"]');
    const aligned = [];
    for (const frame of [12, 2]) {
      await seek(frame);
      await click('[data-align="left"]');
      aligned.push((await text('first')).x);
      near(settled, await outline(), 'aligned left on frame ' + frame);
      await page.key('z', 4);
      await sleep(60);
    }
    assert.equal(aligned[0], aligned[1]);

    // The others of its kind get both, after a question when one has its own.
    await click('.strip-btn[aria-label="Animation"]');
    await click('[data-field="copy-animation"] button');
    assert.match(await page.evaluate(q('[data-field="copy-animation"]') + '.innerText'), /replaces other animations on 1 caption/);
    await click('[data-field="copy-animation"] .primary');
    assert.deepEqual(await moves('second'), {enter: 'slide', exit: 'fall'});
    assert.match(await page.evaluate(q('[data-field="copy-animation"]') + '.innerText'), /Animation matches the other caption/);
    await page.key('z', 4);
    assert.deepEqual(await moves('second'), {exit: 'none'});

    // Back to the style's own way. A popup only has its own.
    await tile('enter', 'auto');
    assert.deepEqual(await moves('first'), {exit: 'fall'});
    await playsOnce(8);
    await click('[data-lane-id="big"]');
    assert.equal(await page.evaluate(`document.querySelector('.inspector').innerText.includes('first frame')`), false);
    await tile('enter', 'type');
    assert.equal(await page.evaluate(`document.querySelector('.inspector').innerText.includes('first frame')`), true, 'a title that comes on is not on the cover');
    await click('[data-lane-id="ask"]');
    assert.deepEqual(await page.evaluate(`[document.querySelectorAll('.motion-tile').length, ${q('.inspector')}.innerText.includes('closes by itself')]`), [0, true]);
  });
  console.log('Editor passed · animations picked, played, copied and undone; a text is dragged, resized and aligned the same on its way as at rest');
}

const projects = await Promise.all(['moving', 'resting', 'editor'].map((part) => makeProject('motion-' + part, footage)));
const [moving, resting, editor] = projects;
await together(projects, [checkEditor(editor), checkMoving(moving).then(() => checkResting(resting))]);
