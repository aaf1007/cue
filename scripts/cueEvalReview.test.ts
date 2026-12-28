import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {compileFilm} from '../server/motionDirector.ts';
import {localFilm} from '../server/motionFilm.ts';
import {defaultMotion} from '../shared/motionBrief.ts';
import {toStoryboard} from '../shared/storyboard.ts';
import {scenePose} from '../shared/scene.ts';
import {emptyEdit} from '../shared/types.ts';
import {reviewCueEval} from './cueEvalReview.ts';
import {studyBrowser} from './motionStudyRender.ts';

const {CHROME} = createRequire(import.meta.url)('./cdp.mjs');
const browserExecutable = (() => {
  try { return studyBrowser(); } catch { return CHROME; }
})();
const browserTest = {skip: !existsSync(browserExecutable) && 'Install the study browser or set STUDIO_CHROME.'};
const empty = {...emptyEdit(), width: 1280, height: 720, texts: []};
const inlineMark = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><circle cx="50" cy="50" r="40" fill="white"/></svg>');

test('the offline inspector repairs a misplaced picture in a real compiled proposal without touching neighboring shots', browserTest, async () => {
  const logo = 'pictures/mark-abcdef01.png';
  const input = {edit: empty, brief: {...defaultMotion('Make a Cue launch film'), logo}};
  const scenes = [{shot: 1, name: 'Opening', layers: [{type: 'circle', id: 'iris', x: 'w/2', y: 'h/2', r: 100}]}];
  const {after: edit, targets} = await compileFilm(input, {scenes}, new AbortController().signal);
  const mark = edit.scenes![0].layers.find(layer => layer.id === 'mark')!;
  assert.equal(mark.type, 'image');
  mark.x = 200;
  const snapshot = structuredClone(edit);
  const review = await reviewCueEval({edit, targets, pictures: {[logo]: inlineMark}, browserExecutable});
  assert.deepEqual(review.warnings, []);
  assert.equal(review.passes, 2);
  assert.equal(review.corrections.length, 1);
  assert.ok(review.frames.includes(0) && review.frames.includes(209));
  const repaired = review.after.scenes![0].layers.find(layer => layer.id === 'mark')!;
  for (const progress of [0, 0.5, 1]) assert.ok(Math.abs(scenePose(repaired, progress).x - 640) < 0.1);
  assert.deepEqual(review.after.scenes!.slice(1), snapshot.scenes!.slice(1));
  assert.deepEqual(review.after.sounds, snapshot.sounds);
  assert.deepEqual(edit, snapshot);
});

test('a portrait launch keeps wide wordmarks and moving taglines inside the canvas', browserTest, async () => {
  const brief = {...defaultMotion('Make a launch film'), format: {width: 720, height: 1280},
    brand: 'WWW'.repeat(4), copy: 'Wide WWW '.repeat(9).trim()};
  const storyboard = toStoryboard({fps: 30, audio: 'silent', onsets: [], shots: Array.from({length: 27}, (_, i) => ({
    fromFrame: i * 6, frames: i === 26 ? 54 : 6, brightness: .4, chroma: .7, warmth: .4, motion: 0,
    palette: ['#102345'], sampleFrame: i * 6 + 2, confidence: .9,
  }))});
  const {after: edit, targets} = localFilm({edit: empty, brief, storyboard});
  for (const name of ['Wordmark', 'Tagline', 'End title']) assert.ok(edit.scenes!.some(scene => scene.name === name));
  const review = await reviewCueEval({edit, targets, pictures: {}, browserExecutable});
  assert.deepEqual(review.warnings, []);
  assert.equal(review.passes, 1);
});

test('one pass reports locked drift, missing assets and text clipping without mutating the proposal', browserTest, async () => {
  const edit = {...empty, scenes: [{
    version: 1 as const, id: 'intro', name: 'Intro', from: 0, frames: 4, locked: true, width: 1280, height: 720,
    layers: [
      {type: 'logo' as const, id: 'mark', x: 100, y: 360, size: 140},
      {type: 'image' as const, id: 'art', src: 'pictures/absent-abcdef01.png', width: 200, height: 200},
      {type: 'text' as const, id: 'copy', text: 'Long line '.repeat(16), font: 'Instrument Serif', size: 120, x: 640, y: 600},
    ],
  }]};
  const targets = {poses: [{scene: 'intro', layer: 'mark', x: 0.5, y: 0.5, frame: 0}]};
  const review = await reviewCueEval({edit, targets, pictures: {}, browserExecutable});
  assert.equal(review.passes, 1);
  assert.deepEqual(review.after, edit);
  assert.deepEqual(review.warnings, review.unresolved);
  assert.deepEqual(review.corrections, []);
  for (const issue of [/Locked/, /needs a picture for art/, /clipped text on copy/]) assert.match(review.warnings.join(' '), issue);
});

test('rejects external media and cancelled jobs before attempting browser startup', async () => {
  const options = {edit: empty, targets: {}, browserExecutable: '/no/review/browser'};
  for (const bad of ['https://example.org/private', 'file:///tmp/asset', 'data:text/html,script']) {
    await assert.rejects(reviewCueEval({...options, pictures: {image: bad}}), /inline image/);
  }
  await assert.rejects(reviewCueEval({...options, pictures: {}, signal: AbortSignal.abort()}), {name: 'AbortError'});
});

for (const mode of ['early exit', 'cancelled startup']) {
  test(`removes the temporary profile after ${mode}`, {skip: process.platform === 'win32'}, async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'cue-review-test-'));
    const executable = path.join(directory, 'fixture');
    const marker = executable + '.profile';
    const controller = new AbortController();
    try {
      writeFileSync(executable, '#!/bin/sh\nprintf "%s" "$HOME" > "$0.profile"\n' +
        (mode === 'early exit' ? 'exit 17\n' : 'exec /bin/sleep 30\n'), {mode: 0o700});
      const attempt = reviewCueEval({edit: empty, targets: {}, pictures: {}, browserExecutable: executable, signal: controller.signal});
      const rejected = assert.rejects(attempt, mode === 'early exit' ? /closed|EPIPE|ECONNRESET/ : {name: 'AbortError'});
      if (mode === 'cancelled startup') {
        const deadline = AbortSignal.timeout(10000);
        // Opening the marker and writing HOME are separate operations.
        while (!existsSync(marker) || !readFileSync(marker, 'utf8')) await delay(10, undefined, {signal: deadline});
        controller.abort();
      }
      await rejected;
      const profile = readFileSync(marker, 'utf8');
      assert.match(path.basename(profile), /^cue-eval-review-/);
      assert.equal(existsSync(profile), false);
    } finally {
      controller.abort();
      rmSync(directory, {recursive: true, force: true});
    }
  });
}
