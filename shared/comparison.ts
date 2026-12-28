import {drawingFocus, focusFrame, settledTextFrame} from './assistant.ts';
import {backdropWords} from './backdrop.ts';
import {effectWords} from './effects.ts';
import {motionWords, movingFrame} from './motion.ts';
import {soundName} from './sounds.ts';
import {sceneSpans, type ScheduledScene} from './motionTimeline.ts';
import type {MotionScene, SceneLayer} from './scene.ts';
import {clipSpans, motionPlan, textName, textSpan, textWindow} from './texts.ts';
import type {Span} from './timing.ts';
import {transitionFrames, transitionName} from './transitions.ts';
import {clipFadeIn, clipFadeOut, clipSpeed, clipVolume, type Clip, type EditDoc, type Sound, type TextItem} from './types.ts';

// JSON with sorted keys, so two docs compare equal whatever order their keys were written in.
export const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

export type ReviewMoment = {frame: number; label: string; range?: Span; drawingId?: string};

// The fewest items to move to get the saved order. Items only one side has don't count as moves.
export function movedIds(now: {id: string}[], next: {id: string}[]): Set<string> {
  const places = new Map(next.map((item, index) => [item.id, index]));
  const shared = now.map(item => item.id).filter(id => places.has(id));
  const runs: string[][] = []; // the longest run already in order that ends on each item
  for (const id of shared) {
    let best: string[] = [];
    for (const run of runs) {
      if (run.length > best.length && places.get(run.at(-1)!)! < places.get(id)!) best = run;
    }
    runs.push([...best, id]);
  }
  const still = new Set(runs.reduce<string[]>((longest, run) => run.length > longest.length ? run : longest, []));
  return new Set(shared.filter(id => !still.has(id)));
}

const shotKey = (clip?: Clip): string => canon(clip && {...clip, fit: clip.fit ?? 'fill'});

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
  if ((from.fit ?? 'fill') !== (to.fit ?? 'fill')) details.push(to.fit === 'fit' ? 'Fit to canvas' : 'Fill canvas');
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

type SceneChange = {
  noun: 'scene' | 'layer';
  verb: 'add' | 'remove' | 'move' | 'change';
  label: string;
  detail: string;
  frame?: number;
  range?: Span;
};

function sceneFocus(shot: ScheduledScene | undefined, at?: number): {frame: number; range: Span} | undefined {
  if (!shot) return;
  const {from, len, scene} = shot;
  const local = at === undefined ? Math.floor(len / 2) : Math.min(len - 1, Math.round(at * (scene.frames - 1)));
  return {frame: from + local, range: {from, len}};
}

// A graphics-only cut can start with an intentional gap before the first shot.
export function openingScene(edit: EditDoc): ReviewMoment | undefined {
  if (edit.clips.length || !edit.scenes?.length) return;
  const [first] = sceneSpans(edit).sort((a, b) => a.from - b.from);
  if (first) return {label: 'Scene · ' + first.scene.name, ...sceneFocus(first)!};
}

function changedPose(from: SceneLayer, to: SceneLayer): number | undefined {
  if (canon(from.keys) !== canon(to.keys)) {
    const previous = new Map(from.keys?.map(key => [key.at, key]));
    const changed = to.keys?.find(key => canon(key) !== canon(previous.get(key.at)));
    return changed?.at ?? from.keys?.find(key => !to.keys?.some(next => key.at === next.at))?.at;
  }
  for (const [channel, values] of Object.entries(to.samples ?? {})) {
    const old = from.samples?.[channel as keyof typeof from.samples];
    const index = values.findIndex((value, i) => value !== old?.[i]);
    if (index >= 0) return index / Math.max(1, values.length - 1);
  }
}

const graphicsFields: Record<string, string> = {
  from: 'start frame', frames: 'duration in frames', clip: 'attached shot', src: 'picture',
  keys: 'keyframes', samples: 'animation', params: 'parameters', seed: 'random seed',
  scaleX: 'horizontal scale', scaleY: 'vertical scale', rotate: 'rotation', mask: 'clip path',
  strokeWidth: 'stroke width', r: 'radius', rx: 'corners', d: 'path', draw: 'stroke reveal',
};

function graphicDetails(from: MotionScene | SceneLayer, to: MotionScene | SceneLayer): string {
  const changes: string[] = [];
  const prior = new Map(Object.entries(from));
  const next = new Map(Object.entries(to));
  for (const key of new Set([...prior.keys(), ...next.keys()])) {
    if (key === 'layers' || key === 'source' || key === 'id') continue;
    const a = prior.get(key);
    const b = next.get(key);
    if (canon(a) === canon(b)) continue;
    if (key === 'locked' || key === 'hidden') {
      if (!!a !== !!b) changes.push(key === 'locked' ? (b ? 'locked' : 'unlocked') : (b ? 'hidden' : 'shown'));
      continue;
    }
    const name = graphicsFields[key] ?? key;
    // Never put a file path, program, sampled curve or SVG data in a version label.
    if (['clip', 'src', 'keys', 'samples', 'params', 'd', 'mask'].includes(key)) changes.push(name + ' changed');
    else {
      const display = (value: unknown) => value === undefined ? 'default' :
        typeof value === 'number' ? String(+value.toFixed(4)) : String(value).slice(0, 60);
      changes.push(name + ' from ' + display(a) + ' to ' + display(b));
    }
  }
  return changes.join(' · ');
}

// Match nested layers by stable ID within a scene. A group that changed only
// because one child moved should not appear as a second, unrelated edit.
function indexLayers(scene: MotionScene) {
  const byId = new Map<string, {layer: SceneLayer; parent?: string}>();
  const children = new Map<string | undefined, SceneLayer[]>();
  function visit(layers: SceneLayer[], parent?: string) {
    children.set(parent, layers);
    for (const layer of layers) {
      byId.set(layer.id, {layer, parent});
      if (layer.type === 'group') visit(layer.layers, layer.id);
    }
  }
  visit(scene.layers);
  return {byId, children};
}

export function sceneChanges(before: EditDoc, after: EditDoc): SceneChange[] {
  if (!before.scenes?.length && !after.scenes?.length) return [];
  const changes: SceneChange[] = [];
  const shots = (edit: EditDoc) => new Map(sceneSpans(edit).map(shot => [shot.scene.id, shot]));
  const prior = shots(before);
  const next = shots(after);
  const reordered = movedIds(before.scenes ?? [], after.scenes ?? []);
  for (const id of reordered) {
    const shot = next.get(id);
    if (shot) changes.push({noun: 'scene', verb: 'move', label: 'Scene · ' + shot.scene.name,
      detail: 'stacks in a different order', ...sceneFocus(shot)});
  }
  for (const {id, old, item} of changedItems(before.scenes, after.scenes)) {
    const scene = item ?? old!;
    const label = 'Scene · ' + scene.name;
    const from = prior.get(id);
    const to = next.get(id);
    if (!old || !item) {
      changes.push({noun: 'scene', verb: item ? 'add' : 'remove', label, detail: '', ...sceneFocus(to ?? from)});
      continue;
    }
    const initial = changes.length;
    const detail = graphicDetails(old, item);
    if (detail) changes.push({noun: 'scene', verb: 'change', label, detail, ...sceneFocus(to)});
    const was = indexLayers(old);
    const now = indexLayers(item);
    const moved = new Set<string>();
    for (const [parent, siblings] of now.children) {
      for (const id of movedIds(was.children.get(parent) ?? [], siblings)) moved.add(id);
    }
    for (const id of new Set([...was.byId.keys(), ...now.byId.keys()])) {
      const a = was.byId.get(id);
      const b = now.byId.get(id);
      const {layer, parent} = b ?? a!;
      const row = {noun: 'layer' as const, label: scene.name + ' · ' + (layer.name ?? layer.id)};
      if (!a || !b) {
        if (parent && !(b ? was : now).byId.has(parent)) continue;
        changes.push({...row, verb: b ? 'add' : 'remove', detail: '', ...sceneFocus(b ? to : from)});
        continue;
      }
      if (a.parent !== b.parent || moved.has(id)) {
        changes.push({...row, verb: 'move', detail: a.parent !== b.parent ? 'changes group' : 'changes stacking order', ...sceneFocus(to)});
      }
      const detail = graphicDetails(a.layer, b.layer);
      if (detail) changes.push({...row, verb: 'change', detail, ...sceneFocus(to, changedPose(a.layer, b.layer))});
    }
    if (initial === changes.length && old.source !== item.source) {
      changes.push({noun: 'scene', verb: 'change', label, detail: 'program changed', ...sceneFocus(to)});
    }
  }
  return changes;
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
    if (shotKey(from?.clip) === shotKey(to?.clip)) continue;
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
  for (const {frame, range, verb, label, detail} of sceneChanges(before, after)) {
    if (frame === undefined) continue;
    const prefix = verb === 'remove' ? 'Remove ' : verb === 'add' ? 'Add ' : '';
    moments.push({frame, range, label: prefix + label + (detail ? ' · ' + detail : '')});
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
