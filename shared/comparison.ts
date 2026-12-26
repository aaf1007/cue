import {drawingFocus, focusFrame, settledTextFrame} from './assistant.ts';
import {backdropWords} from './backdrop.ts';
import {effectWords} from './effects.ts';
import {motionWords, movingFrame} from './motion.ts';
import {soundName} from './sounds.ts';
import {clipSpans, motionPlan, textName, textSpan} from './texts.ts';
import type {Span} from './timing.ts';
import {transitionFrames, transitionName} from './transitions.ts';
import {clipFadeIn, clipFadeOut, clipSpeed, clipVolume, type Clip, type EditDoc, type Sound, type TextItem} from './types.ts';

// JSON with sorted keys, so two docs compare equal whatever order their keys were written in.
export const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

export type ReviewMoment = {frame: number; label: string; range?: Span; drawingId?: string};

function shotLabel(index: number, from?: Clip, to?: Clip): string {
  const name = (clip?: Clip) => clip?.src.split('/').at(-1) || '—';
  if (!from || !to || from.src !== to.src) return name(from) + ' → ' + name(to);
  const details: string[] = [];
  if (from.in !== to.in || from.out !== to.out) details.push(to.in.toFixed(2) + '–' + to.out.toFixed(2) + ' s');
  if (clipSpeed(from) !== clipSpeed(to)) details.push(clipSpeed(to) + '× speed');
  if (!!from.muted !== !!to.muted) details.push(to.muted ? 'muted' : 'unmuted');
  if (clipVolume(from) !== clipVolume(to)) details.push(Math.round(clipVolume(to) * 100) + '% volume');
  if (clipFadeIn(from) !== clipFadeIn(to)) details.push('fade in ' + clipFadeIn(to) + ' s');
  if (clipFadeOut(from) !== clipFadeOut(to)) details.push('fade out ' + clipFadeOut(to) + ' s');
  if (canon(from.transition) !== canon(to.transition)) details.push(to.transition ? transitionName(to.transition.type).toLowerCase() + ' transition' : 'plain cut');
  if (canon(from.backdrop) !== canon(to.backdrop)) details.push(backdropWords(to.backdrop));
  if (canon(from.effects) !== canon(to.effects)) details.push(effectWords(to.effects).toLowerCase() || 'no effects');
  if (canon(from.zoom) !== canon(to.zoom)) details.push((to.zoom?.scale ?? 1) + '× zoom');
  if (canon(from.blur) !== canon(to.blur)) details.push('blur changed');
  return 'Shot ' + (index + 1) + ' · ' + (details.join(' · ') || name(to));
}

// The words a change to a text is told by, and the frame that shows it: halfway in or out when only that changed, since
// both look the same at rest.
function textChange(edit: EditDoc, from: TextItem, to: TextItem): {details: string[]; frame?: number} {
  const details: string[] = [];
  if (from.scale !== to.scale) details.push(Math.round((to.scale ?? 1) * 100) + '%');
  const sides = (['enter', 'exit'] as const).filter((side) => from[side] !== to[side]);
  for (const side of sides) details.push(motionWords(side, to[side]));
  if (!!from.shake !== !!to.shake) details.push(to.shake ? 'shake' : 'no shake');
  if (from.src !== to.src) details.push('another picture');
  if (from.card !== to.card) details.push('another design');
  if ((from.turn ?? 0) !== (to.turn ?? 0)) details.push(to.turn ? 'turned ' + to.turn + '°' : 'upright');
  if (!!from.behind !== !!to.behind) details.push(to.behind ? 'behind the person' : 'in front of the person');
  const span = textSpan(edit, to);
  if (!sides.length || !span || canon({...from, enter: to.enter, exit: to.exit, shake: to.shake}) !== canon(to)) return {details};
  return {details, frame: span.from + movingFrame(to[sides[0]] && to[sides[0]] !== 'none' ? to : from, sides[0], span.len, edit.fps)};
}

function soundChange(from: Sound, to: Sound): string[] {
  const details: string[] = [];
  if (!!from.muted !== !!to.muted) details.push(to.muted ? 'muted' : 'unmuted');
  if ((from.volume ?? 1) !== (to.volume ?? 1)) details.push(Math.round((to.volume ?? 1) * 100) + '% volume');
  return details;
}

// Each item that is new, gone or different, as it was and as it is.
function changedItems<T extends {id: string}>(before: T[] = [], after: T[] = []): {id: string; old?: T; item?: T}[] {
  const was = new Map(before.map(item => [item.id, item]));
  const next = new Map(after.map(item => [item.id, item]));
  return [...new Set([...was.keys(), ...next.keys()])].map(id => ({id, old: was.get(id), item: next.get(id)}))
    .filter(({old, item}) => canon(old) !== canon(item));
}

// The same timeline frame is compared on both sides. Seeking to the moved
// clip's id on each side would show the same shot twice after a reorder.
export function reviewMoments(before: EditDoc, after: EditDoc): ReviewMoment[] {
  const moments: ReviewMoment[] = [];
  const original = clipSpans(before);
  const changed = clipSpans(after);
  for (let i = 0; i < Math.max(original.length, changed.length); i++) {
    const from = original[i];
    const to = changed[i];
    if (canon(from?.clip) === canon(to?.clip)) continue;
    const label = shotLabel(i, from?.clip, to?.clip);
    // A transition that is new or different is seen halfway through it.
    const into = canon(from?.clip.transition) !== canon(to?.clip.transition) ? transitionFrames(after, i) || transitionFrames(before, i) : 0;
    moments.push({frame: (to?.from ?? from.from) + Math.floor(into / 2), label});
  }
  const previous = motionPlan(before).drawings;
  const proposed = motionPlan(after).drawings;
  for (const {id, old, item: text} of changedItems(before.texts, after.texts)) {
    const change = old && text ? textChange(after, old, text) : {details: []};
    const was = old && previous.get(old);
    const drawing = text && proposed.get(text);
    const bindingChanged = canon(old?.originalMotion) !== canon(text?.originalMotion);
    const retimed = was?.from !== drawing?.from || was?.len !== drawing?.len ||
      old?.start !== text?.start || old?.dur !== text?.dur || old?.clip !== text?.clip;
    const kind = text ? text.kind : 'Remove ' + old!.kind;
    const name = textName(text ?? old!);
    if ((drawing || was) && (bindingChanged || retimed)) {
      const cue = drawing ? drawingFocus(after, text!, drawing) : drawingFocus(before, old!, was!);
      const detail = drawing ? (was ? 'change drawing' : 'add drawing') : 'remove drawing';
      const label = [kind, detail, ...change.details, name].join(' · ');
      moments.push({...cue, label, drawingId: drawing ? id : undefined});
      continue;
    }
    // A split can leave the binding on both captions but all the ink on just one.
    if (bindingChanged && old && text && canon({...old, originalMotion: text.originalMotion}) === canon(text)) continue;
    const frame = change.frame ?? (text && settledTextFrame(after, text)) ?? (old && settledTextFrame(before, old));
    if (frame == null) continue;
    const label = [kind, ...change.details, name].join(' · ');
    moments.push({frame, label});
  }
  for (const {id, old, item: sound} of changedItems(before.sounds, after.sounds)) {
    const target = {kind: 'sound' as const, id};
    const frame = focusFrame(after, target) ?? focusFrame(before, target);
    if (frame == null) continue;
    const label = [sound ? 'sound' : 'Remove sound', ...(old && sound ? soundChange(old, sound) : []), soundName(sound ?? old!)].join(' · ');
    moments.push({frame, label});
  }
  return moments.sort((a, b) => a.frame - b.frame);
}
