// node scripts/check-caption-drawing.mjs — isolated inspector, synthetic caption and throwaway browser.
import assert from 'node:assert/strict';
import path from 'node:path';
import {build} from 'vite';
import {launch} from './cdp.mjs';

const entry = path.resolve('drawing-test.tsx');
const source = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {TextInspector} from './src/components/TextInspector.tsx';
    import {emptyEdit} from './shared/types.ts';
    import {patchText} from './shared/texts.ts';
    import './src/theme.css';
    import './src/styles.css';
    import './src/assistant.css';
    const root = createRoot(document.getElementById('root'));
    const item = {id:'one', kind:'caption', text:'go *one by* one now', enter:'rise', exit:'fade', shake:true, clip:'a'};
    window.edit = {...emptyEdit(), texts:[item], clips:[{id:'a',src:'raw/synthetic.mp4',in:0,out:3}]};
    window.historyStack = [];
    let tab = 'motion';
    window.show = (next = tab) => {
      tab = next;
      root.render(<TextInspector project="synthetic" tab={tab} edit={edit} text={edit.texts[0]} frame={0}
        endGroup={() => {}} update={update} />);
    };
    const update = fn => {
      const next = fn(edit);
      if (next === edit) return;
      historyStack.push(edit);
      window.edit = next;
      show();
    };
    window.undo = () => { window.edit = historyStack.pop(); show(); };
    window.change = (text, follow) => update(doc => patchText(doc, item.id, {text, follow}));
    show();
`;
const {output} = await build({
  configFile: false, publicDir: false, logLevel: 'error',
  plugins: [{name: 'drawing-test', resolveId: id => id === entry ? entry : null, load: id => id === entry ? source : null}],
  build: {write: false, assetsInlineLimit: Infinity, rollupOptions: {input: entry, output: {format: 'iife'}}},
});
const page = await launch({width: 900, height: 680});
const {evaluate, waitFor} = page;
const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
const click = selector => evaluate(`${q(selector)}.click()`);
const set = (name, value) => evaluate(`(() => {
  const el = ${q(`dialog [aria-label="${name}"]`)};
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('change', {bubbles: true}));
})()`);
const read = () => evaluate('edit.texts[0]');
const action = name => click(`[data-drawing="${name}"]`);
const fits = () => evaluate(`[...document.querySelectorAll('dialog, .drawing-fields, .inspector, .drawing-tools')].every(el => el.scrollWidth <= el.clientWidth + 1)`);
try {
  await evaluate(`document.head.innerHTML='<base href="https://synthetic.invalid/">';document.body.innerHTML='<div id="root" class="app" style="width:272px"></div>'`);
  for (const file of output) {
    if (file.fileName.endsWith('.css')) await evaluate(`document.head.appendChild(document.createElement('style')).textContent=${JSON.stringify(file.source)}; void 0`);
    else if (file.type === 'chunk') await evaluate(file.code);
  }
  await waitFor('!!' + q('[data-side="enter"]'));
  const before = await read();
  await action('loop');
  await waitFor('!!' + q('dialog [data-caption-motion] path'));
  await waitFor(`${q('dialog [data-text-part="text"]')}.getBoundingClientRect().height > 14`, {what: 'caption is readable in the dialog'});
  await set('First word', '1');
  await set('Last word', '3');
  await set('Stroke width', '2.5');
  await set('Stroke color', '#8899ff');
  await set('Duration', '1.2');
  await set('Offset', '0.2');
  assert.deepEqual(await read(), before);
  await action('apply');
  const drawn = await read();
  const {originalMotion, ...rest} = drawn;
  assert.deepEqual(rest, before);
  assert.equal(originalMotion.anchor.first, 1);
  assert.equal(originalMotion.anchor.count, 3);
  assert.deepEqual(originalMotion.design.timing, {relativeTo: 'caption', duration: 1.2, offset: 0.2});
  assert.equal(originalMotion.design.layers[0].width, 2.5);
  assert.equal(originalMotion.design.layers[0].color.toLowerCase(), '#8899ff');
  assert.equal(await evaluate('historyStack.length'), 1);
  await action('edit');
  await set('Stroke width', '7');
  assert.equal(await evaluate(`${q('[aria-label="Drawing design"]')}.value`), 'saved');
  await set('Duration', '20');
  assert.equal(await evaluate(`${q('[data-drawing="apply"]')}.disabled`), true);
  await page.key('Escape');
  await waitFor('!document.querySelector("dialog")');
  assert.deepEqual(await read(), drawn);
  await evaluate('change("go one now"); show("text")');
  await waitFor('!!' + q('[data-drawing="repair"]'));
  assert.equal(await evaluate(`${q('[data-field="kind"]')}.disabled`), true);
  await action('repair');
  assert.equal(await evaluate(`${q('[data-drawing="apply"]')}.disabled`), true);
  await set('First word', '1');
  await set('Last word', '2');
  await action('apply');
  const rebound = await read();
  assert.equal(rebound.originalMotion.anchor.count, 2);
  assert.deepEqual(rebound.originalMotion.design, originalMotion.design);
  await action('remove');
  assert.deepEqual(await read(), {...before, text: rebound.text});
  await evaluate('undo()');
  await waitFor('!!' + q('[data-drawing="edit"]'));
  assert.deepEqual(await read(), rebound);
  await evaluate('undo(); show("position")');
  await waitFor('!!' + q('[data-drawing="repair"]'));
  await action('remove');
  await evaluate('change("go one now", {type:"highlight", at:[0,0.1,0.4]}); show("text")');
  await waitFor('!!' + q('[data-drawing="add"]'));
  await action('add');
  assert.equal(await evaluate(`${q('[aria-label="Drawing timing"]')}.value`), 'words');
  await set('After last word', '0.7');
  await action('apply');
  assert.deepEqual((await read()).originalMotion.design.timing, {relativeTo: 'words', offset: 0, tail: 0.7});
  await action('edit');
  await set('Drawing timing', 'clip');
  await set('Offset', '0.3');
  await action('apply');
  assert.deepEqual((await read()).originalMotion.design.timing, {relativeTo: 'clip', offset: 0.3, duration: 1.4});
  await action('remove');
  await evaluate('change("word ".repeat(290) + "x".repeat(350)); show("motion")');
  await waitFor('!!' + q('[data-drawing="burst"]'));
  await action('burst');
  await set('First word', '290');
  assert.ok(await fits(), 'long selected word fits');
  await set('Layer', '2');
  await set('Stroke width', '7');
  await click('[aria-label="Move drawing up"]');
  await click('[aria-label="Reset drawing position"]');
  await click('[aria-label="Move drawing right"]');
  for (const [width, height] of [[900, 680], [375, 580], [320, 460], [700, 360]]) {
    await page.viewport(width, height);
    assert.ok(await fits(), `overflow at ${width}×${height}`);
  }
  await action('apply');
  assert.deepEqual((await read()).originalMotion.design.layers.map(l => l.width), [6, 4, 7, 4]);
  assert.deepEqual((await read()).originalMotion.design.layers.map(l => l.keys[0].x), [0.02, 0.02, 0.02, 0.02]);
  await waitFor('!!' + q('[data-drawing="edit"]'));
  assert.ok(await fits(), 'long word in inspector fits');
  assert.deepEqual(page.errors, []);
  console.log('Caption drawing passed · loop preview, draft, edit, repair, remove, undo, multi-layer burst and narrow layouts');
} catch (error) {
  console.error(page.errors, await evaluate("document.body.innerText.slice(0,200)"));
  throw error;
} finally {
  await page.close();
}
