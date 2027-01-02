// Exercise two self-contained Mac builds using a generated, isolated library.
// Rollback restores the old *pair* of library and profile, leaving the upgraded copy in place.
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {constants} from 'node:fs';
import {cp, lstat, readFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {cueRequest, defaultApp, desktopSample, makeCueRoot, shortDesktopSample, startCue} from './desktop-test.mjs';
import {fingerprint} from './desktopIsolationImport.mjs';

const {values:{previous, app = defaultApp}} = parseArgs({options:{previous:{type:'string'},app:{type:'string'}}});
assert.ok(previous, 'Pass --previous with the path to an earlier Cue.app supporting isolated test profiles.');
const codeHash = bundle => {
  execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',bundle]);
  const {status,stderr:details} = spawnSync('/usr/bin/codesign',['-d','--verbose=4',bundle],{encoding:'utf8'});
  assert.equal(status,0,details);
  assert.match(details,/^Identifier=com\.aaf1007\.cue$/m);
  return details.match(/^CDHash=(\w+)$/m)[1];
};
const older = codeHash(previous);
const newer = codeHash(app);
assert.notEqual(older, newer, 'Choose two different app builds.');
console.log('Comparing',older,'with',newer);

const temporary = [];
async function emptyRoot() {
  const root = await makeCueRoot();
  temporary.push(root);
  return root;
}

async function copyClosedInstall(source) {
  const root = await emptyRoot();
  for (const dir of ['videos','userData']) {
    await cp(path.join(source,dir),path.join(root,dir),{
      recursive:true,force:false,errorOnExist:true,preserveTimestamps:true,
      mode:constants.COPYFILE_FICLONE,
      filter: async file => {
        const stat = await lstat(file);
        assert.ok(stat.isDirectory() || stat.isFile(), 'Unexpected special file in the closed test installation: '+path.basename(file));
        return true;
      },
    });
  }
  return root;
}

const editor = id => '/api/project/' + id;
const media = id => '/api/desktop/projects/' + id + '/media';
const prefs = 'cue.desktop.preferences.v1';
async function run(root, build, exercise) {
  // Skip onboarding only when creating the old profile. An upgrade must remember that choice.
  const page = await startCue({root,app:build,welcome:build===app});
  const api = (url,options) => cueRequest(page,url,options);
  const post = (url,body,base) => api(url,{method:'POST',body,base});
  const save = (id,edit,base) => api(editor(id)+'/edit',{method:'PUT',body:edit,base});
  try {
    if (build === app) assert.equal(await page.evaluate('!!document.querySelector(".cue-welcome")'), false);
    assert.equal((await api('/api/desktop/storage')).location, root);
    const result = await exercise({api,post,save,page});
    assert.deepEqual(page.errors,[]);
    return result;
  } finally {
    await page.close();
  }
}

async function seed(root) {
  const file = desktopSample(root);
  const source = await readFile(file);
  const spare = shortDesktopSample(file);
  return run(root,previous,async ({api,post,save,page}) => {
    const project = await post('/api/desktop/projects',{title:'Original interview'});
    const upload = (name,bytes) => api(editor(project.id)+'/import?scope=project&name='+name+'.mp4',
      {method:'POST',bytes:bytes.toString('base64')});
    const used = await upload('Interview',source);
    const unused = await upload('Extra',spare);
    const videos = [];
    for (const offset of [0,6]) {
      const {id} = await post('/api/desktop/videos',{projectId:project.id,title:'Two stories',brief:'Story '+offset,
        mediaIds:[used.mediaId,unused.mediaId]});
      const initial = await api(editor(id));
      const clip = {id:'take',src:used.src,in:offset,out:offset+2};
      if (!offset) clip.blur = [{x:.1,y:.1,w:.4,h:.4,from:.25,to:.75}];
      const edit = {...initial.edit,notes:'Story '+offset,clips:[clip],
        comments:[{id:'comment',clip:'take',text:'Review '+offset}],
        texts:[{id:'caption',clip:'take',kind:'caption',text:'Caption '+offset,dur:1,y:.7}]};
      const {hash} = await save(id,edit,initial.hash);
      const {stamp} = await post(editor(id)+'/kept',{name:'Before upgrade'},hash);
      videos.push({id,edit,stamp});
    }
    await page.evaluate(`localStorage.setItem('${prefs}', JSON.stringify({accent:"green", playbackRate:1.5}))`);
    await page.waitFor(`fetch('${media(project.id)}').then(r=>r.json()).then(rows=>rows.some(r=>r.id==='${unused.mediaId}'&&r.proxy))`,
      {timeout:60000,what:'the old version to finish preparing the unused recording'});
    return {project,used,unused,source,spare,videos};
  });
}

async function check(root,build,sample,{upgrade = false, changed = false} = {}) {
  await run(root,build,async ({api,post,page,save}) => {
    const {project,used,unused,source,spare,videos} = sample;
    const library = await api('/api/desktop/library');
    assert.deepEqual(library.projects.map(p => p.id), [project.id]);
    assert.equal(library.projects[0].damage,undefined);
    assert.deepEqual(library.videos.map(v=>v.id).sort(),videos.map(v=>v.id).sort());
    const rows = await api(media(project.id));
    assert.equal(rows.find(row=>row.id===used.mediaId)?.protected,true);
    assert.deepEqual(await readFile(path.join(root,'videos',project.id,used.src)),source);
    for (const [index,{id,edit,stamp}] of videos.entries()) {
      const video = library.videos.find(row => row.id === id);
      assert.deepEqual(video.mediaIds,changed ? [used.mediaId] : [used.mediaId,unused.mediaId]);
      const current = await api(editor(id));
      assert.deepEqual(current.edit,changed && !index ? {...edit,notes:'Newer cut'} : edit);
      assert.deepEqual(await api(editor(id)+'/kept/'+stamp),edit);
      if (upgrade && !index) await save(id,{...edit,notes:'Newer cut'},current.hash);
    }
    const settings = await page.evaluate(`JSON.parse(localStorage.getItem('${prefs}'))`);
    assert.equal(settings?.accent, changed ? 'orange' : 'green');
    assert.equal(settings?.playbackRate,1.5);
    if (changed) {
      const removed = await api('/api/desktop/projects/'+project.id+'/removed');
      assert.ok(removed.some(row=>row.mediaId===unused.mediaId && row.available));
    } else {
      assert.deepEqual(await readFile(path.join(root,'videos',project.id,unused.src)),spare);
    }
    if (upgrade) {
      const route = media(project.id)+'/'+unused.mediaId;
      const {blockers,token,detachVideoIds} = await api(route+'/usage');
      assert.deepEqual(blockers,[]);
      await post(route+'/remove',{token,detachVideoIds});
      await page.evaluate(`localStorage.setItem('${prefs}', JSON.stringify({accent:"orange",playbackRate:1.5}))`);
    }
  });
}

try {
  const original = await emptyRoot();
  const sample = await seed(original);
  const baseline = await fingerprint(original);
  const upgraded = await copyClosedInstall(original);
  await check(upgraded,app,sample,{upgrade:true});
  await check(upgraded,app,sample,{changed:true});
  const afterUpgrade = await fingerprint(upgraded);
  console.log('ok    Current build retained both cuts, media, comments, a named version, shared protection and preferences.');
  const rollback = await copyClosedInstall(original);
  await check(rollback,previous,sample);
  assert.deepEqual(await fingerprint(original),baseline,'The original installation changed');
  assert.deepEqual(await fingerprint(upgraded),afterUpgrade,'Rollback changed the upgraded copy');
  console.log('ok    Previous build recovered its original recordings, selections, cuts and profile from the backup.');
  console.log('ok    The backup and the newer work both remained untouched.');
} finally {
  for (const root of temporary) await rm(root,{recursive:true,force:true,maxRetries:5});
}
