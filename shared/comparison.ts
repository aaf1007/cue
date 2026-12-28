import {drawingFocus, focusFrame, settledTextFrame} from './assistant.ts';
import {backdropWords} from './backdrop.ts';
import {effectWords} from './effects.ts';
import {motionWords, movingFrame} from './motion.ts';
import {soundName} from './sounds.ts';
import {clipSpans, motionPlan, textName, textSpan, textWindow} from './texts.ts';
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
function textChange(edit: EditDoc, from: TextItem, to: TextItem, span: Span | null): {details: string[]; frame?: number} {
  const details: string[] = [];
  if (from.font !== to.font) details.push(to.font ?? 'default font');
  if (from.color !== to.color) details.push(to.color ?? 'default color');
  if (from.highlight !== to.highlight) details.push(to.highlight ? 'highlight ' + to.highlight : 'default highlight');
  if (from.fill !== to.fill) details.push(to.fill ? 'fill ' + to.fill : 'default fill');
  if (from.x !== to.x || from.y !== to.y || from.w !== to.w || from.align !== to.align) details.push('layout');
  if (from.scale !== to.scale) details.push(Math.round((to.scale ?? 1) * 100) + '%');
  const sides = (['enter', 'exit'] as const).filter((side) => from[side] !== to[side]);
  for (const side of sides) details.push(motionWords(side, to[side]));
  if (!!from.shake !== !!to.shake) details.push(to.shake ? 'shake' : 'no shake');
  if (from.src !== to.src) details.push('another picture');
  if (canon(from.ink) !== canon(to.ink)) details.push('drawing changed');
  if (from.card !== to.card) details.push('another design');
  if ((from.turn ?? 0) !== (to.turn ?? 0)) details.push(to.turn ? 'turned ' + to.turn + '°' : 'upright');
  if (!!from.behind !== !!to.behind) details.push(to.behind ? 'behind the person' : 'in front of the person');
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
    if (to && canon(from?.clip.visuals) !== canon(to.clip.visuals)) {
      for (const item of to.clip.visuals ?? []) if (item.from < to.len) {
        const label = {punch:'Punch-in', screen:'Screen insert', broll:'Cutaway'}[item.kind];
        moments.push({frame:to.from + item.from, label:label + ' · shot ' + (i + 1)});
      }
    }
    const label = shotLabel(i, from?.clip, to?.clip);
    // A transition that is new or different is seen halfway through it.
    const into = canon(from?.clip.transition) !== canon(to?.clip.transition) ? transitionFrames(after, i) || transitionFrames(before, i) : 0;
    moments.push({frame: (to?.from ?? from.from) + Math.floor(into / 2), label});
  }
  // A bulk style match can change every caption. Build each timeline index
  // once instead of walking the entire cut again for every changed line.
  const oldSpans = new Map(original.map(span => [span.clip.id, span]));
  const newSpans = new Map(changed.map(span => [span.clip.id, span]));
  const previous = motionPlan(before, oldSpans).drawings;
  const proposed = motionPlan(after, newSpans).drawings;
  if ((before.style ?? 'clean') !== (after.style ?? 'clean')) {
    const item = after.texts.find(t => t.kind !== 'picture' && textWindow(after, t, newSpans));
    const frame = item && settledTextFrame(after, item, textSpan(after, item, newSpans));
    if (frame != null) moments.push({frame, label:'Text style · ' + (after.style ?? 'clean')});
  }
  for (const {id, old, item: text} of changedItems(before.texts, after.texts)) {
    const span = text ? textSpan(after, text, newSpans) : null;
    const change = old && text ? textChange(after, old, text, span) : {details: []};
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
    const frame = change.frame ?? (text && settledTextFrame(after, text, span)) ??
      (old && settledTextFrame(before, old, textSpan(before, old, oldSpans)));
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
