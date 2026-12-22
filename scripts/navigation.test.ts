import test from 'node:test';
import assert from 'node:assert/strict';
import {adjacentEdit, parseTimecode, timecode} from '../src/navigation.ts';
import {totalFrames, type Clip} from '../shared/types.ts';

const clip = (id: string, seconds: number, speed?: number): Clip => ({id, src: `raw/${id}.mp4`, in: 1, out: 1 + seconds, speed});
// 60, 45, 1 and 80 frames at 30 fps: starts at 0, 60, 105 and 106, last frame 185.
const cut = {fps: 30, clips: [clip('normal', 2), clip('fast', 3, 2), clip('blink', 0.01), clip('slow', 2, 0.75)]};
const HOUR = 30 * 3600;

test('the three formats reach the same frame', () => {
  for (const typed of ['00:00:12:15', '0:0:12:15', '12.5', ' 12.5 ']) assert.equal(parseTimecode(typed, 30, HOUR), 375, typed);
  for (const typed of ['00:01:05:00', '01:05', '1:05', '65', '65.']) assert.equal(parseTimecode(typed, 30, HOUR), 1950, typed);
  assert.equal(parseTimecode('.5', 30, HOUR), 15);
  assert.equal(parseTimecode('0', 30, HOUR), 0);
  assert.equal(parseTimecode('90:00', 30, 3 * HOUR), 1.5 * HOUR);
});

test('a time past the end stops on the last playable frame', () => {
  for (const typed of ['10', '00:10', '99:00:00:00', '9'.repeat(400)]) assert.equal(parseTimecode(typed, 30, 300), 299, typed);
  assert.equal(parseTimecode('00:00:09:29', 30, 300), 299);
  assert.equal(parseTimecode('5', 30, 1), 0);
});

test('anything else is refused', () => {
  for (const typed of [
    '', ' ', '.', ':', 'abc', '-1', '+1', '1e3', '0x10', 'Infinity', '1,5', '1.2.3', '12s', '1 2',
    '1:', ':30', '1:60', '1:2.5', '1:-5', '00:01:05', '0:60:00:00', '0:00:60:00', '0:00:00:30', '0:0:0:0:0',
  ]) assert.equal(parseTimecode(typed, 30, HOUR), null, JSON.stringify(typed));
});

test('every timecode shown reads back as its own frame, at whole and fractional rates', () => {
  for (const fps of [12.5, 23.976, 24, 25, 29.97, 30000 / 1001, 30, 59.94, 60, 120]) {
    const total = Math.ceil(fps * 400);
    for (let frame = 0; frame < total; frame++) {
      const shown = timecode(frame, fps).join(':');
      assert.equal(parseTimecode(shown, fps, total), frame, `${shown} at ${fps} fps`);
    }
  }
});

test('a whole second at a fractional rate shows as that second, however it is typed', () => {
  for (const typed of ['20', '0:20', '00:00:20:00']) assert.equal(parseTimecode(typed, 29.97, 3000), 600, typed);
  assert.deepEqual(timecode(600, 29.97), ['00', '00', '20', '00']);
  assert.equal(parseTimecode('20.5', 29.97, 3000), 614);
});

test('a frame missing from just that second is refused, and its neighbors are not', () => {
  const cases: {fps: number; missing: string; valid: [string, number][]}[] = [
    {fps: 29.97, missing: '00:00:33:29', valid: [['00:00:32:29', 989], ['00:00:33:28', 1018], ['00:00:34:00', 1019], ['00:00:34:29', 1048]]},
    {fps: 30000 / 1001, missing: '00:00:33:29', valid: [['00:00:32:29', 989], ['00:00:33:28', 1018], ['00:00:34:00', 1019], ['00:00:34:29', 1048]]},
    {fps: 23.976, missing: '00:00:41:23', valid: [['00:00:40:23', 983], ['00:00:41:22', 1006], ['00:00:42:00', 1007], ['00:00:42:23', 1030]]},
    {fps: 59.94, missing: '00:00:16:59', valid: [['00:00:15:59', 959], ['00:00:16:58', 1018], ['00:00:17:00', 1019], ['00:00:17:59', 1078]]},
  ];
  for (const {fps, missing, valid} of cases) {
    const total = Math.ceil(fps * 45);
    assert.equal(parseTimecode(missing, fps, total), null, `${missing} at ${fps} fps`);
    for (const [typed, frame] of valid) assert.equal(parseTimecode(typed, fps, total), frame, `${typed} at ${fps} fps`);
  }
});

test('at 30 fps every second has all its frames', () => {
  for (let second = 0; second < 45; second++) {
    assert.equal(parseTimecode(`0:0:${second}:29`, 30, 1350), second * 30 + 29);
    assert.equal(parseTimecode(`0:0:${second}:30`, 30, 1350), null);
  }
});

test('past the end of a fractional-rate video, a missing frame is refused and the rest stops on the last frame', () => {
  assert.equal(parseTimecode('00:00:33:29', 29.97, 300), null);
  for (const typed of ['00:00:33:28', '99:00:00:00', `${'9'.repeat(20)}:00:00:29`, `${'9'.repeat(400)}:00:00:29`]) {
    assert.equal(parseTimecode(typed, 29.97, 300), 299, typed);
  }
});

test('next and previous follow each clip\'s length at its own speed', () => {
  assert.equal(totalFrames(cut), 186);
  const forward: number[] = [];
  for (let at = 0; at < 185;) forward.push(at = adjacentEdit(cut, at, 1));
  assert.deepEqual(forward, [60, 105, 106, 185]);
  const back: number[] = [];
  for (let at = 185; at > 0;) back.push(at = adjacentEdit(cut, at, -1));
  assert.deepEqual(back, [106, 105, 60, 0]);
});

test('inside a clip, previous is its own start; the ends stay put', () => {
  assert.equal(adjacentEdit(cut, 61, -1), 60);
  assert.equal(adjacentEdit(cut, 59, -1), 0);
  assert.equal(adjacentEdit(cut, 59, 1), 60);
  assert.equal(adjacentEdit(cut, 0, -1), 0);
  assert.equal(adjacentEdit(cut, 185, 1), 185);
  assert.equal(adjacentEdit({fps: 30, clips: []}, 0, 1), 0);
});

test('edits at a fractional rate land on the clips\' rounded frames', () => {
  const ntsc = {...cut, fps: 29.97}; // 60, 45, 1 and 80 frames
  assert.equal(adjacentEdit(ntsc, 0, 1), 60);
  assert.equal(adjacentEdit(ntsc, 60, 1), 105);
  assert.equal(adjacentEdit(ntsc, 106, 1), totalFrames(ntsc) - 1);
});
