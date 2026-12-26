import assert from 'node:assert/strict';
import {test} from 'node:test';
import {desktopExportFilename} from '../shared/desktopExports.ts';
import {exportAudio, exportedSoundtrack} from '../shared/soundtrack.ts';
import type {EditDoc} from '../shared/types.ts';
import {exportDraft, exportMix, suggestedFilename} from '../src/desktop/exportOptions.ts';

const desktop = {title: 'First cut', projectTitle: 'Interview', quality: 'high', music: true} as const;
const edit: EditDoc = {
  version: 2, width: 1080, height: 1920, fps: 30, texts: [],
  clips: [{id: 'clip', src: 'raw/interview.mov', in: 0, out: 4}],
  soundtrack: {src: 'music/test.mp3', name: 'Test', duration: 5, includeInExport: true},
};
function audio(doc: EditDoc) {
  return {...exportAudio(doc), musicAllowed: !!exportedSoundtrack(doc), withoutMusic: exportAudio({...doc, soundtrack: undefined})};
}

test('prefills the video name and defaults, preserving a single MP4 extension', () => {
  assert.deepEqual(exportDraft(desktop), {filename: 'First cut.mp4', quality: 'high', includeAudio: true, includeMusic: true});
  assert.equal(suggestedFilename('  Café ☕.MP4 '), 'Café ☕.mp4');
  assert.equal(exportDraft({...desktop, music: false}).includeMusic, false);
});

for (const title of ['../story/part:1', ' . ', '🐳'.repeat(150), 'Raw\\cut', 'A\nB', 'Title.', 'A\u202eB', 'cut.partial']) {
  test('suggests a single visible filename for ' + JSON.stringify(title.slice(0, 10)), () => {
    const name = suggestedFilename(title);
    assert.doesNotMatch(name, /^\.|[\\/:\n\uFFFD]/);
    assert.match(name, /.+\.mp4$/);
    assert.ok(Buffer.byteLength(name) <= 200);
    assert.equal(desktopExportFilename(name), name);
  });
}

test('retry copies the original choices without reusing the old revision or modifying the job', () => {
  const options = {filename: 'Part 2.mp4', quality: 'standard', includeAudio: false, includeMusic: false} as const;
  const draft = exportDraft(desktop, options);
  assert.deepEqual(draft, options);
  assert.notEqual(draft, options);
});

for (const [reason, soundtrack] of Object.entries({
  absent: undefined, preview: {...edit.soundtrack!, includeInExport: undefined}, excluded: {...edit.soundtrack!, includeInExport: false},
  muted: {...edit.soundtrack!, muted: true}, 'zero volume': {...edit.soundtrack!, volume: 0},
})) {
  test('never includes ' + reason + ' music, even on retry with music enabled', () => {
    const mix = exportMix(audio({...edit, soundtrack}), exportDraft(desktop));
    assert.equal(mix.includeMusic, false);
    assert.equal(mix.musicDisabled, true);
    assert.match(mix.label, /camera audio/);
  });
}

test('disabling all audio also disables music, without destroying the mix choice', () => {
  const draft = exportDraft(desktop);
  const mix = exportMix(audio(edit), {...draft, includeAudio: false});
  assert.equal(mix.musicDisabled, true);
  assert.equal(mix.includeMusic, false);
  assert.match(mix.label, /silent/i);
  assert.equal(exportMix(audio(edit), draft).includeMusic, true);
});

test('turning off the only audio source describes a silent export', () => {
  const doc = {...edit, clips: [{...edit.clips[0], muted: true}]};
  const mix = exportMix(audio(doc), {...exportDraft(desktop), includeMusic: false});
  assert.equal(mix.musicDisabled, false);
  assert.equal(mix.includeMusic, false);
  assert.match(mix.label, /silent/i);
});
