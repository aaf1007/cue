// Apply the actual engine and chat proposals with the timeline's editor handle.
// The staged server owns all project writes. No window, model or engine selection UI is needed.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {desktopEditorBundle} from './desktopEditorBundle.ts';
import {CHROME, launch} from './cdp.mjs';

const origin = 'https://cue-launch.invalid/';
const fixture = `
  import {createRoot} from 'react-dom/client';
  import './src/theme.css';
  import './src/styles.css';
  import './src/desktop/shell.css';
  import './src/desktop/desktop.css';
  import {EditingProvider} from './src/desktop/EditingContext.tsx';
  import {VideoWorkspace} from './src/desktop/VideoWorkspace.tsx';
  import {desktopApi} from './src/desktop/api.ts';
  import {DEFAULT_PREFERENCES} from './src/desktop/preferences.ts';

  window.EventSource = class { close() {} };
  window.openCut = async (id, projectId) => {
    const chat=!!projectId;
    if (chat) await desktopApi.setSharing({allowFrames:false,allowTranscript:false});
    const editor = window.editor = {current: null};
    const video = {id, projectId:projectId || 'demo', title:'Acorn', mediaIds:[], createdAt:0};
    const project = {id:video.projectId, title:'Launch', createdAt:0};
    const none = () => {};
    createRoot(document.getElementById('root')).render(<div className="cue-desktop" data-view="timeline">
      <div className="cue-surface"><EditingProvider initialSkills={chat ? undefined : []}>
        <VideoWorkspace video={video} project={project} editor={editor} active agent={chat}
          prefs={{...DEFAULT_PREFERENCES, model:'gpt-6-luna', muted:true}} configure={none} onMode={none} onRefresh={none}
          onIssue={issue=>{throw Error(issue)}} onLibrary={none} onRename={none} onStyles={none}/>
      </EditingProvider></div>
    </div>);
  };
`;

export async function withLaunchEditor(api, {id,pictures=[],projectId,route}, check) {
  assert.equal(CHROME, path.join(process.env.CUE_DESKTOP_ROOT, 'browser/chrome-headless-shell'));
  const files = await desktopEditorBundle(fixture, origin,{chat:!!projectId});
  const endpoint = '/api/project/' + id;
  const images = new Map(pictures.map(src => ['/media/'+id+'/'+src, readFileSync(path.join('videos',id,src))]));
  const page = await launch({args:['--mute-audio']});
  const errors = [];
  let writes = 0;
  const respond = async ({requestId, request}) => {
    const send = (type, bytes) => page.send('Fetch.fulfillRequest', {requestId, responseCode:200,
      responseHeaders:[{name:'Content-Type',value:type}], body:Buffer.from(bytes).toString('base64')});
    const {pathname, origin:site} = new URL(request.url);
    assert.equal(site, new URL(origin).origin);
    if (pathname === '/') return send('text/html','<!DOCTYPE html><html data-desktop="mac"><div id="root"></div></html>');
    if (images.has(pathname)) return send('image/png',images.get(pathname));
    const json = value => send('application/json',JSON.stringify(value));
    if (request.method === 'PUT') {
      assert.equal(pathname,endpoint+'/edit');
      const base = Object.entries(request.headers).find(([key])=>key.toLowerCase()==='x-base-hash')?.[1];
      assert.equal(base,(await api(endpoint)).hash);
      const result = await api(pathname,{method:'PUT',body:JSON.parse(request.postData),base});
      writes++;
      return json(result);
    }
    if (route && pathname.startsWith('/api/desktop/')) return json(await route(pathname,request));
    if (pathname==='/api/agents') return json({Codex:'ready',Claude:'unknown'});
    assert.equal(request.method,'GET');
    if ([endpoint,endpoint+'/hash',endpoint+'/pictures',endpoint+'/render'].includes(pathname)) return json(await api(pathname));
    return json(pathname.endsWith('/status') ? {sources:{},retryMs:null} : {});
  };
  try {
    await page.send('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
    page.on('Fetch.requestPaused', event => void respond(event).catch(error=>{
      errors.push(error);
      void page.send('Fetch.failRequest',{requestId:event.requestId,errorReason:'Failed'}).catch(()=>{});
    }));
    await page.goto(origin);
    for (const file of files) {
      await page.evaluate(file.path.endsWith('.css')
        ? "document.head.appendChild(document.createElement('style')).textContent="+JSON.stringify(file.text)+";void 0"
        : file.text);
    }
    await page.evaluate('openCut('+JSON.stringify(id)+','+JSON.stringify(projectId)+')');
    await page.waitFor('!!editor.current?.current()');
    await check(page,()=>writes);
    assert.deepEqual([...errors,...page.errors],[]);
  } catch (error) {
    throw errors[0] ?? page.errors[0] ?? error;
  } finally {
    await page.close();
  }
}

export async function checkLaunchEditor(api, {id, original, rendered, revised, pictures}) {
  const endpoint='/api/project/'+id;
  await withLaunchEditor(api,{id,pictures},async(page,writes)=>{
    const saved = async (edit, depth) => {
      await page.waitFor('__studio.undoDepth==='+depth+' && !__studio.dirty && !__studio.saving');
      assert.deepEqual(await page.evaluate('__studio.edit'),edit);
      assert.deepEqual((await api(endpoint)).edit,edit);
    };
    const apply = async (before, after) => {
      const args = JSON.stringify(before)+','+JSON.stringify(after);
      await page.evaluate('editor.current.assistant.apply('+args+').then(()=>true)');
    };
    const scene = 'document.querySelector(".player-wrap [data-motion-scene]")';
    const blue = 'getComputedStyle('+scene+').backgroundColor === "rgb(37, 99, 235)"';
    await saved(original,0);
    await apply(original,rendered);
    await saved(rendered,1);
    await page.waitFor(scene+'?.getBoundingClientRect().width > 0 && !('+blue+')');
    await apply(rendered,revised);
    await saved(revised,2);
    await page.waitFor(blue);
    for (const [key,edit,depth] of [[4,rendered,1],[4,original,0],[12,rendered,1],[12,revised,2]]) {
      await page.key('z',key);
      await saved(edit,depth);
    }
    await page.waitFor(blue);
    await page.evaluate('__studio.player.play();true');
    await page.waitFor('__studio.frame > 5 && !!'+scene);
    await page.evaluate('__studio.player.pause();true');
    assert.equal(writes(),6);
    console.log('Timeline showed the new color, saved two undos and two redos, and played after removal.');
  });
}
