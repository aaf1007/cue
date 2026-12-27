// Export a known edit using Cue, import its flattened MP4 and inspect the
// local request preview. No provider, project files or still sharing needed.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {makeCueRoot, stageCue} from './desktop-test.mjs';
import {startFixtureServer} from './desktopServerFixture.mjs';

const transitions = [undefined, 'dip-black', 'dip-white', 'dissolve', undefined];
const starts = [0, 45, 84, 132, 177];
const words = ['Morning view', 'Heading back', 'On the way', 'Almost there', 'Last stop'];

async function exportExample(api, id, src) {
  const endpoint = '/api/project/' + id;
  const {edit, hash} = await api(endpoint);
  const clips = [1.5, 1.3, 1.6, 1.5, 1.3].map((seconds, i) => ({
    src, id:'c' + i, in:i * 2, out:i * 2 + seconds, muted:true,
    ...(transitions[i] && {transition:{type:transitions[i], dur:.4}}),
    ...(i === 0 && {effects:{move:{type:'pan-right', amount:1}}}),
    ...(i === 4 && {effects:{look:{type:'mono'}}}),
  }));
  const texts = clips.map((clip, i) => ({
    id:'t' + i, kind:'caption', clip:clip.id, text:words[i], font:'Inter', scale:1.3, y:.54, x:.5,
    align:'center', color:'#ffffff', enter:'none', exit:'none',
  }));
  const saved = await api(endpoint + '/edit', {method:'PUT', base:hash, body:{...edit, clips, texts}});
  const job = await api(endpoint + '/render', {method:'POST', body:{filename:'Style example'}, base:saved.hash});
  assert.equal(job.started, true);
  const deadline = Date.now() + 150000;
  while (Date.now() < deadline) {
    const current = await api(endpoint + '/render');
    assert.equal(current.id, job.status.id);
    if (current.stage === 'done') return {hash:saved.hash, movie:await readFile(path.join('videos', id, current.out))};
    assert.ok(!['cancelled','error'].includes(current.stage), JSON.stringify(current));
    await delay(250);
  }
  assert.fail('Style reference export timed out.');
}

async function worker() {
  const api = await startFixtureServer();
  const post = (route, body) => api(route, {method:'POST', body});
  // A frozen grid makes horizontal travel measurable. In later shots the
  // moving patterns and bars partly obscure the changing white captions.
  const filter = ['testsrc2','smptehdbars','testsrc2','smptebars','testsrc2'].map((name, i) =>
    name + '=s=576x1024:r=30:d=2,setsar=1,format=yuv420p,' +
    (i === 0 ? 'drawgrid=w=82:h=75:t=4:c=white@0.7,trim=end_frame=1,loop=loop=59:size=1:start=0,setpts=N/(30*TB)' :
      i === 2 ? 'hflip' : i === 3 ? 'vflip' : 'null') + '[v' + i + ']'
  ).join(';') + ';[v0][v1][v2][v3][v4]concat=n=5:v=1:a=0';
  execFileSync(path.join(process.env.CUE_DESKTOP_ROOT,'tools/ffmpeg'),
    ['-nostdin','-v','error','-f','lavfi','-i',filter,'-c:v','libx264','-pix_fmt','yuv420p','source.mp4']);
  const project = await post('/api/desktop/projects', {title:'Example'});
  const add = (name, data) => post('/api/project/' + project.id + '/import?scope=project&name=' + name, data);
  const {mediaId, src} = await add('source.mp4', await readFile('source.mp4'));
  const {id} = await post('/api/desktop/videos', {title:'Round trip', projectId:project.id, mediaIds:[mediaId], style:'clean'});
  const {hash, movie} = await exportExample(api, id, src);
  const ref = await add('finished.mp4', movie);
  const preview = await post('/api/desktop/requests', {
    project:id, base:hash, conversation:randomUUID(), turn:randomUUID(), message:'Analyze the style.', selection:null,
    sharing:{details:true}, model:'gpt-6-luna', policy:'Ask', reference:{kind:'file', id:ref.mediaId, frames:false},
  });
  const {reference} = JSON.parse(preview.prompt.trim().split('\n').at(-1));
  assert.deepEqual(preview.frames, []);
  assert.ok(!words.some(text => preview.prompt.includes(text)));
  assert.doesNotMatch(preview.prompt, /finished\.mp4|source\.mp4/);
  assert.equal(preview.analysis.seconds, 7.2);
  assert.equal(reference.fps, 30);
  assert.deepEqual(reference.shots.map(s => s.transition?.type), transitions);
  reference.shots.forEach((shot, i) => {
    assert.ok(Math.abs(shot.fromFrame - starts[i]) <= 1, JSON.stringify(shot));
    if (shot.transition) assert.ok(Math.abs(shot.transition.dur - .4) <= 2 / 30);
  });
  assert.equal(reference.shots[0].effects.move.type, 'pan-right');
  assert.equal(reference.shots[4].effects.look.type, 'mono');
  assert.ok(Math.abs(reference.caption.y - .54) < .01);
  assert.ok(reference.caption.height > .02 && reference.caption.height < .04);
  assert.ok(reference.caption.color.match(/[0-9a-f]{2}/gi).every(channel => parseInt(channel, 16) > 230));
  console.log('Cue export reimported. Shot starts', reference.shots.map(s => s.fromFrame), 'caption', reference.caption);
  await api('/api/desktop/requests/' + preview.id, {method:'DELETE'});
  process.parentPort.emit('message', {data:'shutdown'});
}

if (process.argv[2] === '--worker') {
  try {
    await worker();
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
} else {
  const root = await makeCueRoot();
  try {
    const app = await stageCue(root);
    execFileSync(process.execPath, [import.meta.filename, '--worker'], {
      cwd:root, stdio:'inherit', timeout:200000, env:{
        CUE_DESKTOP_ROOT:app, STUDIO_REPO:root, STUDIO_STATE:path.join(root, 'state'),
        HOME:root, TMPDIR:root, CUE_TEST_ROOT:root, LANG:'en_US.UTF-8', PATH:path.join(app, 'tools') + ':/usr/bin:/bin',
      },
    });
  } finally {
    await rm(root, {recursive:true, force:true, maxRetries:5});
  }
}
