import {extractPattern, measuredLine, patternShot, portableEffect, type ReferencePattern} from '../shared/referencePattern.ts';
import {visualRhythm} from '../shared/visualRhythm.ts';
import {isDeepStrictEqual} from 'node:util';
import {lookFor, placementOf} from '../remotion/styles.ts';
import {StyleError, type DesktopStyle} from '../shared/desktopStyle.ts';
import {MOTION_KEYS} from '../shared/motion.ts';
import {soundSpan} from '../shared/sounds.ts';
import {hasOwnLength, motionPlan, orderText, textWindow} from '../shared/texts.ts';
import {clipsTotal, spanMap} from '../shared/timing.ts';
import type {MatchChoices, ReferenceLayout} from '../shared/referenceMatch.ts';
import type {FinishedReference} from './finishedReference.ts';
import {
  FONT_NAMES, TEXT_MOTIONS, clipFrames, clipSpeed, type Clip, type MediaInfo, type ClipEffects, type EditDoc, type TextItem,
} from '../shared/types.ts';

// Normalization can keep unknown fields even inside an otherwise valid effect.
// Only these values may enter a request or travel from one shot to another.
const paint = (value?: string): string | undefined =>
  typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value) ? value : undefined;
const finite = (value?: number): number | undefined => Number.isFinite(value) ? value : undefined;

export function shotStyle({effects, transition}: Clip): Pick<Clip, 'effects' | 'transition'> {
  const result: Pick<Clip, 'effects' | 'transition'> = {};
  if (effects) {
    const {look, move, over} = effects;
    result.effects = {};
    if (look) result.effects.look = portableEffect(look);
    if (move) result.effects.move = portableEffect(move);
    if (over?.length) result.effects.over = over.map(portableEffect);
  }
  if (transition) {
    const {type, dur} = transition;
    result.transition = dur === undefined ? {type} : {type, dur};
  }
  return result;
}

export function shotDetails(clip: Clip) {
  const {zoom, backdrop} = clip;
  return {
    ...shotStyle(clip),
    ...(clip.fit === 'fit' && {fit: clip.fit}),
    zoom: zoom ? {x:finite(zoom.x), y:finite(zoom.y), scale:finite(zoom.scale)} : undefined,
    backdrop: backdrop && {type:backdrop.type, amount:finite(backdrop.amount), color:paint(backdrop.color)},
    fadeIn: finite(clip.fadeIn), fadeOut: finite(clip.fadeOut),
  };
}

export function presetDetails(preset?: DesktopStyle) {
  if (!preset) return;
  const {font, color, highlight, scale, y, enter, grade, pacing} = preset;
  return {font, color, highlight, scale, y, enter, grade, pacing};
}

const textParts = {
  typography: ['font', 'scale', 'color', 'highlight', 'fill'],
  layout: ['x', 'y', 'w', 'align', 'turn'],
  animation: MOTION_KEYS,
} as const;
const shotParts = ['look', 'move', 'over', 'transition'] as const;
type TextPart = keyof typeof textParts;
type ShotPart = typeof shotParts[number];
type TextStyle = Pick<TextItem, typeof textParts[TextPart][number]>;

export function textStyle(item: TextItem): TextStyle {
  return {
    font: item.font && FONT_NAMES.includes(item.font) ? item.font : undefined,
    scale: finite(item.scale), color: paint(item.color), highlight: paint(item.highlight), fill: paint(item.fill),
    x: finite(item.x), y: finite(item.y), w: finite(item.w), align: item.align, turn: finite(item.turn),
    enter: item.enter && TEXT_MOTIONS.includes(item.enter) ? item.enter : undefined,
    exit: item.exit && TEXT_MOTIONS.includes(item.exit) ? item.exit : undefined, shake: item.shake,
  };
}

function requestedParts<T extends string>(parts: unknown, options: readonly T[]): readonly T[] {
  if (parts === undefined) return options;
  if (!Array.isArray(parts) || !parts.length || parts.length > options.length ||
      !parts.every(part => options.includes(part)) || new Set(parts).size !== parts.length) {
    throw new StyleError('Choose valid style parts.');
  }
  return parts;
}

// An absent override is meaningful. Remove the corresponding setting so both
// items follow the same video default, including after the style changes.
export function textMatcher(style: TextStyle, parts?: unknown): (item: TextItem) => TextItem {
  const keys = requestedParts(parts, Object.keys(textParts) as TextPart[]).flatMap(part => [...textParts[part]]);
  return applyAppearance(Object.fromEntries(keys.map(key => [key, style[key]])));
}

function applyAppearance(patch: TextStyle): (item: TextItem) => TextItem {
  const keys = Object.keys(patch) as (keyof TextStyle)[];
  return item => keys.every(key => item[key] === patch[key]) ? item : orderText({...item, ...patch});
}

export function shotMatcher(source: Clip, parts?: unknown): (clip: Clip, index: number) => Clip {
  const selected = requestedParts(parts, shotParts);
  const style = shotStyle(source);
  return (clip, index) => matchShotStyle(clip, style, index, selected);
}

function matchShotStyle(clip: Clip, style: Pick<Clip, 'effects' | 'transition'>, index: number, parts: readonly ShotPart[] = shotParts): Clip {
  const next = {...clip};
  const effects: ClipEffects = {...clip.effects};
  for (const part of parts) {
    if (part === 'transition') {
      if (index && style.transition) next.transition = {...style.transition};
      else delete next.transition;
    } else {
      const value = style.effects?.[part];
      if (value) Object.assign(effects, {[part]: structuredClone(value)});
      else delete effects[part];
    }
  }
  if (Object.keys(effects).length) next.effects = effects;
  else delete next.effects;
  return isDeepStrictEqual(clip, next) ? clip : next;
}

function visibleTexts(edit: EditDoc) {
  const spans = spanMap(edit);
  const end = clipsTotal(edit);
  return edit.texts.flatMap(item => {
    const window = textWindow(edit, item, spans);
    return window && window.from < end ? [{item, ...window}] : [];
  }).sort((a, b) => a.from - b.from);
}

// A reference is read-only. Even the local planner gets no recording names,
// original words, speech, masks, notes, drawings, IDs or project metadata.
export function styleReference(edit: EditDoc) {
  return {
    kind: 'cut' as const,
    style: edit.style ?? 'clean',
    fps: edit.fps,
    shots: edit.clips.flatMap(clip => {
      const total = clipFrames(clip,edit.fps);
      const edges = [...new Set([0,...(clip.visuals ?? []).flatMap(v => [v.from,v.from + v.frames])])]
        .filter(at => at < total).sort((a,b) => a-b);
      const {effects,transition} = shotStyle(clip);
      return edges.map((from,i) => ({frames:(edges[i+1] ?? total) - from,
        ...(effects && {effects}), ...(!i && transition && {transition})}));
    }),
    texts: visibleTexts(edit).map(({item, from, len}) =>
      ({kind:item.kind, fromFrame:from, frames:len, ...textStyle(item)})),
  };
}
export type StyleReference = ReturnType<typeof styleReference> | FinishedReference;
export type MatchSource = StyleReference | (ReferencePattern & {kind:'file'});

// Align openers and closers even when the two cuts have different shot counts.
function position(index: number, count: number, available: number): number {
  return count <= 1 ? 0 : Math.round(index * (available - 1) / (count - 1));
}

export function referenceSummary(reference: StyleReference) {
  const sample = <T>(items: T[], limit: number): T[] => items.length <= limit ? items :
    Array.from({length:limit}, (_, index) => items[position(index, limit, items.length)]);
  if (reference.kind === 'file') {
    // Style matching predates the storyboard. Keep its measurement contract
    // independent of richer local motion, audio and subject analysis.
    const items = sample(reference.shots,40);
    const {fps,caption,title,shots} = extractPattern({...reference,shots:items});
    return {kind:reference.kind,fps,caption,title,shotCount:reference.shots.length,
      ...(reference.textUnavailable && {textUnavailable:true}),
      shots:items.map(({fromFrame,brightness,chroma,warmth,motion},i) =>
        ({...shots[i],fromFrame,brightness,chroma,warmth,motion}))};
  }
  return {...reference, shotCount:reference.shots.length, textCount:reference.texts.length,
    shots:sample(reference.shots, 40), texts:sample(reference.texts, 24)};
}

const referenceParts = ['shots', 'text', 'motion', 'transitions', 'pacing', 'titles', 'rhythm', 'overlays'] as const;

// Speech timings only give word onsets. When the caption follows speech
// without a known end, preserve the whole shot including the final syllable.
function pacedLengths(edit: EditDoc, reference: MatchSource): number[] {
  const spans = spanMap(edit);
  const total = clipsTotal(edit);
  const limits = edit.clips.map(() => ({minimum:1, before:total, after:total}));
  let required = 0;
  const keep = (clip: string | undefined, end: number, start?: number) => {
    const shot = clip && spans.get(clip);
    if (!shot) {
      required = Math.max(required, end);
      return;
    }
    const limit = limits[shot.index];
    limit.minimum = Math.max(limit.minimum, end - shot.from);
    // A sound may start before its shot. A title or sound may run past it.
    // Neither end may lose frames to trims elsewhere in the cut.
    if (start != null && start < shot.from) limit.before = Math.min(limit.before, Math.max(0, start));
    if (end > shot.from + shot.len) limit.after = Math.min(limit.after, Math.max(0, total - end));
  };
  for (const [index,clip] of edit.clips.entries()) {
    for (const item of clip.visuals ?? []) limits[index].minimum = Math.max(limits[index].minimum, item.from + item.frames);
  }
  for (const scene of edit.scenes ?? []) {
    if (!scene.clip) continue;
    const anchor = spans.get(scene.clip);
    if (anchor) keep(scene.clip, anchor.from + scene.from + scene.frames);
  }
  const {drawings} = motionPlan(edit, spans);
  for (const text of edit.texts) {
    const window = textWindow(edit, text, spans);
    if (!window) continue;
    if (text.kind === 'end') {
      required = Math.max(required, window.len);
      continue;
    }
    const fillsShot = text.clip && text.dur == null && !hasOwnLength(text.kind);
    const drawing = drawings.get(text);
    const visible = drawing ? Math.min(window.len, drawing.from + drawing.len) : 1;
    keep(text.clip, window.from + (fillsShot && !text.follow ? visible : window.len));
  }
  for (const sound of edit.sounds ?? []) {
    if (sound.muted) continue;
    const span = soundSpan(edit, sound, spans);
    if (span) keep(sound.clip, span.from + span.len, span.from);
  }
  for (const note of edit.comments ?? []) {
    const start = (note.clip && spans.get(note.clip)?.from) || 0;
    keep(note.clip, start + Math.round((note.start ?? 0) * edit.fps) + 1);
  }
  // Each lead-in limits the cumulative trim on all earlier shots.
  const earlier = Array<number>(limits.length);
  let budget = Math.max(0, total - required);
  for (let i = limits.length - 1; i >= 0; i--) {
    earlier[i] = budget;
    budget = Math.min(budget, limits[i].before);
  }
  let removed = 0;
  let remaining = total;
  return edit.clips.map((clip, i) => {
    const length = clipFrames(clip, edit.fps);
    // The opening shot is not a target duration for an entire narration.
    if (edit.clips.length === 1 && reference.shots.length > 1) return length;
    const source = reference.shots[position(i, edit.clips.length, reference.shots.length)];
    const desired = Math.max(limits[i].minimum, Math.round(source.frames * edit.fps / reference.fps));
    remaining = Math.min(remaining, limits[i].after);
    const trim = Math.max(0, Math.min(length - desired, earlier[i] - removed, remaining));
    removed += trim;
    remaining -= trim;
    return length - trim;
  });
}

function matchLine(edit: EditDoc, kind: 'caption'|'title', layout?:ReferenceLayout) {
  if (!layout) return;
  return applyAppearance(measuredLine(edit,kind,layout));
}

export function matchReference(edit: EditDoc, reference: MatchSource, parts: unknown, match?: MatchChoices, media:MediaInfo[] = []): EditDoc {
  const allowed = match && [...match.parts, ...(!match.keepCuts ? ['pacing'] : [])];
  const requested = requestedParts(parts === undefined ? allowed ?? ['shots', 'text'] : parts, referenceParts)
    .map(part => part === 'pacing' && match?.keepCuts && edit.clips.length === 1 ? 'rhythm' : part)
    .filter(part => !allowed || allowed.includes(part));
  const lengths = requested.includes('pacing') ? pacedLengths(edit, reference) : undefined;
  const shots = requested.includes('shots');
  const motion = requested.includes('motion');
  const transitions = requested.includes('transitions');
  let clips = !shots && !lengths && !motion && !transitions ? edit.clips : edit.clips.map((clip, i) => {
    const index = position(i, edit.clips.length, reference.shots.length);
    const source = reference.shots[index];
    // Stretching one shot's look over several shots must not repeat its transition.
    const repeated = i > 0 && position(i - 1, edit.clips.length, reference.shots.length) === index;
    let next = clip;
    if (reference.kind === 'cut' && shots && !match) {
      next = matchShotStyle(clip, repeated ? {effects:source.effects} : source, i);
    } else {
      const selected: ShotPart[] = [];
      if (shots && (source.effects?.look || reference.kind === 'cut')) selected.push('look');
      if (motion && (source.effects?.move || reference.kind === 'cut')) selected.push('move');
      if (transitions && !repeated && (source.transition || reference.kind === 'cut')) selected.push('transition');
      if (selected.length) next = matchShotStyle(clip,reference.kind === 'file' ? patternShot(source) : source,i,selected);
    }
    if (!lengths || lengths[i] === clipFrames(clip, edit.fps)) return next;
    return {...next, out:clip.in + lengths[i] * clipSpeed(clip) / edit.fps};
  });
  if (requested.includes('rhythm') || requested.includes('overlays')) {
    clips = visualRhythm({...edit, clips}, reference.shots.map(shot => shot.frames), {
      referenceFps:reference.fps, punch:requested.includes('rhythm'), overlays:requested.includes('overlays'), media,
    });
  }
  const captions = requested.includes('text');
  const titles = requested.includes('titles');
  if (!captions && !titles) return {...edit, clips};
  if (reference.kind === 'file') {
    const line = captions ? matchLine(edit, 'caption', reference.caption) : undefined;
    const title = titles ? matchLine(edit, 'title', reference.title) : undefined;
    const texts = edit.texts.map(item => {
      if (item.hidden) return item;
      if (item.kind === 'caption' && line) return line(item);
      if (item.kind === 'title' && title) return title(item);
      return item;
    });
    return {...edit, clips, texts};
  }

  // Match in playback order within each kind, keeping the destination's layer order.
  // A caption-only cut can inherit the theme when the creator allows both
  // text kinds, even if the agent only needs to request captions.
  const allText = captions && (titles || match?.parts.includes('titles')) &&
    edit.texts.every(t => t.kind === 'caption' || (t.kind === 'title' && titles));
  const theme = (match && !allText) || (edit.style ?? 'clean') === reference.style ? {} : {style:reference.style};
  const replacements = new Map<TextItem, TextItem>();
  const local = new Map<TextItem['kind'], TextItem[]>();
  for (const {item} of visibleTexts(edit)) {
    const items = local.get(item.kind);
    if (items) items.push(item);
    else local.set(item.kind, [item]);
  }
  for (const [kind, items] of local) {
    if (match && !(kind === 'title' ? titles : kind === 'caption' && captions)) continue;
    const styles = reference.texts.filter(text => text.kind === kind);
    if (!styles.length) continue;
    const matches = styles.map(style => {
      if (allText || !match || (kind !== 'caption' && kind !== 'title') || (edit.style ?? 'clean') === reference.style) {
        return textMatcher(style);
      }
      // Materialize the reference defaults for this kind. Switching the global
      // theme would also restyle the items the creator chose to leave alone.
      const look = lookFor(reference.style);
      const base = look[kind];
      const scale = (style.scale ?? 1) * Number(base.fontSize) / Number(lookFor(edit.style)[kind].fontSize);
      const ink = (color:unknown) => color === 'white' ? '#ffffff' : typeof color === 'string' ? paint(color) : undefined;
      return textMatcher({...style, ...placementOf(style,look,edit.width,edit.height),
        scale:Math.max(.25,Math.min(2.5,scale)),font:style.font ?? FONT_NAMES.find(name => name === base.fontFamily),
        color:style.color ?? ink(base.color),highlight:style.highlight ?? ink(look.highlight.color)});
    });
    items.forEach((item, i) => replacements.set(item, matches[position(i, items.length, matches.length)](item)));
  }
  return {...edit, ...theme, clips, texts:edit.texts.map(item => replacements.get(item) ?? item)};
}
