import {boxOn, firstFrame} from './blur.ts';
import {canon} from './comparison.ts';
import {sceneSpans} from './motionTimeline.ts';
import {soundSpan} from './sounds.ts';
import {heldPairs, textWindow} from './texts.ts';
import {spanMap, type ClipSpan, type Span} from './timing.ts';
import {clipSpeed, type EditDoc} from './types.ts';

export type DirectionMode = 'quick' | 'direct';
export type Direction = {
  mode: DirectionMode;
  locks: string[]; // Stable clip IDs. Only eligible aliases may appear in a provider request.
  only?: string;
};

export function validDirection(input: unknown): input is Direction {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const {mode, locks, only} = input as Direction;
  const id = (item: unknown): item is string => typeof item === 'string' && item.length > 0 && item.length <= 256;
  return Object.keys(input).every(key => ['mode','locks','only'].includes(key)) &&
    (mode === 'quick' || mode === 'direct') && (only === undefined || id(only)) &&
    Array.isArray(locks) && locks.length <= 4096 && locks.every(id) && new Set(locks).size === locks.length;
}

export class DirectionConflict extends Error {}

function overlaps(a: Span | null, b: Span): boolean {
  return !!a && a.from < b.from + b.len && b.from < a.from + a.len;
}

// Vlog holds the outgoing picture silently under the next transition. A
// caption behind a person is inside that freeze, ordinary overlays are not.
function heldPicture(edit:EditDoc, spans:Map<string,ClipSpan>, next:number) {
  if (!next || !edit.clips[next]?.transition) return;
  const {clip,len,from} = spans.get(edit.clips[next-1].id)!;
  const last = len-1;
  const {effects} = clip;
  const animated = effects?.move || effects?.over?.some(({type})=>!['vignette','bars','round'].includes(type));
  const frame = {from:from+last,len:1};
  return {
    src:clip.src, position:firstFrame(clip,edit.fps)+last*clipSpeed(clip),
    fit:clip.fit, zoom:clip.zoom, backdrop:clip.backdrop,
    effects, animation:animated ? {seed:clip.id,len} : undefined,
    masks:(clip.blur ?? []).filter(box=>boxOn(clip,edit.fps,box,last)),
    visuals:(clip.visuals ?? []).filter(item=>last>=item.from && last<item.from+item.frames)
      .map(({from,...item})=>({item,offset:last-from})),
    behind:edit.texts.flatMap(text=>{
      const span = text.behind && textWindow(edit,text,spans);
      return span && overlaps(span,frame) ? [{text,offset:frame.from-span.from,len:span.len}] : [];
    }),
  };
}

// A lock protects what plays during these frames. A new floating caption, a sound
// starting on an earlier shot or a transition from another clip can all change it.
function lockedFrames(edit: EditDoc, locks: string[]): string {
  const spans = spanMap(edit);
  const regions = locks.map(id => spans.get(id)!);
  const {held, kept} = heldPairs(edit, spans);
  const affects = (span: Span | null) => regions.some(region => overlaps(span, region));
  return canon({
    shots: regions.map(({clip,from,len,index}) => ({clip,from,len,
      previous:heldPicture(edit,spans,index)})),
    canvas:[edit.fps, edit.width, edit.height, edit.style ?? 'clean', edit.preset, edit.soundtrack],
    texts:edit.texts.flatMap(text => {
      const span = textWindow(edit,text,spans);
      return affects(span) ? [{text, span, held:held.has(text.id), kept:kept.has(text.id)}] : [];
    }),
    sounds:(edit.sounds ?? []).flatMap(sound => {
      const span = soundSpan(edit,sound,spans);
      return affects(span) ? [{sound, span}] : [];
    }),
    scenes:sceneSpans(edit).filter(affects),
  });
}

function outsideShot(edit: EditDoc, only: string): string {
  const spans = spanMap(edit);
  const shot = spans.get(only)!;
  const {held,kept} = heldPairs(edit,spans);
  const outside = (clip: string | undefined, span: Span | null) =>
    clip !== only || !span || span.from < shot.from || span.from+span.len > shot.from+shot.len;
  // A trim can ripple later cuts, but it may not rewrite their contents.
  return canon({
    ...edit, comments:undefined, notes:undefined,
    clips:edit.clips.map(clip => clip.id === only ? only : clip),
    outgoing:heldPicture(edit,spans,shot.index+1),
    texts:edit.texts.filter(t => outside(t.clip,textWindow(edit,t,spans)))
      .map(text=>({text,held:held.has(text.id),kept:kept.has(text.id)})),
    sounds:(edit.sounds ?? []).filter(s => outside(s.clip,soundSpan(edit,s,spans))),
    scenes:(edit.scenes ?? []).filter(scene => scene.clip !== only || scene.from+scene.frames > shot.len),
  });
}

export function checkDirection(before: EditDoc, after: EditDoc, {locks, only}: Pick<Direction,'locks'|'only'>): void {
  const exists = (id: string) => before.clips.some(c => c.id === id) && after.clips.some(c => c.id === id);
  if (locks.length && (!locks.every(exists) || lockedFrames(before,locks) !== lockedFrames(after,locks))) {
    throw new DirectionConflict('This would change a locked shot, its timing or a layer playing over it. Unlock the shot or ask for a different edit.');
  }
  if (only && (!exists(only) || outsideShot(before,only) !== outsideShot(after,only))) {
    throw new DirectionConflict('The edit goes beyond the selected shot. Keep changes inside this shot or clear the selection.');
  }
}

// A choice can outlive its chat. Only attach that question when the
// creator clicks a delegation action, with the exact text visible in chat.
export function delegateMessage(action:'choice'|'rest',question?:string):string {
  const request = action==='choice' ? 'You decide' : 'Handle the rest';
  return question ? request+'.\n\nRegarding '+JSON.stringify(question) : request;
}

export function delegation(message: string): 'choice' | 'rest' | undefined {
  const quoted = /^(You decide|Handle the rest)\.\n\nRegarding ("(?:[^"\\\n]|\\.)*")$/.exec(message);
  if (quoted) return quoted[1]==='You decide' ? 'choice' : 'rest';
  const words = message.trim().toLowerCase().replace(/[.!?]+$/, '');
  if (/^(?:please )?(?:you )?(?:handle|decide|finish|do|take care of) the rest(?: of (?:the|this) (?:edit|cut|video))?$/.test(words)) return 'rest';
  if (/^(?:you decide|your call|you choose|decide for me)$/.test(words)) return 'choice';
}
