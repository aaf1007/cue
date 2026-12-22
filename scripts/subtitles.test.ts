// Subtitle files in and out (src/subtitles.ts). Usage: node --test scripts/subtitles.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {SubtitleError, appendCaptions, captionCues, formatSubtitles, parseSubtitles, placeSubtitles, readSubtitleFile, timelineKey} from '../src/subtitles.ts';
import {patchText, splitClip, textWindow} from '../shared/texts.ts';
import {emptyEdit, type EditDoc, type TextItem} from '../shared/types.ts';

// Two shots of 2 s each on the timeline, the first at double speed: 120 frames.
const edit: EditDoc = {
  ...emptyEdit(),
  clips: [{id: 'a', src: 'raw/a.mov', in: 0, out: 4, speed: 2}, {id: 'b', src: 'raw/b.mov', in: 1, out: 3}],
  texts: [{id: 'first', kind: 'caption', clip: 'a', text: 'fast clip'}],
};
const withTexts = (texts: TextItem[]): EditDoc => ({...edit, texts});
const refuses = (message: RegExp) => (error: unknown): boolean => error instanceof SubtitleError && message.test(error.message);

test('export has only the captions on screen, on their frames, in order', () => {
  const doc = withTexts([
    {id: 'late', kind: 'caption', clip: 'b', start: 0.5, dur: 9, text: '*runs* past\n\nthe end'},
    {id: 'free', kind: 'caption', start: 1, text: 'free'},
    ...edit.texts,
    {id: 'hidden', kind: 'caption', clip: 'a', hidden: true, text: 'no'},
    {id: 'missing', kind: 'caption', clip: 'gone', text: 'no'},
    {id: 'empty', kind: 'caption', clip: 'a', text: '* *\n'},
    {id: 'no-time', kind: 'caption', clip: 'a', dur: 0, text: 'no'},
    {id: 'after', kind: 'caption', start: 4, text: 'no'},
    {id: 'label', kind: 'label', clip: 'a', text: 'no'},
  ]);
  const want = [{from: 0, to: 60, text: 'fast clip'}, {from: 30, to: 90, text: 'free'}, {from: 75, to: 120, text: 'runs past\nthe end'}];
  assert.deepEqual(captionCues(doc), want);
  assert.deepEqual(captionCues(withTexts(doc.texts.toReversed())), want);
  assert.deepEqual(captionCues({...doc, clips: []}), []);
});

test('a caption copied by splitting its clip stays one cue until its look changes', () => {
  const once = splitClip(edit, 'a', 20, 'a2', () => 'copy');
  const twice = splitClip(once, 'a2', 10, 'a3', () => 'copy-2');
  assert.equal(twice.texts.length, 3);
  assert.deepEqual(captionCues(twice), captionCues(edit));
  assert.deepEqual(captionCues(patchText(once, 'copy', {color: '#00FF88'})).map((cue) => [cue.from, cue.to]), [[0, 20], [20, 60]]);
});

for (const [format, want] of [
  ['srt', '1\n00:00:00,000 --> 00:00:01,500\nTom & "J" <3\n1 → 2\n\n2\n00:00:01,500 --> 00:00:02,000\nhéllo 👋\n'],
  ['vtt', 'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nTom &amp; "J" &lt;3\n1 --&gt; 2\n\n00:00:01.500 --> 00:00:02.000\nhéllo 👋\n'],
] as const) {
  test(`${format} text`, () => {
    assert.equal(formatSubtitles([{from: 0, to: 45, text: 'Tom & "J" <3\n1 --> 2'}, {from: 45, to: 60, text: 'héllo 👋'}], 30, format), want);
  });
}

for (const [frame, fps, want] of [
  [1, 30, '00:00:00,033'], [989, 30000 / 1001, '00:00:33,000'], [143_999, 2400, '00:01:00,000'], [8_639_999, 2400, '01:00:00,000'],
] as const) {
  test(`frame ${frame} at ${fps.toFixed(2)} fps is ${want}`, () => {
    const [, time] = formatSubtitles([{from: frame, to: frame + 1, text: 'x'}], fps, 'srt').split('\n');
    assert.equal(time.split(' --> ')[0], want);
  });
}

test('reads SRT with a BOM, CRLF, several lines, tags and gaps', () => {
  const source = '\ufeff1\r\n00:00:01,000 --> 00:00:02,500 X1:10\r\n{\\an8}<font color="red">Hello</font>\r\n  there & <3\r\n\r\n\r\n'
    + '2\r\n00:01:00.000 --> 00:01:01.000\r\n\r\nstray\r\n\r\n3\r\n01:00:00,000 --> 01:00:01,000\r\n<script>alert(1)</script>\r\n';
  assert.deepEqual(parseSubtitles(source), {
    cues: [{start: 1000, end: 2500, text: 'Hello\nthere & <3'}, {start: 3_600_000, end: 3_601_000, text: 'alert(1)'}],
    warnings: ['Left out 1 block of text without a time.', 'Left out 1 caption with no words.', 'Removed formatting from 2 captions.'],
  });
});

test('reads WebVTT with a header, notes, styles, ids, settings and escapes', () => {
  const source = 'WEBVTT - talk\nKind: captions\n\nSTYLE\n::cue { color: red }\n\nNOTE a comment\nover two lines\n\n'
    + 'intro\n00:01.000 --> 00:02.500 align:start position:0%\n<v Fred>Tom &amp; <i>Jerry</i>\n&lt;b&gt; &amp;lt;\n\n'
    + '00:00:03.000 --> 00:00:04.000\n<00:00:03.500><c.yellow>now</c>';
  assert.deepEqual(parseSubtitles(source), {
    cues: [{start: 1000, end: 2500, text: 'Tom & Jerry\n<b> &lt;'}, {start: 3000, end: 4000, text: 'now'}],
    warnings: ['Removed formatting from 2 captions.'],
  });
  assert.equal(parseSubtitles('WEBVTT\n00:01.000 --> 00:02.000\nno gap').cues[0].text, 'no gap');
});

const cue = (n: number, words = 'x'): string => `${n}\n00:00:01,000 --> 00:00:02,000\n${words}\n`;
for (const [name, source, message] of [
  ['an empty file', '', /No captions found/],
  ['plain words', 'hello there', /No captions found/],
  ['an impossible time', '1\n00:00:61,000 --> 00:01:02,000\nx', /^Line 2: this time can’t be read/],
  ['a missing end', `${cue(1)}\n2\n00:00:02,000 -->\nx`, /^Line 6: this time can’t be read/],
  ['an end before its start', '1\n00:00:02,000 --> 00:00:01,000\nx', /^Line 2: .*ends before it starts/],
  ['captions run together', cue(1) + cue(2), /^Line 5: leave a blank line/],
  ['too many captions', Array.from({length: 1001}, (_, i) => cue(i + 1)).join('\n'), /over 1000 captions/],
  ['a very long caption', cue(1, 'x'.repeat(501)), /too long/],
  ['binary data', 'a\0b', /UTF-8/],
] as const) {
  test(`refuses ${name}`, () => {
    assert.throws(() => parseSubtitles(source), refuses(message));
  });
}

test('refuses large files and other encodings, reads UTF-8', async () => {
  await assert.rejects(readSubtitleFile(new Blob(['x'.repeat(1024 * 1024 + 1)])), refuses(/over 1 MB/));
  await assert.rejects(readSubtitleFile(new Blob([new Uint8Array([0xff, 0xfe, 0x31, 0x00])])), refuses(/UTF-8/));
  assert.equal((await readSubtitleFile(new Blob([cue(1, 'héllo 👋')]))).cues[0].text, 'héllo 👋');
});

test('import cuts captions to the video and keeps everything already there', () => {
  const doc = withTexts([...edit.texts, ...emptyEdit().texts]);
  const parsed = parseSubtitles([
    '1\n00:00:00,017 --> 00:00:01,000\none', '2\n00:00:03,500 --> 00:00:10,000\ntwo *big* words',
    '3\n00:00:04,000 --> 00:00:05,000\nafter the end', '4\n00:00:01,000 --> 00:00:01,010\nblink',
  ].join('\n\n'));
  const {cues, warnings} = placeSubtitles(parsed, doc);
  assert.deepEqual(cues, [{from: 1, to: 30, text: 'one'}, {from: 105, to: 120, text: 'two *big* words'}]);
  assert.deepEqual(warnings, [
    'Left out 1 caption after the video ends.', 'Left out 1 caption shorter than one frame.', 'Trimmed 1 caption to the video’s end.',
    '*Starred* words in 1 caption will be highlighted.', 'Your current captions stay. 1 caption will overlap them.',
  ]);
  const before = structuredClone(doc);
  const next = appendCaptions(doc, cues);
  assert.deepEqual(doc, before);
  const added = next.texts.filter((item) => !doc.texts.includes(item));
  assert.deepEqual({...next, texts: next.texts.filter((item) => doc.texts.includes(item))}, doc);
  assert.deepEqual(next.texts.map((item) => item.kind), ['caption', 'caption', 'caption', 'title', 'end']);
  assert.equal(new Set(next.texts.map((item) => item.id)).size, next.texts.length);
  assert.deepEqual(added.map((item) => [item.clip, item.text, textWindow(next, item)]), [
    [undefined, 'one', {from: 1, len: 29}], [undefined, 'two *big* words', {from: 105, len: 15}],
  ]);
  assert.deepEqual(placeSubtitles(parsed, {...doc, clips: []}).cues, []);
});

for (const format of ['srt', 'vtt'] as const) {
  for (const fps of [24, 30000 / 1001, 30, 60]) {
    test(`${format} round trip at ${fps.toFixed(2)} fps`, () => {
      const doc: EditDoc = {...edit, fps, texts: [
        {id: 'one', kind: 'caption', clip: 'a', start: 0.37, dur: 0.81, text: 'Tom & Jerry <3\nline two 👋'},
        {id: 'two', kind: 'caption', clip: 'b', text: '&lt; stays'},
      ]};
      const cues = captionCues(doc);
      assert.equal(cues.length, 2);
      const back = placeSubtitles(parseSubtitles(formatSubtitles(cues, fps, format)), {...doc, texts: []});
      assert.deepEqual(back, {cues, warnings: []});
      assert.deepEqual(captionCues(appendCaptions({...doc, texts: []}, back.cues)), cues);
    });
  }
}

test('SRT keeps words in angle brackets that are not formatting', () => {
  const words = 'if a<b and c>d\nvector<int> <3';
  const back = parseSubtitles(formatSubtitles([{from: 0, to: 30, text: words}], 30, 'srt'));
  assert.deepEqual([back.cues[0].text, back.warnings], [words, []]);
  assert.equal(parseSubtitles(cue(1, '<I>one</I> <font color="red">two</font>')).cues[0].text, 'one two');
  for (const typed of ['if a <b and c=d> e', 'x <v and y> z', 'x<v and y>z', 'press <c> then <v>', 'for <i in x=y>', '<3 and </3', 'a <br and more']) {
    assert.deepEqual([parseSubtitles(cue(1, typed))].map(({cues, warnings}) => [cues[0].text, warnings]), [[typed, []]]);
  }
});

test('SRT drops the formatting that players and converters write', () => {
  for (const [words, plain] of [
    ['<v Bob>hello</v>', 'hello'], ['<c.yellow>now</c>', 'now'], ['<00:00:00.500>word <00:01,500>by', 'word by'],
    ['<strike>old</strike> new', 'old new'], ['<ruby>x<rt>y</rt></ruby>', 'xy'], ['<p>hi</p>', 'hi'], ['<div class="x">hi</div>', 'hi'],
    ['one<br>two<BR />three<br clear="all">four', 'one\ntwo\nthree\nfour'], ['<p>one</p><p>two</p>', 'one\ntwo'], ['<v Ann>hello', 'hello'],
  ]) assert.equal(parseSubtitles(cue(1, words)).cues[0].text, plain);
});

test('a caption full of unclosed tags is read without delay', () => {
  const started = performance.now();
  for (const words of [`<font ${'='.repeat(200_000)}`, '<font '.repeat(40_000), '<v '.repeat(70_000), `${'<v x'.repeat(50_000)}</v>`, `<font a${' '.repeat(200_000)}x`]) {
    assert.throws(() => parseSubtitles(cue(1, words)), /too long|No captions/, words.slice(0, 12));
  }
  assert.ok(performance.now() - started < 1000);
});

test('captions in one file that overlap each other are counted', () => {
  const file = (times: string[]): string => times.map((time, i) => `${i + 1}\n${time}\nword ${i}`).join('\n\n');
  const place = (times: string[]): string[] => placeSubtitles(parseSubtitles(file(times)), withTexts([])).warnings;
  assert.deepEqual(place(['00:00:00,000 --> 00:00:01,000', '00:00:01,000 --> 00:00:02,000']), []);
  assert.deepEqual(place(['00:00:02,000 --> 00:00:02,500', '00:00:00,000 --> 00:00:03,000', '00:00:01,000 --> 00:00:01,500', '00:00:03,000 --> 00:00:04,000']),
    ['3 captions in this file overlap each other and will cover each other’s words.']);
});

test('only a change to the timing makes a checked import out of date', () => {
  const [a, b] = edit.clips;
  const key = timelineKey('trip', edit);
  for (const same of [withTexts([]), {...edit, style: 'bold' as const}, {...edit, clips: [{...a, muted: true}, b]}]) assert.equal(timelineKey('trip', same), key);
  for (const other of [{...edit, fps: 60}, {...edit, clips: [b, a]}, {...edit, clips: [{...a, speed: 1}, b]}, {...edit, clips: [a, {...b, out: 2}]}]) {
    assert.notEqual(timelineKey('trip', other), key);
  }
  assert.notEqual(timelineKey('other', edit), key);
});
