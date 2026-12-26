// CUE_MOTION_BROWSER=1 node --test scripts/render-motion.test.ts
// A standalone Player with in-memory fonts and synthetic captions. No server or project files.
import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'vite';
import {STYLE_NAMES, emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';
import {updateClip} from '../shared/captionTiming.ts';
import {trimEdge} from '../src/mediaEdit.ts';
import {bindMotion} from '../shared/originalMotion.ts';
import {coralBurst, yellowLoop} from '../shared/motionExamples.ts';
import {splitClip, patchText} from '../shared/texts.ts';

const entry = `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {Player} from '@remotion/player';
  import {TextLayer} from '/remotion/text.tsx';
  import {lookFor} from '/remotion/styles.ts';
  const root = createRoot(document.body.appendChild(document.createElement('main')));
  const next = () => new Promise(resolve => requestAnimationFrame(resolve));
  window.show = async (edit, frame) => {
    flushSync(() => root.render(React.createElement(Player, {
      key: frame, component: TextLayer, inputProps: {edit, look: lookFor(edit.style)},
      initialFrame: frame, durationInFrames: 90, fps: 30, compositionWidth: 1080,
      compositionHeight: 1920, style: {width: 540, height: 960},
    })));
    await document.fonts.ready;
    await next();
    await next();
    const caption = document.querySelector('[data-text-part="text"]');
    const paths = [...document.querySelectorAll('[data-caption-motion] path')];
    const words = [...caption.querySelectorAll('span')].filter(s => !s.childElementCount && s.textContent.trim());
    const spoken = words.find(s => s.style.color)?.textContent.trim();
    const boxes = words.slice(1, 4).map(s => {
      const range = document.createRange();
      range.selectNodeContents(s.firstChild);
      range.setEnd(s.firstChild, s.textContent.trimEnd().length);
      const r = range.getBoundingClientRect();
      return [r.left, r.right, r.bottom];
    });
    const lines = paths.map(p => {
      const r = p.getBoundingClientRect();
      return [r.left, r.right, r.bottom];
    });
    return {boxes, lines, spoken, ink: paths.map(p => p.getAttribute('stroke')), phase: paths[0]?.getAttribute('stroke-dashoffset')};
  };
`;

test('Player tracks glyphs through movement, reflow, split and repair at half scale', {skip: process.env.CUE_MOTION_BROWSER !== '1'}, async () => {
  const result = await build({
    configFile: false, logLevel: 'error',
    plugins: [{name: 'motion-test', resolveId: id => id === 'motion-test' ? id : undefined, load: id => id === 'motion-test' ? entry : undefined}],
    build: {write: false, assetsInlineLimit: 1e6, rollupOptions: {input: 'motion-test', output: {format: 'iife'}}},
  });
  assert.ok('output' in result);
  const script = result.output.find(file => file.type === 'chunk');
  assert.ok(script?.type === 'chunk');
  const {launch} = await import(new URL('./cdp.mjs', import.meta.url).href);
  const page = await launch();
  try {
    await page.evaluate("document.head.appendChild(document.createElement('base')).href = 'http://127.0.0.1/'");
    await page.evaluate(script.code);
    const show = async (doc: EditDoc, frame = 19) => page.evaluate(`window.show(${JSON.stringify(doc)},${frame})`);
    const base: TextItem = {
      id: 'line', kind: 'caption', clip: 'a', text: 'go *one by one* now',
      follow: {type: 'highlight', at: [0, 0.25, 0.5, 0.75, 1]},
    };
    const select = {first: 1, count: 3, fps: 30};
    const line = bindMotion(base, {
      version: 1, timing: {relativeTo: 'caption', offset: 0, duration: 2},
      layers: [{color: '#112233', width: 3, path: [['M', 0, 1], ['L', 1, 1]], keys: [{at: 0, draw: 0}, {at: 1, draw: 1}]}],
    }, select);
    const doc: EditDoc = {
      ...emptyEdit(), clips: [{id: 'a', src: 'raw/synthetic.mp4', in: 0, out: 3}],
      texts: [{...base, originalMotion: line}],
    };
    const near = (actual: number[], wanted: number[]) => {
      assert.equal(actual.length, wanted.length);
      actual.forEach((v, i) => assert.ok(Math.abs(v - wanted[i]) < 0.25, `${actual} vs ${wanted}`));
    };
    const first = await show(doc);
    assert.equal(first.lines.length, 1);
    near(first.lines[0], [first.boxes[0][0], first.boxes[2][1], first.boxes[2][2]]);
    for (const style of STYLE_NAMES) {
      const variant = await show({...doc, style});
      assert.equal(variant.lines.length, 1, style);
      near(variant.lines[0], [variant.boxes[0][0], variant.boxes[2][1], variant.boxes[2][2]]);
    }
    const moved = await show(patchText(doc, 'line', {x: 0.3, y: 0.2, scale: 1.25}));
    assert.ok(moved.lines[0][0] < first.lines[0][0] && moved.lines[0][2] < first.lines[0][2]);
    near(moved.lines[0], [moved.boxes[0][0], moved.boxes[2][1], moved.boxes[2][2]]);
    const wrapped = await show(patchText(doc, 'line', {w: 0.09}));
    assert.equal(wrapped.lines.length, 3);
    wrapped.lines.forEach((r: number[], i: number) => near(r, wrapped.boxes[i]));
    const hardWrap = await show(patchText(doc, 'line', {text: 'go *one\nby one* now'}));
    assert.equal(hardWrap.lines.length, 2);
    near(hardWrap.lines[0], hardWrap.boxes[0]);
    near(hardWrap.lines[1], [hardWrap.boxes[1][0], hardWrap.boxes[2][1], hardWrap.boxes[2][2]]);
    const halves = splitClip(doc, 'a', 15, 'b', () => 'second');
    const split = await show(halves);
    assert.equal(split.phase, first.phase);
    assert.equal(split.spoken, 'by');
    assert.deepEqual(split.lines, first.lines);
    const discarded = await show(patchText(halves, 'second', {originalMotion: undefined}));
    assert.equal(discarded.spoken, 'by');
    assert.deepEqual(discarded.lines, []);
    const broken = patchText(doc, 'line', {text: 'go one one now'});
    assert.deepEqual((await show(broken)).lines, []);
    const repaired = bindMotion(broken.texts[0], coralBurst, {...select, count: 2});
    assert.equal((await show(patchText(broken, 'line', {originalMotion: repaired}))).lines.length, 4);
    const loop = patchText(doc, 'line', {originalMotion: bindMotion(base, yellowLoop, select)});
    assert.deepEqual((await show(loop)).ink, ['#FFDA26']);
    assert.deepEqual((await show(loop, 3)).lines, []);
    const trimmed = trimEdge(loop, 'a', 'in', 0.2);
    assert.equal((await show(trimmed, 9)).spoken, 'by');
    assert.equal((await show(trimmed, 13)).phase, (await show(loop, 19)).phase);
    const fast = updateClip(loop, 'a', c => ({...c, speed: 2}));
    assert.equal((await show(fast, 8)).spoken, 'by');
    assert.deepEqual((await show(fast, 8)).ink, ['#FFDA26']);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});
