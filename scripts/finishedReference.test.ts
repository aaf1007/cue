import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {analyzeFinishedVideo, sampleTimes} from '../server/finishedReference.ts';
import {repeatedCaption} from '../server/referenceCaption.ts';
import {referenceSummary} from '../server/assistantStyle.ts';
import {planEdit} from '../server/assistantPlan.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';

async function fixture(t: TestContext, filter: string, duration: number) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-finished-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const file = path.join(root, 'Private source name.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', filter, '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-metadata', 'title=Private Title', file]);
  return {file, duration, signal:new AbortController().signal};
}

const ramp = 'color=c=0xb07b55:s=144x256:d=0.5:r=30[a];color=c=0x4478b0:s=144x256:d=1.5:r=30[b];' +
  'color=c=gray:s=144x256:d=1:r=30[c];[a][b][c]concat=n=3:v=1:a=0';
test('a flattened MP4 yields ordered shot timing and estimated grades without filenames or metadata', async t => {
  const input = await fixture(t, ramp, 3);
  const result = await analyzeFinishedVideo(input);
  assert.equal(result.kind, 'file');
  assert.deepEqual(result.shots.map(shot => shot.frames / result.fps), [.5, 1.5, 1]);
  assert.deepEqual(result.shots.map(shot => shot.effects?.look?.type), ['warm', 'cool', 'mono']);
  const times = sampleTimes(result);
  assert.ok(times.length > 2 && times.length <= 6);
  assert.deepEqual([...new Set(times)].sort((a, b) => a - b), times);
  assert.ok(times[0] < .5 && times.at(-1)! > 2 && times.at(-1)! < 3);
  assert.doesNotMatch(JSON.stringify(referenceSummary(result)), /private|mp4|file:|\.mov|src"|metadata|path"/i);

  const before: EditDoc = {...emptyEdit(), style:'pixel', fps:30, texts:[
    {id:'quote', kind:'caption', clip:'clip2', font:'Caveat', text:'Original words', follow:{type:'highlight', at:[0,.7]}},
  ], clips:[0,1,2].map(i => ({id:'clip' + i, src:'raw/me.mov', in:1, out:5, speed:2, volume:.7,
    effects:{move:{type:'push-in'}, over:[{type:'grain'}]} }))};
  const proposal = (parts?: string[]) => planEdit({before, reference:result, media:[], selection:null,
    operations:[{op:'matchReference', parts}], policy:'Hybrid'})!;
  const appearance = proposal();
  assert.deepEqual(appearance.after.clips.map(clip => clip.out), [5,5,5]);
  assert.equal(appearance.after.style, before.style);
  assert.deepEqual(appearance.after.texts, before.texts);
  assert.equal(appearance.automatic, false);
  const matched = proposal(['shots','pacing']).after;
  assert.deepEqual(matched.clips.map(clip => clip.out), [2,4,5]);
  assert.deepEqual(matched.clips.map(clip => clip.effects?.look?.type), ['warm','cool','mono']);
  matched.clips.forEach((clip, i) => assert.deepEqual(clip, {...before.clips[i], out:clip.out,
    effects:{...before.clips[i].effects, look:result.shots[i].effects?.look}}));
  assert.deepEqual(matched.texts, before.texts);
  assert.deepEqual(proposal(['pacing']).after.clips.map(clip => clip.effects), before.clips.map(clip => clip.effects));
});

for (const [label, filter] of [
  ['one-frame flash', 'color=c=0xb07b55:s=144x256:d=2:r=30,drawbox=w=iw:h=ih:c=white:t=fill:enable=eq(n\\,24)'],
  ['three-frame flash', 'color=c=0xb07b55:s=144x256:d=2:r=30,drawbox=w=iw:h=ih:c=white:t=fill:enable=between(n\\,24\\,26)'],
  ['caption-sized overlay', 'color=c=blue:s=144x256:d=2:r=30,drawbox=x=12:y=180:w=120:h=24:c=white:t=fill:enable=between(t\\,.4\\,1.4)'],
  ['steady motion', 'testsrc2=s=144x256:d=2:r=30'],
  ['fade from black', 'color=c=white:s=144x256:d=2:r=30,fade=in:d=1'],
  ['fade to black', 'testsrc2=s=144x256:d=2:r=30,fade=out:st=1.6:d=0.4'],
  ['fade into the same scene', 'color=c=0x3879af:s=144x256:d=1:r=30,fade=out:st=0.8:d=0.2[a];' +
    'color=c=0x3879af:s=144x256:d=1:r=30,fade=in:d=0.2[b];[a][b]concat=n=2:v=1:a=0'],
] as const) test(label + ' does not create false hard cuts', async t => {
  const result = await analyzeFinishedVideo(await fixture(t, filter, 2));
  assert.equal(result.shots.length, 1);
  assert.equal(result.shots[0].frames, result.fps * 2);
  assert.equal(result.shots[0].effects?.move, undefined);
});

for (const [label, filter] of [
  ['moving subject', 'color=gray:s=288x432:d=2:r=30[bg];testsrc2=s=120x90:d=2:r=30[subject];[bg][subject]overlay=x=30+t*60:y=150'],
  ['grain', 'color=gray:s=288x432:d=2:r=30,noise=alls=80:allf=t'],
  ['fluctuating exposure', 'testsrc2=s=288x432:d=2:r=30,eq=brightness=.08*sin(t*4):eval=frame'],
  ['jump in framing', 'testsrc2=s=576x864:r=1:d=1,zoompan=z=1.16:x=if(lt(on\\,31)\\,0\\,50):y=50:d=60:s=288x432:fps=30'],
] as const) test(label + ' is insufficient evidence for a smooth camera move', async t => {
  const result = await analyzeFinishedVideo(await fixture(t, filter, 2));
  assert.ok(result.shots.every(shot => !shot.effects?.move));
});

for (const [filterName, type] of [
  ['fadeblack','dip-black'], ['fadewhite','dip-white'], ['fade','dissolve'],
] as const) {
  test('recognize ' + type + ' between different shots and apply it only where requested', async t => {
    const filter = 'testsrc2=size=288x512:rate=30:duration=2[a];testsrc2=size=288x512:rate=30:duration=2,hflip[b];' +
      '[a][b]xfade=transition=' + filterName + ':duration=0.4:offset=1.6,format=yuv420p';
    const reference = await analyzeFinishedVideo(await fixture(t, filter, 3.6));
    assert.equal(reference.shots.length, 2);
    const incoming = reference.shots[1];
    assert.ok(Math.abs(incoming.fromFrame - 48) <= 1);
    assert.equal(incoming.transition?.type, type);
    assert.ok(Math.abs(incoming.transition!.dur! - .4) <= 1 / 30);
    assert.ok(sampleTimes(reference).every(time => time < 1.6 || time >= 2));
    const clips = ['first','next','last'].map(id => ({id, src:'raw/other.mp4', in:0, out:2}));
    const before = {...emptyEdit(), clips, texts:[]};
    const propose = (parts: string[]) => planEdit({before, reference, media:[], selection:null, policy:'Hybrid',
      operations:[{op:'matchReference', parts}]});
    assert.deepEqual(propose(['transitions'])!.after.clips, [clips[0], {...clips[1], transition:incoming.transition}, clips[2]]);
    assert.ok(!propose(['shots'])?.after.clips.some(clip => clip.transition));
  });
}

test('an interrupted or unreadable file produces no partial style', async t => {
  const input = await fixture(t, ramp, 3);
  await assert.rejects(analyzeFinishedVideo({...input, signal:AbortSignal.abort()}), {name:'AbortError'});
  await fs.truncate(input.file, 10);
  await assert.rejects(analyzeFinishedVideo(input));
});

test('a recurring caption band yields only geometry and consistent ink, never one-off or conflicting detections', () => {
  const row = {y:.56, height:.03, ink:[245,250,245], text:'Private words'};
  const heading = {...row,y:.27};
  assert.equal(repeatedCaption([[row, row], [heading], [], []]), undefined);
  assert.equal(repeatedCaption([[row], [row], [], [], [], []]), undefined);
  assert.deepEqual(repeatedCaption([[heading,row],[],[{...row, y:.561}],[row]]), {height:.03,y:.556,color:'#f5faf5'});
  assert.deepEqual(repeatedCaption([[row],[{...row,ink:[0,0,0]}]]), {height:.03,y:.556});
});

test('word fragments can corroborate full centered lines on busy footage without setting their color or placement', () => {
  const line = {y:.546, height:.029, ink:[251,252,251]};
  const fragment = {y:.546, height:.023, partial:true, ink:[0,0,0]};
  const frames = [[{y:.52, height:.08}], [line], [fragment], [{...line,height:.023}], [fragment]];
  assert.deepEqual(repeatedCaption(frames), {y:.542, height:.029, color:'#fbfcfb'});
  assert.equal(repeatedCaption([[line], [fragment], [fragment], [fragment]]), undefined);
  assert.equal(repeatedCaption([[line], [line], [{...fragment, y:.37}], [], []]), undefined);
});

for (const [type, z, x, y] of [
  ['pan-right', '1.16', '(iw-iw/zoom)*on/44', 'ih/2-ih/zoom/2'],
  ['pan-left', '1.16', '(iw-iw/zoom)*(1-on/44)', 'ih/2-ih/zoom/2'],
  ['pan-up', '1.16', 'iw/2-iw/zoom/2', '(ih-ih/zoom)*(1-on/44)'],
  ['pan-down', '1.16', 'iw/2-iw/zoom/2', '(ih-ih/zoom)*on/44'],
  ['push-in', '1+0.16*on/44', 'iw/2-iw/zoom/2', 'ih/2-ih/zoom/2'],
  ['pull-out', '1.16-0.16*on/44', 'iw/2-iw/zoom/2', 'ih/2-ih/zoom/2'],
] as const) {
  test('a smooth ' + type + ' in a rendered file can be matched independently of its color', async t => {
    const filter = 'testsrc2=size=576x864:rate=1:duration=1,drawgrid=w=82:h=75:t=4:c=white@0.7,' +
      `zoompan=z='${z}':x='${x}':y='${y}':d=45:s=288x432:fps=30,drawbox=x=75:y=320:w=138:h=16:c=white:t=fill`;
    const reference = await analyzeFinishedVideo(await fixture(t, filter, 1.5));
    assert.equal(reference.shots.length, 1);
    const move = reference.shots[0].effects?.move;
    assert.equal(move?.type, type);
    assert.ok(move && (move.amount ?? 1) >= .75);
    const clip = {id:'one', src:'raw/other.mp4', in:0, out:3, effects:{look:{type:'warm'}, move:{type:'handheld'}}} as const;
    const before = {...emptyEdit(), clips:[clip], texts:[]};
    const proposal = planEdit({before, reference, media:[], selection:null, policy:'Hybrid',
      operations:[{op:'matchReference',parts:['motion']}]})!;
    assert.equal(proposal.automatic, false);
    assert.deepEqual(proposal.after.clips, [{...clip, effects:{...clip.effects, move}}]);
  });
}

for (const rate of ['15','25','30000/1001','50']) {
  test('noisy landscape montage at ' + rate + ' fps keeps every hard cut within one analysis frame', async t => {
    const fps = rate === '30000/1001' ? 30000 / 1001 : Number(rate);
    const segments: [string, number, string?][] = [
      ['smptehdbars',.77], ['rgbtestsrc',1.47], ['gradients',.55,':c0=0x65baaf:c1=0x18304e:speed=.08:seed=1'],
      ['testsrc',1.22], ['smptebars',.45], ['gradients',1.63,':c0=0x61212b:c1=0xb99594:speed=.04:seed=2'],
      ['testsrc2',1.07], ['rgbtestsrc',.92],
    ];
    const starts: number[] = [];
    let total = 0;
    const sources = segments.map(([name, seconds, options = ''], i) => {
      starts.push(total / fps);
      const frames = Math.round(seconds * fps);
      total += frames;
      return name + '=s=384x216:r=' + rate + options + ',trim=end_frame=' + frames +
        ',setpts=PTS-STARTPTS,setsar=1,format=yuv420p[v' + i + ']';
    });
    const filter = sources.join(';') + ';' + sources.map((_,i) => '[v' + i + ']').join('') +
      'concat=n=8:v=1:a=0,noise=alls=6:allf=t,drawbox=x=92:y=152:w=184:h=14:c=white:t=fill:enable=between(t\\,1.85\\,3.12)';
    const result = await analyzeFinishedVideo(await fixture(t, filter, total / fps));
    assert.equal(result.shots.length, starts.length);
    assert.ok(result.shots.every(shot => !shot.effects?.move));
    result.shots.forEach((shot, i) => assert.ok(Math.abs(shot.fromFrame - starts[i] * result.fps) <= 1 + 1e-6));
  });
}
