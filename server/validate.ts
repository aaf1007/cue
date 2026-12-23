// What a saved edit.json must be: a version 2 doc the composition can draw. The editor's PUT is
// refused otherwise (a tab from before the update still holds a version 1 doc).
import {readSoundtrack} from '../shared/soundtrack.ts';
import {TEXT_KINDS} from '../shared/types.ts';
import type {EditDoc} from '../shared/types.ts';

export function validate(e: EditDoc) {
  // A tab opened before the update still holds a version 1 doc: refuse it rather than overwrite.
  if ((e as {version?: number})?.version === 1) throw new Error('Studio was updated, reload the page');
  if (!e || e.version !== 2 || !Array.isArray(e.clips) || !Array.isArray(e.texts)) throw new Error('not an edit doc (version 2 with clips[] and texts[])');
  if ('title' in e || 'endCard' in e) throw new Error('old-style title/endCard fields: reload the page');
  for (const c of e.clips) {
    // Ids are strings (a doc read from disk has numbered ids turned into strings already).
    if (typeof c.id !== 'string' || !c.id || !c.src || !(c.out > c.in) || c.in < 0) throw new Error(`bad clip ${c.id == null || c.id === '' ? '?' : String(c.id)}: needs a string id, src and 0 <= in < out`);
    if ('label' in c || 'caption' in c || 'bubble' in c || 'popup' in c || 'title' in c) throw new Error(`clip ${c.id} has old-style words: reload the page`);
  }
  for (const t of e.texts) {
    if (!t || !t.id || !TEXT_KINDS.includes(t.kind) || typeof t.text !== 'string') throw new Error(`bad text ${t?.id || '?'}: needs id, kind and text`);
  }
  if (e.soundtrack != null && readSoundtrack(e.soundtrack) !== e.soundtrack) throw new Error('bad soundtrack: needs music imported into this project, with values in range');
}
