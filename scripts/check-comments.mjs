// Comments in the editor: C and a press on the video leaves one at a place, Enter alone leaves one on the moment. They are
// chosen from the list, the video and the ruler, changed, resolved and deleted, undone like any edit, and never in the
// video's own picture. STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-comments.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {diffShare, readRgb} from './img.mjs';
import {inEditor, makeProject, together, withRenderer} from './editor-page.mjs';

const film = (folder) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=270x480:rate=30', '-t', '3', '-pix_fmt', 'yuv420p', path.join(folder, 'raw/a.mp4')]);
const made = await makeProject('comments', film);

async function checkEditor() {
  made.save({clips: [{id: 'one', src: 'raw/a.mp4', in: 0, out: 2}, {id: 'two', src: 'raw/a.mp4', in: 1, out: 3}]});
  await inEditor(made, 'media', async ({page, q, at, click, seek}) => {
    const comments = () => page.evaluate('window.__studio.edit.comments ?? []');
    const frame = () => page.evaluate('window.__studio.frame');
    const focused = () => page.evaluate('document.activeElement.className + document.activeElement.ariaLabel');
    await seek(75);
    await page.key('c');
    await page.waitFor(`!!${q('[data-placing]')}`, {what: 'the video waiting for a place'});
    assert.match(await focused(), /New comment/, 'it can be typed at once');
    const video = await at('[data-placing]');
    await page.click(video.left + (video.right - video.left) * 0.25, video.top + (video.bottom - video.top) * 0.75);
    assert.match(await focused(), /New comment/, 'and still after the press on the video');
    await page.type('this egg');
    await page.key('Enter');
    let [first] = await comments();
    assert.deepEqual([first.clip, first.start, first.text], ['two', 0.5, 'this egg']);
    assert.ok(Math.abs(first.x - 0.25) < 0.01 && Math.abs(first.y - 0.75) < 0.01, `at ${first.x}, ${first.y}`);

    // On the moment only, with the video left alone.
    await seek(10);
    assert.equal(await page.evaluate(`!!${q('[data-pin]')}`), false, 'a pin shows around its moment only');
    await click('.comment-new textarea');
    await page.type('faster');
    await page.key('Enter');
    assert.deepEqual((await comments()).map(({text, x}) => [text, x === undefined]), [['this egg', false], ['faster', true]]);
    assert.equal(await page.evaluate('document.querySelectorAll("[data-mark]").length'), 2);
    assert.equal(await page.evaluate(q('.strip-count.calm') + '.textContent'), '2');

    // From the ruler, then changed in place.
    await page.key('Escape');
    await click(`[data-mark="${first.id}"]`);
    assert.equal(await frame(), 75);
    await page.waitFor(`!!${q('[data-pin].on')}`, {what: 'its pin'});
    await click(`[data-comment="${first.id}"] textarea`);
    await page.evaluate('document.activeElement.setSelectionRange(99, 99)');
    await page.type('!');
    [first] = await comments();
    assert.equal(first.text, 'this egg!');

    // Resolved: off the ruler, still in its list, and one undo opens it again.
    await click(`[data-comment="${first.id}"] [aria-label="Resolve"]`);
    assert.equal((await comments())[0].done, true);
    assert.equal(await page.evaluate('document.querySelectorAll("[data-mark]").length'), 1);
    await click('.comments h3');
    await page.key('z', 4);
    assert.equal((await comments())[0].done, undefined);
    await click(`[data-comment="${first.id}"] [aria-label="Delete comment"]`);
    assert.deepEqual((await comments()).map(({text}) => text), ['faster']);

    // Asked to do them, the assistant gets the words, and its answer is a review like any other.
    await page.key('Escape');
    await click('.comment-ask');
    await page.waitFor('document.querySelector(".chat")?.innerText.includes("Go through my open comments")', {what: 'the request in Chat'});
  });
  console.log('Editor passed · comments left, found, changed, resolved and handed to the assistant');
}

async function checkVideo() {
  const edit = {...made.save({width: 270, height: 480, clips: [{id: 'one', src: 'raw/a.mp4', in: 0, out: 1}]})};
  const talked = {...edit, comments: [{id: 'n', clip: 'one', x: 0.5, y: 0.5, text: 'NOT IN THE VIDEO'}]};
  await withRenderer(made, edit, async (still) => {
    const [plain, same] = [await still(edit, 5, path.join(made.folder, 'plain.png')), await still(talked, 5, path.join(made.folder, 'talked.png'))].map(readRgb);
    assert.equal(diffShare(plain, same), 0);
  });
  console.log('Video passed · a comment is never in it');
}

await together([made], [(async () => {
  await checkVideo();
  await checkEditor();
})()]);
