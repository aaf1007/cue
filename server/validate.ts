import {validInk} from '../shared/freehand.ts';
import {validateTimeline} from '../shared/motionTimeline.ts';
import {validVisuals} from '../shared/visuals.ts';
// What a saved edit.json must be: a version 2 doc the composition can draw. The editor's PUT is
// refused otherwise (a tab from before the update still holds a version 1 doc).
import {readSoundtrack} from '../shared/soundtrack.ts';
import {validateDesktopStyle} from '../shared/desktopStyle.ts';
import {readSound} from '../shared/sounds.ts';
import {readComment} from '../shared/comments.ts';
import {isPictureSrc, isRatio} from '../shared/cards.ts';
import {requireMotionSupport} from '../shared/texts.ts';
import {isClipFit, TEXT_KINDS} from '../shared/types.ts';
import type {EditDoc} from '../shared/types.ts';

export function validate(e: EditDoc) {
  // A tab opened before the update still holds a version 1 doc: refuse it rather than overwrite.
  if ((e as {version?: number})?.version === 1) throw new Error('Studio was updated, reload the page');
  if (!e || e.version !== 2 || !Array.isArray(e.clips) || !Array.isArray(e.texts)) throw new Error('not an edit doc (version 2 with clips[] and texts[])');
  if ('title' in e || 'endCard' in e) throw new Error('old-style title/endCard fields: reload the page');
  for (const c of e.clips) {
    if (c.fit !== undefined && !isClipFit(c.fit)) throw new Error('Invalid clip framing. Choose Fill or Fit.');
    if (c.visuals !== undefined && !validVisuals(c.visuals)) throw new Error('Invalid visual layer.');
    // Ids are strings (a doc read from disk has numbered ids turned into strings already).
    if (typeof c.id !== 'string' || !c.id || !c.src || !(c.out > c.in) || c.in < 0) throw new Error(`bad clip ${c.id == null || c.id === '' ? '?' : String(c.id)}: needs a string id, src and 0 <= in < out`);
    if ('label' in c || 'caption' in c || 'bubble' in c || 'popup' in c || 'title' in c) throw new Error(`clip ${c.id} has old-style words: reload the page`);
  }
  for (const t of e.texts) {
    if (!t || !t.id || !TEXT_KINDS.includes(t.kind) || typeof t.text !== 'string') throw new Error(`bad text ${t?.id || '?'}: needs id, kind and text`);
    if (t.kind === 'drawing' && !validInk(t.ink)) throw new Error(`Invalid freehand drawing ${t.id}.`);
    if (t.kind === 'picture' && (!isPictureSrc(t.src) || (t.ratio !== undefined && !isRatio(t.ratio)) || (t.whole && !isPictureSrc(t.whole.src)))) throw new Error(`bad picture ${t.id}: needs one imported into this project`);
  }
  validateTimeline(e);
  requireMotionSupport(e, 'save');
  if (e.preset !== undefined) validateDesktopStyle(e.preset);
  if (e.sounds !== undefined) {
    if (!Array.isArray(e.sounds)) throw new Error('bad sounds: needs a list');
    for (const sound of e.sounds) {
      if (typeof sound?.id !== 'string' || !sound.id || readSound(sound) !== sound) throw new Error(`bad sound ${sound?.id || '?'}: needs an id, one of Studio's sounds or a file imported into this project, and values in range`);
    }
  }
  if (e.comments !== undefined && !(Array.isArray(e.comments) && e.comments.every((comment) => typeof comment?.id === 'string' && comment.id && readComment(comment) === comment))) {
    throw new Error('bad comments: needs a list of an id and a text each, with values in range');
  }
  if (e.soundtrack != null && readSoundtrack(e.soundtrack) !== e.soundtrack) throw new Error('bad soundtrack: needs music imported into this project, with values in range');
}
