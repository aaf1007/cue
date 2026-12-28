// Work the actual editor in the isolated library created by verify-editor.mjs.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {exportSound, inEditor, makeProject, previewLikeExport, together} from './editor-page.mjs';

const made = await makeProject('freehand', folder => {
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x17202e:size=540x960:rate=30',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '2', '-c:v', 'libx264', '-c:a', 'aac', path.join(folder, 'raw', 'video.mp4')]);
});
made.save({width: 540, height: 960, clips: [{id: 'one', src: 'raw/video.mp4', in: 0, out: 2}]});

async function check() {
  await inEditor(made, 'overlays', async ({page, at, click, seek}) => {
    await seek(9);
    await click('[data-overlays] .ink-open');
    const pad = await at('.ink-frame');
    const x = fraction => pad.left + (pad.right - pad.left) * fraction;
    const y = fraction => pad.top + (pad.bottom - pad.top) * fraction;
    const count = () => page.evaluate('document.querySelectorAll(".ink-pad [data-ink-stroke]").length');
    const tool = name => click(`.freehand [aria-label="${name}"]`);
    await page.drag(x(0.2), y(0.55), x(0.8), y(0.55));
    await tool('Coral');
    await tool('Star');
    await page.click(x(0.67), y(0.42));
    assert.equal(await count(), 2);
    await tool('Eraser');
    await page.click(x(0.5), y(0.55));
    assert.equal(await count(), 1);
    await tool('Undo stroke');
    assert.equal(await count(), 2);
    await click('.ink-clear');
    assert.equal(await count(), 0);
    await page.key('z', 4);
    await page.waitFor('document.querySelectorAll(".ink-pad [data-ink-stroke]").length === 2');
    await tool('Redo stroke');
    assert.equal(await count(), 0);
    await tool('Undo stroke');
    await tool('Pen');
    if (process.argv.includes('--keep')) fs.writeFileSync(path.join(made.folder, 'pad.png'), await page.screenshot());
    await click('.ink-controls .ink-open');
    await page.waitFor('!!document.querySelector(".ink-pad path[stroke-dashoffset]")', {what: 'ink replay'});
    await page.waitFor('document.querySelectorAll(".ink-pad [data-ink-stroke]").length === 2');
    await click('.freehand .primary');
    await page.waitFor('!!document.querySelector(".lane-block.k-drawing")');
    const drawing = await page.evaluate('window.__studio.edit.texts[0]');
    assert.equal(drawing.clip, 'one');
    assert.equal(drawing.start, 0.3);
    assert.equal(drawing.ink.strokes.length, 2);
    assert.equal(drawing.ink.strokes[1].color, '#FF675D');
    assert.ok(drawing.ink.strokes[0].points.length >= 10);
    assert.equal(await page.evaluate('window.__studio.undoDepth'), 1);
    await click('button[aria-label="Undo"]');
    assert.equal(await page.evaluate('window.__studio.edit.texts.length'), 0);
    await click('button[aria-label="Redo"]');
    await page.waitFor('!window.__studio.dirty && !window.__studio.saving');
  });
  const edit = JSON.parse(fs.readFileSync(path.join(made.folder, 'edit.json'), 'utf8'));
  assert.equal(edit.texts[0].ink.strokes.length, 2);

  await inEditor(made, 'overlays', async ({page, at, click, seek}) => {
    assert.deepEqual(await page.evaluate('window.__studio.edit'), edit);
    await seek(36);
    const lane = await at('.lane-block.k-drawing');
    await page.dblclick(lane.x, lane.y);
    await page.waitFor('document.querySelectorAll(".ink-pad [data-ink-stroke]").length === 2');
    await click('.ink-clear');
    await page.key('Escape');
    await page.waitFor('!document.querySelector(".ink-pad")');
    assert.deepEqual(await page.evaluate('window.__studio.edit'), edit);
    await click('.inspector .ink-open');
    await click('.ink-frame');
    await click('.freehand .primary');
    await page.waitFor('window.__studio.edit.texts[0].ink.strokes.length === 3');
    await click('button[aria-label="Undo"]');
    assert.deepEqual(await page.evaluate('window.__studio.edit'), edit);
    await click('.inspector .ink-open');
    await click('.ink-clear');
    await click('.freehand .danger');
    assert.equal(await page.evaluate('window.__studio.edit.texts.length'), 0);
    await click('button[aria-label="Undo"]');
    assert.deepEqual(await page.evaluate('window.__studio.edit'), edit);
    await page.waitFor('!window.__studio.dirty && !window.__studio.saving');
  });

  await previewLikeExport(made, edit, [8, 13, 26, 36].map(frame => ({frame, name: 'drawing'})), 0.0005);
  const {out} = await exportSound(made, edit);
  function pixels(frame) {
    const data = execFileSync('ffmpeg', ['-v', 'error', '-i', out, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {maxBuffer: 2 ** 22});
    let yellow = 0, coral = 0;
    for (let i = 0; i < data.length; i += 3) {
      if (data[i] > 175 && data[i + 1] > 160 && data[i + 2] < 150) yellow++;
      if (data[i] > 175 && data[i + 1] < 145 && data[i + 2] < 145) coral++;
    }
    return {yellow, coral};
  }
  assert.deepEqual(pixels(8), {yellow: 0, coral: 0});
  const early = pixels(13), complete = pixels(36);
  assert.ok(early.yellow > 100 && early.yellow < complete.yellow / 2 && early.coral === 0, JSON.stringify(early));
  assert.ok(complete.yellow > 1400 && complete.coral > 400, JSON.stringify(complete));
  console.log('Freehand passed · pointer input, history, reopening, preview parity and animated MP4');
}

await together([made], [check()]);
