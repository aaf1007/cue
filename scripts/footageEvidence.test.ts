import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {copyFile, mkdir, mkdtemp, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test, {after} from 'node:test';
import type {MediaInfo} from '../shared/types.ts';

const root = await mkdtemp(path.join(tmpdir(), 'cue-evidence-'));
process.env.STUDIO_REPO = root;
process.env.STUDIO_STATE = path.join(root, '.state');
const {inspectFootage, sampleTimes} = await import('../server/footageEvidence.ts');
after(() => rm(root, {recursive: true, force: true}));

const project = 'test';
const raw = path.join(root, 'videos', project, 'raw');
await mkdir(raw, {recursive: true});
await mkdir(path.join(raw, '../proxies'));
const take = (name: string, duration: number, extra: Partial<MediaInfo> = {}): MediaInfo =>
  ({src: 'raw/' + name, duration, width: 480, height: 480, rotation: 0, hdr: false, proxy: null, thumb: null, ...extra});
const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const signal = () => AbortSignal.timeout(120_000);

// Photographs that come with macOS, held as camera footage under names that say something else.
const photos = ['Road', 'Coastline'].map(name => `/System/Library/Desktop Pictures/.thumbnails/Big Sur ${name}.heic`);
const [road, coast] = [path.join(root, '1.png'), path.join(root, '2.png')];
const mac = process.platform === 'darwin' ? false : 'Vision needs a Mac';
const real = mac || (photos.every(photo => existsSync(photo)) ? false : 'this macOS has no sample photographs');
if (!real) [road, coast].forEach((file, i) => execFileSync('sips', ['-s', 'format', 'png', photos[i], '--out', file], {stdio: 'ignore'}));
function film(name: string, shots: [photo: string, seconds: number][], ...codec: string[]): void {
  ffmpeg(...shots.flatMap(([photo, seconds]) => ['-loop', '1', '-framerate', '10', '-t', String(seconds), '-i', photo]),
    '-filter_complex', shots.map((_, i) => `[${i}:v]scale=480:480,setsar=1[s${i}];`).join('') +
      shots.map((_, i) => `[s${i}]`).join('') + `concat=n=${shots.length},format=yuv420p`, ...codec, path.join(raw, name));
}

test('samples cover a blink, a short take and a long one without leaving the recording', () => {
  for (const [duration, count] of [[0.04, 1], [1, 3], [12, 3], [60, 6], [7200, 12]]) {
    const times = sampleTimes(duration);
    assert.equal(times.length, count);
    assert.ok(times[0] <= 1 && times.at(-1)! >= duration-1, 'Include the opening and ending of every take');
    assert.ok(times.every((at, i) => at >= 0 && at < duration && at > (times[i - 1] ?? -1)));
  }
});

test('what is in the picture is recognized at the time it happens, whatever the file is called', {skip: real}, async () => {
  film('kitchen.mp4', [[road, 30], [coast, 30]]);
  film('a dog.mp4', [[road, 0.4]]);
  const found = await inspectFootage(project, [take('kitchen.mp4', 60), take('a dog.mp4', 0.4)], signal());
  const long = found.get('raw/kitchen.mp4')!;
  assert.equal(long.status, 'visual');
  assert.equal(long.samples.length, 6);
  for (const {at, labels} of long.samples) {
    assert.equal(labels.includes('road'), at < 30, `${at}: ${labels}`);
    assert.equal(labels.includes('ocean'), at >= 30, `${at}: ${labels}`);
  }
  assert.ok(long.samples.some(({at}) => at === long.suggestedAt));
  const short = found.get('raw/a dog.mp4')!;
  assert.equal(short.status, 'visual');
  assert.ok(short.samples.length === 1 && short.samples[0].at < 0.4 && short.samples[0].labels.includes('road'));
  assert.doesNotMatch(JSON.stringify([...found.values()]), /kitchen|dog/);
});

const aerial = '/System/Library/Wallpapers/.default/Golden Gate.mov';
test('a moving 4K aerial is sampled across the take with its original HEVC frames', {
  skip: mac || (!existsSync(aerial) && 'No system aerial on this Mac'),
}, async ()=>{
  await copyFile(aerial,path.join(raw,'field.mov'));
  const found = await inspectFootage(project,[take('field.mov',60,{width:3840,height:2160})],signal());
  const {samples,status} = found.get('raw/field.mov')!;
  assert.equal(status,'visual');
  assert.ok(samples[0].at<10 && samples.at(-1)!.at>50);
  assert.ok(samples.some(s=>s.labels.includes('bridge')));
});

test('a format macOS cannot open is seen through its preview, and has timing alone without one', {skip: real}, async () => {
  film('take.webm', [[road, 3]], '-c:v', 'libvpx-vp9', '-deadline', 'realtime');
  ffmpeg('-i', path.join(raw, 'take.webm'), path.join(raw, '../proxies/take.mp4'));
  const alone = await inspectFootage(project, [take('take.webm', 3)], signal());
  assert.deepEqual(alone.get('raw/take.webm'), {status: 'timing', samples: []});
  const withPreview = take('take.webm', 3, {proxy: 'proxies/take.mp4'});
  const labels = async () => (await inspectFootage(project, [withPreview], signal())).get('raw/take.webm')!.samples.flatMap(s => s.labels);
  assert.ok((await labels()).includes('road'));
  film('replacement.mp4', [[coast, 3]]);
  await rename(path.join(raw, 'replacement.mp4'), path.join(raw, '../proxies/take.mp4'));
  const updated = await labels();
  assert.ok(updated.includes('ocean') && !updated.includes('road'));
  const without = await inspectFootage(project, [take('take.webm', 3)], signal());
  assert.deepEqual(without, alone);
  await rm(path.join(raw, '../proxies/take.mp4'));
  assert.deepEqual(await inspectFootage(project, [withPreview], signal()), alone);
});

test('a recording replaced at the same path is looked at again', {skip: real}, async () => {
  film('take.mp4', [[road, 2]]);
  film('next.mp4', [[coast, 2]]);
  const labels = async () => (await inspectFootage(project, [take('take.mp4', 2)], signal())).get('raw/take.mp4')!.samples.flatMap(s => s.labels);
  const first = await labels();
  assert.ok(first.includes('road'));
  assert.deepEqual(await labels(), first);
  await rename(path.join(raw, 'next.mp4'), path.join(raw, 'take.mp4'));
  const second = await labels();
  assert.ok(second.includes('ocean') && !second.includes('road'));
});

test('a covered lens gives timing alone, never an invented night sky', {skip: mac}, async () => {
  const glow = 'gradients=s=540x960:x0=0:y0=0:x1=1080:y1=1920:speed=0.00001:d=1:c0=black:c1=';
  const covered = {black: 'color=black:s=320x240:d=1', noise: 'color=black:s=540x960:d=1,noise=alls=50:allf=t',
    glow: glow + '0x281810,noise=alls=12:allf=t', 'brighter glow': glow + '0x503020,noise=alls=12:allf=t'};
  for (const [name, input] of Object.entries(covered)) ffmpeg('-f', 'lavfi', '-i', input, '-pix_fmt', 'yuv420p', path.join(raw, name + '.mp4'));
  const found = await inspectFootage(project, Object.keys(covered).map(name => take(name + '.mp4', 1)), signal());
  for (const [src, {status, samples}] of found) {
    assert.equal(status, 'timing', src);
    assert.equal(samples.length, 3);
    assert.ok(samples.every(s => !s.labels.length));
  }
});

test('every recording is counted, and one that cannot be used does not cost the others theirs', async () => {
  ffmpeg('-f', 'lavfi', '-i', 'testsrc=s=160x120:d=1', '-pix_fmt', 'yuv420p', path.join(raw, 'good.mp4'));
  const names = Array.from({length: 60}, (_, i) => `take ${i}.mp4`);
  for (const name of names) await copyFile(path.join(raw, 'good.mp4'), path.join(raw, name));
  await writeFile(path.join(raw, 'damaged.mp4'), 'not a video');
  await writeFile(path.join(raw, 'empty.mp4'), '');
  const unusable = [take('absent.mp4', 3), take('damaged.mp4', 3), take('empty.mp4', 3), take('good.mp4', NaN), take('../../../good.mp4', 1),
    take('take 1.mp4', 1, {missing: true}), take('take 2.mp4', 1, {protected: true})];
  const media = [...unusable.slice(0, 5), ...names.map(name => take(name, 1))];
  const found = await inspectFootage(project, media, signal());
  assert.deepEqual([...found.keys()], media.map(m => m.src));
  for (const {src} of unusable.slice(0, 5)) assert.deepEqual(found.get(src), {status: 'unavailable', samples: []});
  for (const name of names) assert.notEqual(found.get('raw/' + name)!.status, 'unavailable');
  // Even one already looked at stays closed once it is protected or missing.
  for (const item of unusable.slice(5)) {
    assert.deepEqual((await inspectFootage(project, [item], signal())).get(item.src), {status: 'unavailable', samples: []});
  }
});

test('without the helper a recording keeps its timing, and a damaged one is still told apart', async () => {
  const code = `
    import assert from 'node:assert/strict';
    import {inspectFootage} from './server/footageEvidence.ts';
    const media = ['good', 'damaged'].map(name => ({src: 'raw/' + name + '.mp4', duration: 1}));
    const found = await inspectFootage('test', media, AbortSignal.timeout(60000));
    assert.deepEqual([...found.values()].map(v => v.status), ['timing', 'unavailable']);`;
  const empty = path.join(root, 'no helpers');
  await mkdir(empty, {recursive: true});
  // A desktop build missing its helper, so nothing is compiled in its place.
  execFileSync(process.execPath, ['--input-type=module', '-e', code],
    {cwd: new URL('../', import.meta.url), env: {...process.env, CUE_PREBUILT_TOOLS: '1', STUDIO_STATE: empty}, stdio: 'pipe'});
});

test('cancelling stops the work and is never reported as a result', async () => {
  await assert.rejects(inspectFootage(project, [take('good.mp4', 1)], AbortSignal.abort()), {name: 'AbortError'});
  const names = Array.from({length: 40}, (_, i) => `later ${i}.mp4`);
  for (const name of names) await copyFile(path.join(raw, 'good.mp4'), path.join(raw, name));
  const stop = new AbortController();
  const running = inspectFootage(project, names.map(name => take(name, 1)), stop.signal);
  setTimeout(() => stop.abort(), 150);
  const started = performance.now();
  await assert.rejects(running, {name: 'AbortError'});
  assert.ok(performance.now() - started < 5000);
});
