// Mount real editor panels against synthetic media. No server, library or external requests.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {build} from 'esbuild';

const {launch, CHROME} = createRequire(import.meta.url)('./cdp.mjs');
const fixture = `
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {MediaBin} from './src/components/MediaBin.tsx';
  import {SourcePicker, TrimStrip} from './src/components/ClipSource.tsx';
  import {ClipFilm, ClipWave, refreshTimelineMedia} from './src/components/TimelineMedia.tsx';
  import {useAutoCaptions} from './src/components/AutoCaptions.tsx';
  import {VersionHistory} from './src/components/VersionHistory.tsx';
  import {api} from './src/api.ts';
  import {emptyEdit} from './shared/types.ts';
  import {sourceRulesForEdit} from './shared/sourcePrivacy.ts';

  const root = createRoot(document.body.appendChild(document.createElement('main')));
  const project = 'fixture';
  const source = {src:'raw/private.mov', thumb:'thumbs/private.jpg', duration:4, width:80, height:80};
  const other = {...source, src:'raw/public.mov', thumb:'thumbs/public.jpg'};
  const clip = {id:'shot', src:source.src, in:0, out:2};
  const saved = {...emptyEdit(), clips:[clip], texts:[]};
  const current = {...saved, clips:[{...clip, blur:[{x:0,y:0,w:1,h:1}]}]};
  api.versions = async () => ({versions:[{stamp:123, seconds:2, clips:1, texts:0}]});
  api.keptCuts = async () => ({versions:[]});
  api.version = async () => saved;
  // Keep the synthetic monitor mounted on about:blank, which has no media server.
  document.addEventListener('error', event => {
    if (event.target instanceof HTMLVideoElement) event.stopPropagation();
  }, true);
  window.calls = [];
  window.asked = [];
  window.refresh = () => refreshTimelineMedia(project);
  api.speech = async (_, src) => {
    calls.push(src);
    await new Promise(resolve => window.finish = resolve);
    return [{from:0,to:1,text:'secret'}];
  };
  window.fetch = async (_, init) => {
    const sources = {};
    for (const {src} of JSON.parse(init.body).items) {
      asked.push(src);
      sources[src] = {src, status:'ready', peaks:{status:'none'}, film:{status:'ready', cols:1, rows:1,
        cellW:1, cellH:1, times:[0], pad:0, url:'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='}};
    }
    return Response.json({sources});
  };
  function Editor({mode}) {
    const recording = {...source, protected:mode==='protected' || mode==='mixed', missing:mode==='missing'};
    const media = mode==='absent' ? [other] : [recording, other];
    const sourceRules = mode==='browser' ? undefined : recording.protected ? sourceRulesForEdit(current) : [];
    const audio = mode==='mixed' ? {...saved, clips:[clip, {...clip, id:'two', src:other.src}]} : saved;
    window.job = useAutoCaptions(project, audio, change => window.changed = change(audio), media);
    return <>
      <MediaBin project={project} media={media} used={new Set()}/>
      <SourcePicker project={project} clip={clip} media={media}/>
      <div style={{width:300}}><TrimStrip project={project} edit={saved} clip={clip} recording={recording} frame={0}/></div>
      <ClipFilm project={project} clip={clip} media={recording} fps={30} pps={60}/>
      <ClipWave project={project} clip={clip} media={recording} fps={30} pps={60}/>
      <VersionHistory project={project} media={media} current={current} sourceRules={sourceRules}
        onRestore={async edit => window.restored = edit} onClose={()=>{}}/>
    </>;
  }
  window.show = mode => flushSync(() => root.render(<Editor mode={mode}/>));
  window.q = selector => document.querySelector(selector);
  show('browser');
`;

test('secondary previews respond to a new sibling mask before decoding or applying stale speech', {
  skip: !existsSync(CHROME) && 'Set STUDIO_CHROME to run the editor fixture',
}, async () => {
  const result = await build({
    stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'},
    bundle: true, write: false, jsx: 'automatic', loader: {'.css': 'empty'},
    // Observe the decoder boundary, including a player that mounts and then disappears.
    plugins: [{name: 'player', setup(builder) {
      builder.onLoad({filter: /\/remotion\/fonts\.ts$/}, () => ({contents: 'export const bundledFont = () => null'}));
      builder.onLoad({filter: /\/CutPlayer\.tsx$/}, () => ({
        loader: 'tsx', contents: 'export function CutPlayer(){window.mounts=(window.mounts||0)+1; return <i id="player"/>}',
      }));
    }}],
  });
  const page = await launch();
  const {evaluate, waitFor} = page;
  try {
    await evaluate(result.outputFiles[0].text);
    await waitFor('!!q("#player") && document.querySelectorAll(".tm-tiles").length === 2');
    await evaluate('q(".batch-open").click()');
    await waitFor('!!q(".batch img")');
    assert.equal(await evaluate('document.querySelectorAll("img[src*=private]").length'), 2);
    await evaluate('show("protected")');
    assert.equal(await evaluate('document.querySelectorAll("img[src*=private],.tm-tiles,[style*=private],#player").length'), 0);
    assert.equal(await evaluate('document.querySelectorAll("img[src*=public]").length'), 2);
    assert.equal(await evaluate('q(".tm-poster").style.backgroundImage'), '');
    await evaluate('asked.length=0; refresh(); new Promise(resolve => setTimeout(resolve, 50))');
    assert.deepEqual(await evaluate('asked'), []);
    await evaluate('q(".batch .icon-btn").click()');
    await evaluate('show("browser"); q(".source-tile .bin-item").click(); window.pending=job.run("lines"); void 0');
    await waitFor('!!q(".source-monitor video") && !!q("#player")');
    await evaluate('window.previous=mounts; window.original=q("video"); show("protected"); finish(); pending');
    assert.equal(await evaluate('original.hasAttribute("src")'), false);
    assert.equal(await evaluate('document.querySelectorAll(".source-range input").length'), 2);
    assert.equal(await evaluate('!!q("video") || !!window.changed'), false);
    await evaluate('void job.run("lines")');
    assert.deepEqual(await evaluate('calls'), ['raw/private.mov']);
    for (const mode of ['missing', 'absent', 'protected']) {
      await evaluate(`show("${mode}")`);
      assert.equal(await evaluate('mounts'), await evaluate('previous'), mode);
      await evaluate('void job.run("lines")');
      assert.deepEqual(await evaluate('calls'), ['raw/private.mov'], mode);
    }
    assert.match(await evaluate('q(".version-review").textContent'), /hidden/i);
    await evaluate('q(".review-tabs button").click()');
    await waitFor('!!q("#player")');
    await evaluate('q(".review-tabs button:last-child").click()');
    await waitFor('!q("#player")');
    await evaluate('q(".version-review .primary").click()');
    await waitFor('window.restored?.clips[0].src === "raw/private.mov"');
    await evaluate('show("mixed"); window.task=job.run("lines"); finish(); task');
    assert.deepEqual(await evaluate('calls'), ['raw/private.mov', 'raw/public.mov']);
    assert.deepEqual(await evaluate('changed.texts.map(item => item.clip)'), ['two']);
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close();
  }
});
