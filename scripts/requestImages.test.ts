import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {desktopEditorBundle} from './desktopEditorBundle.ts';

const {CHROME,launch}=createRequire(import.meta.url)('./cdp.mjs');
const skip=!existsSync(CHROME) && 'Set STUDIO_CHROME to run desktop UI tests';

test('closing image review before the delayed mouse release keeps the original thumbnail focused', {skip}, async t=>{
  const files=await desktopEditorBundle(`
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {RequestImages} from './src/desktop/RequestImages.tsx';
    import {releaseFocusAfterMouse} from './src/focusRelease.ts';
    releaseFocusAfterMouse();
    const frames=[{description:'Sheet 1',url:'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>'}];
    const root=createRoot(document.body.appendChild(document.createElement('div')));
    flushSync(()=>root.render(<><button id="plain">Ordinary control</button>
      <RequestImages className="cue-request-frames" frames={frames}/></>));
    window.press=button=>{
      button.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
      button.focus();
      button.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
      flushSync(()=>button.click());
    };
  `,'https://review.invalid/');
  const page=await launch();
  t.after(()=>page.close());
  for(const file of files) if(file.path.endsWith('.js')) await page.evaluate(file.text);
  // Open and close in the same task. Pointer-up's queued release then lands
  // after the modal restored focus, even on a fast machine.
  for(const close of ['escape','button']) {
    const result=await page.evaluate(`(async()=>{
      const original=document.querySelector('.cue-image-thumbnail');
      press(original);
      const dialog=document.querySelector('.cue-image-review[open]');
      if ('${close}'==='escape') dialog.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      else press(dialog.querySelector('[aria-label="Close image review"]'));
      await new Promise(resolve=>setTimeout(resolve));
      return [!dialog.open,document.activeElement===original];
    })()`);
    assert.deepEqual(result,[true,true],close);
  }
  assert.equal(await page.evaluate(`(async()=>{
    press(document.querySelector('#plain'));
    await new Promise(resolve=>setTimeout(resolve));
    return document.activeElement===document.body;
  })()`),true);
});
