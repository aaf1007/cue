// What a failed export tells the creator, from errors as the renderer throws them.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {explainRenderFailure} from '../server/renderFailure.ts';
import {emptyEdit, totalFrames, type EditDoc} from '../shared/types.ts';

const FFPROBE = `Command failed with exit code 1: /private/var/folders/example/wave8/node_modules/@remotion/compositor-darwin-arm64/ffprobe -v error -select_streams a:0 -show_entries stream=channels:stream=start_time:format=duration:format=format_name -of default=nw=1 /var/folders/example/remotion-assets-dir/6209465828724205.mp4
[mov,mp4,m4a,3gp,3g2,mj2 @ 0x7a04c18000] moov atom not found
/var/folders/example/remotion-assets-dir/6209465828724205.mp4: Invalid data found when processing input`;
const UNPLACED = 'A media file could not be read. Check that your recordings play, reimport or replace any damaged one, then export again.';
const TERMINAL = 'The renderer stopped with an error. Export again. If it keeps happening, check the terminal running Studio for details.';

const edit: EditDoc = {...emptyEdit(), clips: [
  {id: 'a', src: 'raw/good.mp4', in: 2, out: 8}, // 0–179
  {id: 'b', src: 'raw/broken.mp4', in: 0, out: 3}, // 180–269
  {id: 'c', src: 'raw/good.mp4', in: 1, out: 4.05, speed: 2}, // 270–315: 45.75 frames, rounded
  {id: 'd', src: 'raw/broken.mp4', in: 0.5, out: 1.5, speed: 0.5}, // 316–375
]};

const failure = (message: string, frame?: unknown): Error =>
  Object.assign(new Error(message), {name: 'SymbolicateableError', frame});

test('an unreadable file points to the shot where the export stopped', () => {
  assert.equal(explainRenderFailure(failure(FFPROBE, 180), edit),
    'At shot 2 (broken.mp4), a media file could not be read. Check that recording first. Reimport a complete copy or replace it, then export again.');
});

test('the shot follows trims, speeds and repeated recordings to the frame', () => {
  assert.equal(totalFrames(edit), 376);
  for (const [frame, shot] of [
    [0, 'shot 1 (good.mp4)'], [179, 'shot 1 (good.mp4)'],
    [180, 'shot 2 (broken.mp4)'], [269, 'shot 2 (broken.mp4)'],
    [270, 'shot 3 (good.mp4)'], [315, 'shot 3 (good.mp4)'],
    [316, 'shot 4 (broken.mp4)'], [375, 'shot 4 (broken.mp4)'],
  ] as const) {
    const text = explainRenderFailure(failure(FFPROBE, frame), edit);
    assert.ok(text.startsWith(`At ${shot}, `), `frame ${frame}: ${text}`);
  }
});

test('no shot is named without a frame of this cut', () => {
  for (const frame of [undefined, null, '180', NaN, Infinity, -1, 180.5, 376]) {
    assert.equal(explainRenderFailure(failure(FFPROBE, frame), edit), UNPLACED, String(frame));
  }
  assert.equal(explainRenderFailure(new Error(FFPROBE), edit), UNPLACED);
  assert.equal(explainRenderFailure(FFPROBE, edit), UNPLACED);
});

test('a full disk is named as such, even inside command output and with a frame', () => {
  for (const message of [
    "ENOSPC: no space left on device, mkdtemp '/Users/example/out/.render-XXXXXX'",
    'Command failed with exit code 1: ffmpeg -i /tmp/in.mp4 /tmp/out.mp4\n/tmp/out.mp4: No space left on device',
  ]) {
    assert.equal(explainRenderFailure(failure(message, 180), edit),
      'Not enough disk space. Free up some space, then export again.');
  }
});

test('only a real startup error says that the export page did not open', () => {
  for (const message of [
    'Visited "http://localhost:3000/index.html" but got no response.',
    'net::ERR_CONNECTION_REFUSED at http://localhost:3001/index.html',
  ]) {
    assert.equal(explainRenderFailure(new Error(message), edit),
      "The export page didn't open. Export again. If it keeps happening, restart Studio.");
  }
  const media = 'Visited "http://localhost:3000/media/demo/raw/clip.mp4" but got no response.';
  assert.equal(explainRenderFailure(new Error(media), edit), media);
});

test('other command output and stack traces give way to short guidance, without a shot', () => {
  for (const message of [
    'Command failed with exit code 1: /private/var/folders/example/ffprobe -v error /var/folders/example/1.mp4',
    'Command was killed with SIGKILL (Forced termination): /private/var/folders/example/ffmpeg -i in.mp4',
    'FFmpeg quit with code 1 \nThe FFmpeg output was /var/folders/example/1.wav: Permission denied',
    'Cannot read properties of undefined\n    at Vlog (/private/var/folders/example/bundle.js:12:34)',
  ]) assert.equal(explainRenderFailure(failure(message, 180), edit), TERMINAL, message);
});

test('an ordinary message is kept word for word', () => {
  for (const message of [
    'The song raw/song.mp3 is missing. Choose it again or remove it, then export.',
    'The song was replaced after you added it.\nChoose it again, then export.',
    'Tried to launch the browser at /Applications/Google Chrome.app but it does not exist.',
    'The export was stopped because a command failed.',
  ]) assert.equal(explainRenderFailure(failure(message, 180), edit), message);
  assert.equal(explainRenderFailure('stopped', edit), 'stopped');
});
