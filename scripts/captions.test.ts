// Captions made from speech: which words count, when each caption shows, and what a second run replaces.
import assert from 'node:assert/strict';
import test from 'node:test';
import {captionWay, spokenSources, withAutoCaptions, withoutAutoCaptions, type SpokenWord} from '../shared/captions.ts';
import {countUnits, readFollow, wordsSaid} from '../shared/motion.ts';
import {normalizeEdit, orderEdit, textSpan} from '../shared/texts.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';

const VOICE = 'sounds/01234567-89ab-cdef-0123-456789abcdef.flac';
// One word every 0.4 s, 0.3 s long.
const say = (text: string, at = 0): SpokenWord[] => text.split(' ').map((word, i) => ({from: at + i * 0.4, to: at + i * 0.4 + 0.3, text: word}));
let n = 0;
const id = (): string => `n${++n}`;
const cut = (fields: Partial<EditDoc>): EditDoc => ({...emptyEdit(), ...fields});
const shown = (edit: EditDoc) => edit.texts.filter((t) => t.auto).map((t) => {
  const {from, len} = textSpan(edit, t)!;
  return [t.text, from, from + len] as const;
});

test('only what can be heard is listened to', () => {
  const edit = cut({
    clips: [{id: 'a', src: 'raw/a.mov', in: 0, out: 1, muted: true}, {id: 'b', src: 'raw/b.mov', in: 0, out: 1}, {id: 'c', src: 'raw/c.mov', in: 0, out: 1, volume: 0}, {id: 'd', src: 'raw/b.mov', in: 2, out: 3}],
    sounds: [{id: 'v', src: VOICE, name: 'Voiceover 1', duration: 2}, {id: 'w', src: 'whoosh'}],
  });
  assert.deepEqual(spokenSources(edit), ['raw/b.mov', VOICE]);
});

test('the words a shot plays, at its place and speed', () => {
  const edit = cut({clips: [{id: 'a', src: 'raw/a.mov', in: 0, out: 1}, {id: 'b', src: 'raw/b.mov', in: 1, out: 3, speed: 2}]});
  const made = withAutoCaptions(edit, {'raw/b.mov': say('zero one two three four five six seven')}, 'lines', id);
  // From 1.0 s to 3.0 s of the recording: "three" (1.2) to "seven" (2.8), at twice the speed from 1 s on.
  assert.deepEqual(shown(made), [['three four', 33, 45], ['five six seven', 45, 60]]);
  assert.equal(made.texts[0].clip, 'b');
  assert.equal(made.texts[0].start, 0.1);
});

test('captions end at a full stop, a pause and a cut, and long ones are cut evenly', () => {
  const clip = {id: 'a', src: 'raw/a.mov', in: 0, out: 20};
  const words = [...say('Hello there. This is what I do on a normal day at work,'), ...say('and then', 8)];
  const made = withAutoCaptions(cut({clips: [clip]}), {'raw/a.mov': words}, 'lines', id);
  assert.deepEqual(shown(made).map(([text]) => text), ['Hello there', 'This is what I do on', 'a normal day at work', 'and then']);
  for (const [i, [text, from, to]] of shown(made).entries()) {
    assert.ok(text.length <= 26);
    if (i && i < 3) assert.equal(from, shown(made)[i - 1][2], 'no gap inside a sentence');
    assert.ok(to > from);
  }
  assert.equal(shown(made)[2][2], Math.round((4.8 + 0.3 + 0.3) * 30), 'the last one stays a moment');
  const halves = cut({clips: [{...clip, out: 1}, {...clip, id: 'b', in: 1, out: 3}]});
  const split = withAutoCaptions(halves, {'raw/a.mov': say('one two three four five')}, 'lines', id);
  assert.deepEqual(shown(split), [['one two three', 0, 30], ['four five', 36, 66]]);
  assert.deepEqual(split.texts.filter((t) => t.auto).map((t) => t.clip), ['a', 'b']);
});

test('a voiceover goes over cuts, and over what a shot says', () => {
  const edit = cut({
    clips: [{id: 'a', src: 'raw/a.mov', in: 0, out: 1}, {id: 'b', src: 'raw/a.mov', in: 0, out: 3}],
    sounds: [{id: 'v', src: VOICE, name: 'Voiceover 1', duration: 2, clip: 'a', start: 0.5}],
  });
  const made = withAutoCaptions(edit, {[VOICE]: say('over the cut now'), 'raw/a.mov': say('from the camera', 0)}, 'lines', id);
  assert.deepEqual(shown(made), [['over the cut now', 15, 69]]);
  assert.equal(made.texts[0].clip, 'a');
});

test('each word keeps its time when the caption follows them', () => {
  const edit = cut({clips: [{id: 'a', src: 'raw/a.mov', in: 0, out: 4}]});
  const made = withAutoCaptions(edit, {'raw/a.mov': say('one two three', 0.5)}, 'highlight', id);
  const {follow, text} = made.texts[0];
  assert.deepEqual(follow, {type: 'highlight', at: [0, 0.4, 0.8]});
  assert.deepEqual([0, 11, 12, 23, 24, 60].map((f) => wordsSaid(follow!, f, 30, countUnits(text, 'words'))), [1, 1, 2, 2, 3, 3]);
  assert.equal(wordsSaid({type: 'build', at: [0, 0.4]}, 12, 30, 5), 5, 'words typed in later show with the last one');
  assert.equal(wordsSaid({type: 'build', at: [0, 0.4, 0.8]}, 60, 30, 2), 2, 'words taken out are not waited for');
  assert.equal(captionWay(made), 'highlight');
  const single = withAutoCaptions(edit, {'raw/a.mov': say('one two, three.')}, 'single', id);
  assert.deepEqual(shown(single), [['one', 0, 12], ['two', 12, 24], ['three', 24, 42]]);
  assert.equal(captionWay(single), 'single');
});

test('a second run replaces the first and keeps its place, and by-hand captions stay', () => {
  const hand = {id: 'mine', kind: 'caption' as const, text: 'by hand', clip: 'a'};
  const edit = cut({clips: [{id: 'a', src: 'raw/a.mov', in: 0, out: 4}], texts: [hand]});
  const first = withAutoCaptions(edit, {'raw/a.mov': say('one two three')}, 'single', id);
  const moved = {...first, texts: first.texts.map((t) => (t.auto ? {...t, y: 0.8, color: '#FF0000'} : t))};
  const second = withAutoCaptions(moved, {'raw/a.mov': say('one two three')}, 'lines', id);
  assert.deepEqual(second.texts.map(({text, y, color, scale}) => [text, y, color, scale]), [['one two three', 0.8, '#FF0000', undefined], ['by hand', undefined, undefined, undefined]]);
  assert.deepEqual(withoutAutoCaptions(second).texts, [hand]);
  assert.equal(captionWay(edit), null);
  assert.equal(withoutAutoCaptions(edit), edit);
});

test('what is made reads back as it was written, and what cannot be read is left out', () => {
  const made = withAutoCaptions(cut({clips: [{id: 'a', src: 'raw/a.mov', in: 0, out: 4}]}), {'raw/a.mov': say('one *two* three')}, 'build', id);
  assert.equal(made.texts[0].text, 'one two three');
  const back = normalizeEdit(JSON.parse(JSON.stringify(orderEdit(made))));
  assert.deepEqual(back.warnings, []);
  assert.deepEqual(back.edit.texts, made.texts);
  for (const bad of [{type: 'spin', at: [0]}, {type: 'build', at: []}, {type: 'build', at: ['0']}, {type: 'build'}, 'build', null]) assert.equal(readFollow(bad), undefined);
  const {edit, warnings} = normalizeEdit({...made, texts: [{...made.texts[0], follow: {type: 'build', at: [null]}, auto: 'true'}]});
  assert.deepEqual([edit.texts[0].follow, edit.texts[0].auto, warnings.length], [undefined, true, 2]);
});
