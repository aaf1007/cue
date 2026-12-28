// Only the recording, framing and marked source seconds cross between cuts. Never copy a clip, its
// notes, or a mask's history of previous recordings into another video.
import {blurAreaProblem, blurredFrames, boxOn, coversFrame, markedFrames, shownSeconds, showSeconds} from './blur.ts';
import {clipAtFrame} from './timing.ts';
import {transitionFrames} from './transitions.ts';
import {clipFrames, isClipFit, totalFrames, type Box, type Clip, type ClipFit, type EditDoc} from './types.ts';

type Framing = {width: number; height: number; fit?: ClipFit; zoom: NonNullable<Clip['zoom']> | null};
export type SourceRule = Framing & {
  src: string;
  aliases: string[];
  identical?: string[]; // aliases verified byte-for-byte; other aliases inherit protection only
  box: Omit<Box, 'was'> & {from: number};
};

export class SourcePrivacyError extends Error {
  readonly status = 409;
}

// Match media.ts, including same-stem originals with different extensions. A by-source copy has a
// separate namespace so that a recording named after a hash doesn't accidentally own that copy.
export const foldSourceName = (name: string): string => name.normalize('NFD').toLowerCase().toUpperCase();
export function sourceKey(src: unknown): string {
  if (typeof src !== 'string' || /[\\\p{Cc}\p{Cs}]/u.test(src)) return '';
  const match = /^(raw|proxies|mezz|thumbs)\/(by-source\/)?([^.\/][^/]*)\.(mov|mp4|m4v|mkv|webm|jpg)$/i.exec(src);
  if (!match || !match[3].trim()) return '';
  const [, folder, hashed, stem, extension] = match;
  if (/^raw$/i.test(folder)) {
    if (hashed || /^jpg$/i.test(extension)) return '';
  } else if (extension.toLowerCase() !== (folder.toLowerCase() === 'thumbs' ? 'jpg' : 'mp4')) return '';
  if (!hashed) return 'file:' + foldSourceName(stem);
  return !/^mezz$/i.test(folder) && /^[a-f0-9]{40}$/i.test(stem) ? 'copy:' + stem.toLowerCase() : '';
}

function validPicture({width, height}: Pick<EditDoc, 'width' | 'height'>): boolean {
  return Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0;
}

const fraction = (n: number): boolean => Number.isFinite(n) && n >= 0 && n <= 1;
const validZoom = (zoom: Framing['zoom']): boolean =>
  zoom === null || !!zoom && Number.isFinite(zoom.scale) && zoom.scale >= 1 && fraction(zoom.x) && fraction(zoom.y);

function validBox(picture: Pick<EditDoc, 'width' | 'height'>, box: Box): boolean {
  if (!box || typeof box !== 'object' || blurAreaProblem(picture, box)) return false;
  if (![box.x, box.y, 1 - box.x - box.w, 1 - box.y - box.h].every(n => Number.isFinite(n * 100))) return false;
  return (box.from === undefined || Number.isFinite(box.from)) && (box.to === undefined || Number.isFinite(box.to))
    && (box.from ?? -Infinity) < (box.to ?? Infinity);
}

// Array.every skips holes. An incomplete in-memory projection must block just like damaged JSON.
function complete<T>(list: readonly T[], valid: (item: T) => boolean): boolean {
  if (!Array.isArray(list)) return false;
  for (const item of list) if (!valid(item)) return false;
  return true;
}

export function validSourceRule(rule: SourceRule): boolean {
  return !!rule && !!sourceKey(rule.src) && complete(rule.aliases, alias => !!sourceKey(alias))
    && (rule.fit === undefined || isClipFit(rule.fit)) && validPicture(rule) && validZoom(rule.zoom) && validBox(rule, rule.box) && Number.isFinite(rule.box.from)
    && (rule.identical === undefined || complete(rule.identical, src => rule.aliases.includes(src) && /^raw\//i.test(src)))
    && Object.keys(rule).every(k => ['src', 'aliases', 'identical', 'width', 'height', 'fit', 'zoom', 'box'].includes(k))
    && (!rule.zoom || Object.keys(rule.zoom).every(k => ['scale', 'x', 'y'].includes(k)))
    && Object.keys(rule.box).every(k => ['x', 'y', 'w', 'h', 'from', 'to'].includes(k));
}

const validRules = (rules: readonly SourceRule[]): boolean => complete(rules, validSourceRule);

export function protectedSource(rules: readonly SourceRule[], knownCopies?: ReadonlyMap<string, string>): (src: unknown) => boolean {
  if (!validRules(rules)) return () => true;
  const keys = new Set(rules.flatMap(rule => [rule.src, ...rule.aliases].map(sourceKey)));
  return (src) => {
    const key = sourceKey(src);
    return !key || keys.has(key) || (keys.size > 0 && key.startsWith('copy:') && !knownCopies?.has(key));
  };
}

function framing(edit: EditDoc, clip: Clip): Framing {
  const z = clip.zoom;
  // Absent fit denotes the original Fill crop, including for existing protection ledgers.
  return {width: edit.width, height: edit.height, ...(clip.fit === 'fit' && {fit: clip.fit}),
    zoom: z && z.scale > 1 ? {scale: z.scale, x: z.x, y: z.y} : null};
}

const broken = 'Cue can’t verify privacy masks. Check the recording, framing and blur times before continuing.';
const wholeFrame = {x: 0, y: 0, w: 1, h: 1};

function identicalSource(rule: SourceRule, src: string): boolean {
  const name = foldSourceName(src);
  return name === foldSourceName(rule.src) || !!rule.identical?.some(alias => foldSourceName(alias) === name);
}

// Only expose names the video can use. Keep the requirement for a full-frame mask when an original
// name must be withheld and the editor therefore cannot establish identical framing.
export function sourceRulesForMedia(rules: readonly SourceRule[], sources: Iterable<string>): SourceRule[] {
  if (!validRules(rules)) throw new SourcePrivacyError(broken);
  const visible = [...new Set(sources)];
  if (!visible.every(sourceKey)) throw new SourcePrivacyError(broken);
  return rules.flatMap(rule => {
    const names = new Set([rule.src, ...rule.aliases].map(sourceKey));
    const matches = visible.filter(src => names.has(sourceKey(src)));
    if (!matches.length) return [];
    const original = matches.find(src => identicalSource(rule, src));
    const src = original ?? matches[0];
    const box = original ? {...rule.box} : {...rule.box, ...wholeFrame};
    const aliases = matches.filter(alias => alias !== src);
    const identical = aliases.filter(alias => identicalSource(rule, alias));
    const {width, height, fit, zoom} = rule;
    return [{src, aliases, width, height, ...(fit && {fit}), zoom, box, ...(identical.length ? {identical} : {})}];
  });
}

// Explicit times survive a split, even on the side that no longer shows the mask. An open end reaches
// as far as the shot shows, including the extra frame a fractional playback speed can sample.
export function sourceRulesForEdit(edit: EditDoc): SourceRule[] {
  if (!edit || !validPicture(edit) || !Number.isFinite(edit.fps) || edit.fps <= 0 || !Array.isArray(edit.clips)) {
    throw new SourcePrivacyError(broken);
  }
  const rules = new Map<string, SourceRule>();
  for (const clip of edit.clips) {
    if (!clip || !sourceKey(clip.src) || !Number.isFinite(clip.in) || clip.in < 0 || !Number.isFinite(clip.out) || clip.out <= clip.in
      || (clip.speed !== undefined && !(Number.isFinite(clip.speed) && clip.speed > 0)) || !validZoom(clip.zoom ?? null)
      || (clip.fit !== undefined && !isClipFit(clip.fit))
      || !Number.isSafeInteger(clipFrames(clip, edit.fps)) || !Number.isSafeInteger(Math.ceil(clip.out * edit.fps))
      || (clip.blur !== undefined && !Array.isArray(clip.blur))) throw new SourcePrivacyError(broken);
    if (!clip.blur?.length) continue;
    const [start, end] = shownSeconds(clip, edit.fps);
    for (const box of clip.blur) {
      if (!validBox(edit, box)) throw new SourcePrivacyError(broken);
      const [first, last] = markedFrames(box, edit.fps);
      if (first > last) throw new SourcePrivacyError(broken);
      const {x, y, w, h} = box;
      // A one-sided mark can be entirely outside a trimmed shot. Keep the open side in that case.
      const from = box.from === undefined ? (box.to !== undefined && box.to <= start ? 0 : start) : first / edit.fps;
      const to = box.to === undefined ? (from >= end ? undefined : end) : (last + 1) / edit.fps;
      const rule: SourceRule = {src: clip.src, aliases: [], ...framing(edit, clip), box: {x, y, w, h, from, ...(to === undefined ? {} : {to})}};
      if (!validSourceRule(rule)) throw new SourcePrivacyError(broken);
      rules.set(JSON.stringify(rule), rule);
    }
  }
  return [...rules.values()];
}

// A zoom moves the recording underneath the blur. Require identical framing for a copied area.
// A different crop, canvas or unverified relink can only be covered by the entire picture.
function samePicture(edit: EditDoc, clip: Clip, rule: SourceRule): boolean {
  const {width, height, zoom} = framing(edit, clip);
  return width === rule.width && height === rule.height && identicalSource(rule, clip.src)
    && (clip.fit ?? 'fill') === (rule.fit ?? 'fill')
    && zoom?.scale === rule.zoom?.scale && zoom?.x === rule.zoom?.x && zoom?.y === rule.zoom?.y;
}

// Compare the four CSS insets used by the composition. A larger box may extend beyond the frame.
function covers(box: Box, target: Box): boolean {
  return box.x <= Math.max(0, target.x) && box.y <= Math.max(0, target.y)
    && 1 - box.x - box.w <= Math.max(0, 1 - target.x - target.w)
    && 1 - box.y - box.h <= Math.max(0, 1 - target.y - target.h);
}

function covered(clip: Clip, fps: number, target: Box, offset?: number): boolean {
  if (offset !== undefined) {
    return !boxOn(clip, fps, target, offset) || !!clip.blur?.some(box => covers(box, target) && boxOn(clip, fps, box, offset));
  }
  const required = blurredFrames(clip, fps, target);
  if (!required) return true;
  // Adjacent timed boxes may hand off on a frame boundary. Even a single gap blocks publication.
  const spans = (clip.blur ?? []).filter(box => covers(box, target)).flatMap(box => {
    const span = blurredFrames(clip, fps, box);
    return span ? [span] : [];
  });
  let [next, last] = required;
  for (const [from, to] of spans.sort(([a], [b]) => a - b)) {
    if (from > next) return false;
    next = Math.max(next, to + 1);
    if (next > last) return true;
  }
  return false;
}

type Conflict = {index: number; needed: Box & {from: number}; fullFrame: boolean};

function* conflicts(edit: EditDoc, rules: readonly SourceRule[], frame?: number): Generator<Conflict> {
  if (!validRules(rules)) throw new SourcePrivacyError(broken);
  const all = [...rules, ...sourceRulesForEdit(edit)];
  if (frame !== undefined && (!Number.isSafeInteger(frame) || frame < 0 || frame >= totalFrames(edit))) {
    throw new SourcePrivacyError(broken);
  }
  if (!edit.clips.length) return;
  const hidden = protectedSource(all);
  for (const clip of edit.clips) {
    if (clip.visuals?.some(item => item.kind !== 'punch' && hidden(item.src))) {
      throw new SourcePrivacyError('An insert uses protected footage. Remove the insert before sharing.');
    }
  }
  const active = frame === undefined ? null : clipAtFrame(edit, frame);
  // Only standalone graphics can occupy a valid frame beyond the last recording.
  if (frame !== undefined && !active) return;
  const bySource = new Map<string, SourceRule[]>();
  for (const rule of all) {
    for (const key of new Set([rule.src, ...rule.aliases].map(sourceKey))) {
      const matching = bySource.get(key) ?? [];
      matching.push(rule);
      bySource.set(key, matching);
    }
  }
  for (const [index, clip] of edit.clips.entries()) {
    let offset: number | undefined;
    if (active) {
      if (index === active.index) offset = active.offset;
      else if (index === active.index - 1 && active.offset < transitionFrames(edit, active.index)) offset = clipFrames(clip, edit.fps) - 1;
      else continue;
    }
    const key = sourceKey(clip.src);
    const matching = bySource.get(key);
    if (key.startsWith('copy:') && all.length && !matching?.some(rule => [rule.src, ...rule.aliases].some(src => /^raw\//i.test(src)))) {
      throw new SourcePrivacyError(broken);
    }
    for (const rule of matching ?? []) {
      const fullFrame = !samePicture(edit, clip, rule) || coversFrame(rule.box);
      const needed = fullFrame ? {...rule.box, ...wholeFrame} : rule.box;
      if (!covered(clip, edit.fps, needed, offset)) yield {index, needed, fullFrame};
    }
  }
}

export function sourcePrivacyProblem(edit: EditDoc, rules: readonly SourceRule[], frame?: number): string | null {
  try {
    for (const {index, needed, fullFrame} of conflicts(edit, rules, frame)) {
      const range = needed.to === undefined ? 'from ' + showSeconds(needed.from) : showSeconds(needed.from) + '–' + showSeconds(needed.to);
      const action = fullFrame ? 'Blur the full frame' : 'Copy the privacy mask';
      return `Shot ${index + 1} shows protected footage at ${range} s of the recording. ${action} or remove this range.`;
    }
    return null;
  } catch (error) {
    if (error instanceof SourcePrivacyError) return error.message;
    throw error;
  }
}

type Repair = {edit: EditDoc; fullFrame: boolean};

// Only an explicit editor action may apply this proposal. A wider mask can protect another use of
// the footage in this same cut, so check the complete proposal before offering it.
export function sourcePrivacyRepair(edit: EditDoc, rules: readonly SourceRule[]): Repair | null {
  let next = edit;
  let fullFrame = false;
  try {
    for (let pass = 0; pass < 2; pass++) {
      const clips = [...next.clips];
      for (const conflict of conflicts(next, rules)) {
        const {index, needed} = conflict;
        const clip = clips[index];
        if (covered(clip, edit.fps, needed)) continue;
        clips[index] = {...clip, blur: [...(clip.blur ?? []), {...needed}]};
        fullFrame ||= conflict.fullFrame;
      }
      if (clips.every((clip, i) => clip === next.clips[i])) break;
      next = {...next, clips};
    }
    if (next === edit || sourcePrivacyProblem(next, rules)) return null;
    return {edit: next, fullFrame};
  } catch (error) {
    if (error instanceof SourcePrivacyError) return null;
    throw error;
  }
}
