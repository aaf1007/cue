// node scripts/check-fonts.mjs — a cold Vlog render with no library or network fonts.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {bundle} from '@remotion/bundler';
import {openBrowser, renderStill, selectComposition} from '@remotion/renderer';
import {CHROME} from './cdp.mjs';
import {FONTS} from '../remotion/styles.ts';
import {emptyEdit} from '../shared/types.ts';

// Hold back the promise for just the italic face. Even if the browser has already
// decoded every file, a frame must wait until the last load() resolves.
function observeFonts() {
  const load = FontFace.prototype.load;
  FontFace.prototype.load = async function () {
    const face = await load.call(this);
    if (face.style === 'italic') {
      await document.fonts.ready;
      await new Promise(resolve => setTimeout(resolve, 500));
      const loaded = [...document.fonts].filter(f => f.status === 'loaded').map(f => [f.family.replaceAll('"', ''), +f.weight, f.style]);
      console.log('font check ' + JSON.stringify({ready: window.remotion_renderReady, loaded}));
    }
    return face;
  };
  document.addEventListener('securitypolicyviolation', event => console.error('blocked ' + event.blockedURI));
}

const serveUrl = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-fonts-'));
try {
  await bundle({
    entryPoint: path.resolve(import.meta.dirname, '../remotion/index.ts'),
    outDir: serveUrl, publicDir: path.join(serveUrl, 'empty-public'), enableCaching: false,
  });
  const page = path.join(serveUrl, 'index.html');
  const policy = `<meta http-equiv="Content-Security-Policy" content="font-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'">`;
  const probe = `<script>(${observeFonts.toString()})()</script>`;
  await fs.writeFile(page, (await fs.readFile(page, 'utf8')).replace('<head>', '<head>' + policy + probe));

  const edit = {...emptyEdit(), style: 'serif', clips: [{id: 'a', src: 'sample', in: 0, out: 1}],
    texts: [{id: 'a.caption', clip: 'a', kind: 'caption', text: 'The *first* frame', enter: 'none'}]};
  const browser = {browserExecutable: CHROME, chromeMode: 'chrome-for-testing'};
  const options = {serveUrl, ...browser, inputProps: {edit, urls: {}}};
  const logs = [];
  const onBrowserLog = log => logs.push(log.text);
  const composition = await selectComposition({...options, id: 'Vlog', onBrowserLog});
  const selectionLogs = logs.splice(0);
  await renderStill({...options, composition, frame: 0, onBrowserLog});
  assert.deepEqual([...selectionLogs, ...logs].filter(line => line.startsWith('blocked ')), []);
  const report = logs.find(line => line.startsWith('font check '));
  assert.ok(report, 'The frame finished before the last font loaded');
  const {ready, loaded} = JSON.parse(report.slice('font check '.length));
  assert.equal(ready, false, 'Remotion reported ready while the italic font was still pending');
  const expected = Object.entries(FONTS).filter(([name]) => name !== 'System').flatMap(([family, {weights, italic}]) =>
    weights.flatMap(weight => (italic ? ['normal', 'italic'] : ['normal']).map(style => [family, weight, style])));
  assert.deepEqual(loaded.sort(), expected.sort());
  console.log(`Cold export waited for all ${loaded.length} local faces.`);

  const assets = (await fs.readdir(serveUrl)).filter(name => name.endsWith('.woff2'));
  assert.equal(assets.length, 10);
  await fs.unlink(path.join(serveUrl, assets[0]));
  // A failed render can reject while Chrome is still requesting resources.
  // Close this fresh browser before removing its bundle.
  const puppeteerInstance = await openBrowser('chrome', browser);
  try {
    await assert.rejects(renderStill({...options, composition, frame: 0, puppeteerInstance, timeoutInMilliseconds: 8000}),
      /Could not load bundled font .+ \d+ (normal|italic)/);
  } finally {
    await puppeteerInstance.close({silent: true});
  }
  console.log('A missing bundled font stopped export.');
} finally {
  await fs.rm(serveUrl, {recursive: true, force: true});
}
