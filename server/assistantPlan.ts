import {placeVisual, type Visual} from '../shared/visuals.ts';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {blurAreaProblem, blursAnyFrame, hasPartialMask} from '../shared/blur.ts';
import {backdropWords, readBackdrop} from '../shared/backdrop.ts';
import {updateClip} from '../shared/captionTiming.ts';
import {commentName, findComment, orderComment, patchComment} from '../shared/comments.ts';
import {CARDS, EDGE_NAMES, PICTURE, isLaid, type PictureFile} from '../shared/cards.ts';
import {StyleError, styleNewClip, styleNewText} from '../shared/desktopStyle.ts';
import {effectWords, readEffects} from '../shared/effects.ts';
import {requireLocks} from '../shared/motionTimeline.ts';
import {SceneError} from '../shared/scene.ts';
import {MOTION_KEYS, motionWords} from '../shared/motion.ts';
import {MAX_ANCHOR_WORDS, MotionError} from '../shared/motionDesign.ts';
import {bindMotion, captionWords} from '../shared/originalMotion.ts';
import {findSound, isStudioSound, lastSoundIn, orderSound, removeSound, soundName, soundSeconds, type SoundFile} from '../shared/sounds.ts';
import {LOOK_KEYS, checkEdit, deleteClip, motionPlan, normalizeEdit, orderText, partsOf, patchText, removeText, splitClip, textName} from '../shared/texts.ts';
import {LONGEST_TRANSITION, SHORTEST_TRANSITION, transitionName, withoutTransition} from '../shared/transitions.ts';
import {BACKDROP_TYPES, CARD_NAMES, CLIP_FITS, FONT_NAMES, LOOK_TYPES, MOVE_TYPES, OVER_TYPES, PICTURE_EDGES, STYLE_NAMES, TEXT_KINDS, TEXT_MOTIONS, TRANSITION_TYPES, VOLUME_MAX, clipFrames, emptyEdit, type Box, type Clip, type CardName, type Comment, type ClipEffects, type EditDoc, type MediaInfo, type PictureEdge, type Sound, type TextItem, type TextMotion, type Transition} from '../shared/types.ts';
import type {AgentTarget, EditPolicy} from '../shared/assistant.ts';
import {keepsCuts, type MatchChoices} from '../shared/referenceMatch.ts';
import {matchReference, shotMatcher, textMatcher, textStyle, type MatchSource} from './assistantStyle.ts';
import {validate} from './validate.ts';

const short = (words: string, most: number): string => (words.length > most ? words.slice(0, most - 1).trimEnd() + '…' : words);

type Fields = Record<string, unknown>;

export class InvalidSuggestion extends Error {}

export function object(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InvalidSuggestion('Expected a JSON object.');
  return value as Fields;
}

export function string(value: unknown, field: string, max = 2000): string {
  if (typeof value !== 'string' || value.length > max) throw new InvalidSuggestion('Invalid ' + field);
  return value;
}

function allowedKeys(value: Fields, keys: string[]): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new InvalidSuggestion('Unsupported field ' + key);
}

function requiredId(value: unknown): string {
  const id = string(value, 'id', 150);
  if (!id.trim()) throw new InvalidSuggestion('An id is required.');
  return id;
}

function number(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new InvalidSuggestion(field + ' must be between ' + min + ' and ' + max);
  }
  return value;
}

function choice(value: unknown, values: readonly string[], field: string): void {
  if (typeof value !== 'string' || !values.includes(value)) throw new InvalidSuggestion('Unknown ' + field);
}

// A box without its times on other recordings, which a list sent back may leave out.
const shown = (box: unknown): unknown => {
  if (!box || typeof box !== 'object') return box;
  const {was: _was, ...rest} = box as Box;
  return rest;
};

function checkClip(clip: Clip, max: number): void {
  number(clip.in, 0, max, 'clip start');
  number(clip.out, clip.in + 0.001, max, 'clip end');
  if (clip.speed !== undefined) number(clip.speed, 0.25, 8, 'speed');
  if (clip.muted !== undefined && typeof clip.muted !== 'boolean') throw new InvalidSuggestion('Invalid mute setting.');
  if (clip.fit !== undefined) choice(clip.fit, CLIP_FITS, 'clip framing');
  if (clip.zoom != null) {
    allowedKeys(object(clip.zoom), ['scale', 'x', 'y']);
    number(clip.zoom.scale, 1, 5, 'zoom');
    number(clip.zoom.x, 0, 1, 'zoom x');
    number(clip.zoom.y, 0, 1, 'zoom y');
  }
  if (clip.blur !== undefined) {
    if (!Array.isArray(clip.blur) || clip.blur.length > 32) throw new InvalidSuggestion('Invalid blur boxes.');
    for (const b of clip.blur) {
      allowedKeys(object(b), ['x', 'y', 'w', 'h', 'from', 'to', 'was']);
      number(b.x, 0, 1, 'blur x');
      number(b.y, 0, 1, 'blur y');
      number(b.w, 0.001, 1, 'blur width');
      number(b.h, 0.001, 1, 'blur height');
      // Below 0 after a swap to a recording that starts later: off there (swapMasks in src/mediaEdit.ts).
      if (b.from !== undefined) number(b.from, -86400, 86400, 'blur start');
      if (b.to !== undefined) number(b.to, (b.from ?? -86400) + 0.001, 86400, 'blur end');
      if (b.was !== undefined) object(b.was);
    }
  }
  for (const [key, value] of Object.entries(clip)) {
    if (key === 'volume') number(value, 0, 2, key);
    if (key === 'fadeIn' || key === 'fadeOut') number(value, 0, 86400, key);
  }
}

function checkTransition(value: unknown): void {
  const {type, dur} = object(value);
  allowedKeys(object(value), ['type', 'dur']);
  choice(type, TRANSITION_TYPES, 'transition');
  if (dur !== undefined) number(dur, SHORTEST_TRANSITION, LONGEST_TRANSITION, 'transition length');
}

// Whole each time: what is left out goes. undefined for none.
function checkEffects(value: unknown): ClipEffects | undefined {
  const {look, move, over = []} = object(value);
  allowedKeys(object(value), ['look', 'move', 'over']);
  if (!Array.isArray(over)) throw new InvalidSuggestion('Effects on top are a list.');
  for (const [one, types] of [[look, LOOK_TYPES], [move, MOVE_TYPES], ...over.map((top) => [top ?? {}, OVER_TYPES])] as [unknown, readonly string[]][]) {
    if (one == null) continue;
    allowedKeys(object(one), ['type', 'amount']);
    choice(object(one).type, types, 'effect');
    if (object(one).amount !== undefined) number(object(one).amount, 0, 1, 'effect amount');
  }
  return readEffects(value);
}

function checkBackdrop(value: unknown): void {
  const {type, amount, color} = object(value);
  allowedKeys(object(value), ['type', 'amount', 'color']);
  choice(type, BACKDROP_TYPES, 'background');
  if (amount !== undefined) number(amount, 0, 1, 'background amount');
  if (color !== undefined && !/^#[0-9a-f]{6}$/i.test(string(color, 'background color'))) throw new InvalidSuggestion('Invalid background color.');
}

// A new box that hides nothing would pass for a privacy edit. Judged on the finished cut: a later step can
// trim the shot or drop the box, and after a split it only has to show on one half.
function checkNewBlur(edit: EditDoc, boxes: Set<Box>): void {
  for (const box of boxes) {
    const shots = edit.clips.filter(c => Array.isArray(c.blur) && c.blur.includes(box));
    if (!shots.length) continue;
    const problem = blurAreaProblem(edit, box);
    if (problem) throw new InvalidSuggestion('A new blur box hides nothing: ' + problem);
    if (!shots.some(c => blursAnyFrame(c, edit.fps, box))) throw new InvalidSuggestion('A new blur box hides nothing: no video frame of its shot falls between its times.');
  }
}

type ProposedDrawing = {id: string; copies: Set<string>};

// A later split can put all the ink on a copy. An older sibling with the same
// clock cannot stand in for a new drawing that never appears on its target.
function checkDrawings(edit: EditDoc, proposed: ProposedDrawing[]): AgentTarget | undefined {
  if (!proposed.length) return;
  const {drawings, issues} = motionPlan(edit);
  let target: AgentTarget | undefined;
  for (const {id, copies} of proposed) {
    const captions = edit.texts.filter(t => copies.has(t.id) && t.originalMotion);
    if (!captions.some(t => t.id === id)) throw new InvalidSuggestion('The caption for the drawing was removed.');
    if (captions.some(t => t.hidden)) throw new InvalidSuggestion('Show the hidden caption to review the drawing.');
    const problem = issues.find(issue => copies.has(issue.textId));
    if (problem) throw new InvalidSuggestion(problem.msg);
    const shown = captions.find(item => drawings.has(item));
    if (!shown) throw new InvalidSuggestion('The drawing falls outside this part of the caption. Adjust its timing.');
    target ??= {kind: 'text', id: shown.id};
  }
  return target;
}

function checkText(text: TextItem, edit: EditDoc): void {
  choice(text.kind, TEXT_KINDS, 'text kind');
  string(text.text, 'text');
  if (text.clip !== undefined && !edit.clips.some(c => c.id === text.clip)) throw new InvalidSuggestion('Missing text anchor.');
  for (const k of ['time', 'sub', 'bar', 'button'] as const) if (text[k] !== undefined) string(text[k], k);
  for (const k of ['start', 'dur'] as const) if (text[k] !== undefined) number(text[k], k === 'dur' ? 0.001 : 0, 86400, k);
  if (text.card !== undefined) choice(text.card, CARD_NAMES, 'card');
  if (text.edge !== undefined) choice(text.edge, PICTURE_EDGES, 'picture border');
  if (text.hidden !== undefined && typeof text.hidden !== 'boolean') throw new InvalidSuggestion('Invalid text visibility.');
  if (text.behind !== undefined && typeof text.behind !== 'boolean') throw new InvalidSuggestion('Invalid text layer.');
  checkAppearance(text);
}

// A style operation cannot change words or anchors. Check its fields here and
// validate all anchors once with the completed timeline in checkEdit.
function checkAppearance(text: TextItem): void {
  for (const k of ['x', 'y', 'w'] as const) if (text[k] !== undefined) number(text[k], k === 'w' ? 0.01 : 0, 1, k);
  for (const k of ['color', 'highlight', 'fill'] as const) {
    if (text[k] !== undefined && !/^#[0-9a-f]{6}$/i.test(string(text[k], k))) throw new InvalidSuggestion('Invalid text color.');
  }
  if (text.scale !== undefined) number(text.scale, 0.2, 5, 'scale');
  if (text.turn !== undefined) number(text.turn, -180, 180, 'turn');
  if (text.align !== undefined) choice(text.align, ['left', 'center', 'right'], 'alignment');
  if (text.font !== undefined) choice(text.font, FONT_NAMES, 'font');
  for (const k of ['enter', 'exit'] as const) if (text[k] !== undefined) choice(text[k], TEXT_MOTIONS, 'text animation');
  if (text.shake !== undefined && typeof text.shake !== 'boolean') throw new InvalidSuggestion('Invalid shake setting.');
}

// One of Studio's sounds, or a file the creator already imported and used in this cut.
function soundFile(src: unknown, edit: EditDoc): SoundFile {
  const wanted = string(src, 'sound');
  if (isStudioSound(wanted)) return {src: wanted};
  const file = edit.sounds?.find(sound => sound.src === wanted);
  if (!file) throw new InvalidSuggestion('No such sound: ' + wanted.slice(0, 60));
  return {src: file.src, name: file.name, duration: file.duration};
}

function checkSound(sound: Sound, edit: EditDoc): void {
  if (sound.clip !== undefined && !edit.clips.some(c => c.id === sound.clip)) throw new InvalidSuggestion('Missing sound anchor.');
  if (sound.start !== undefined) number(sound.start, -86400, 86400, 'sound start'); // below 0: before its clip
  if (sound.dur !== undefined) number(sound.dur, 0.001, 86400, 'sound length');
  if (sound.in !== undefined) number(sound.in, 0, lastSoundIn(soundSeconds(sound)), 'sound trim');
  if (sound.volume !== undefined) number(sound.volume, 0, VOLUME_MAX, 'volume');
  for (const k of ['fadeIn', 'fadeOut'] as const) if (sound[k] !== undefined) number(sound[k], 0, 86400, k);
  if (sound.muted !== undefined && typeof sound.muted !== 'boolean') throw new InvalidSuggestion('Invalid mute setting.');
}

// Where x is depends on align, and only a title starts at its left. Words centred on a margin would hang off the frame.
function offMargin(text: TextItem): TextItem {
  if (text.x === undefined || text.align || text.kind === 'title') return text;
  return text.x <= 0.12 ? {...text, align: 'left'} : text.x >= 0.88 ? {...text, align: 'right'} : text;
}

const CLIP_KEYS = ['in', 'out', 'speed', 'fit', 'zoom', 'muted', 'volume', 'fadeIn', 'fadeOut', 'blur', 'transition', 'effects', 'backdrop'];
const TEXT_KEYS = ['text', 'clip', 'time', 'sub', 'bar', 'button', 'card', 'src', 'edge', 'start', 'dur', 'x', 'y', 'w', 'turn', 'scale', 'font', 'color', 'highlight', 'fill', 'align', 'hidden', 'behind', ...MOTION_KEYS];
const SOUND_KEYS = ['src', 'clip', 'start', 'dur', 'in', 'volume', 'fadeIn', 'fadeOut', 'muted'];

type PlanInput = {
  before: EditDoc;
  operations: unknown;
  selection: AgentTarget | null;
  policy: EditPolicy;
  media: MediaInfo[];
  pictures?: PictureFile[]; // the project's
  match?: MatchChoices;
  reference?: MatchSource; // selected locally, never supplied by the model
};

export type EditPlan = {after: EditDoc; changes: string[]; automatic: boolean; target?: AgentTarget};

// Only Studio can apply a plan. The model supplies operations and cannot choose its own review level.
export function planEdit(input: PlanInput): EditPlan | null {
  try {
    return applyOperations(input);
  } catch (error) {
    if (error instanceof SceneError || error instanceof MotionError || error instanceof StyleError) throw new InvalidSuggestion(error.message);
    throw error;
  }
}

// Enforce the user's unchecked parts on the final edit, including changes
// made through clip, text, copyStyle or a combination of operations.
function checkMatchParts(before:EditDoc, after:EditDoc, {parts}:MatchChoices):void {
  function guard(part:MatchChoices['parts'][number], a:unknown, b:unknown):void {
    if (!parts.includes(part) && !isDeepStrictEqual(a,b)) throw new InvalidSuggestion('This proposal changed an unchecked style part.');
  }
  const original = new Map(before.clips.map(clip => [clip.id,clip]));
  for (const clip of after.clips) {
    const old = original.get(clip.id);
    guard('shots',old?.effects?.look,clip.effects?.look);
    if (!isDeepStrictEqual(old?.effects?.over,clip.effects?.over) || !isDeepStrictEqual(old?.backdrop,clip.backdrop)) {
      throw new InvalidSuggestion('This proposal changed an unchecked style part.');
    }
    guard('motion',old?.effects?.move,clip.effects?.move);
    guard('motion',old?.fit ?? 'fill',clip.fit ?? 'fill');
    guard('motion',old?.zoom,clip.zoom);
    guard('transitions',old?.transition,clip.transition);
    for (const kind of ['punch','screen','broll'] as const) {
      const items = (shot?:Clip) => shot?.visuals?.filter(v => v.kind === kind) ?? [];
      guard(kind === 'punch' ? 'rhythm' : 'overlays',items(old),items(clip));
    }
  }
  const theme = (edit:EditDoc) => edit.style ?? 'clean';
  const otherText = (edit:EditDoc) => edit.texts.filter(t => t.kind !== 'title' && t.kind !== 'caption');
  const other = otherText(before);
  if (!isDeepStrictEqual(other,otherText(after)) || (other.length && theme(before) !== theme(after))) {
    throw new InvalidSuggestion('This proposal changed an unchecked style part.');
  }
  for (const part of ['titles','text'] as const) {
    if (parts.includes(part)) continue;
    const items = (edit:EditDoc) => edit.texts.filter(t => t.kind === (part === 'titles' ? 'title' : 'caption'));
    guard(part,theme(before),theme(after));
    guard(part,items(before),items(after));
  }
}

function applyOperations({before, operations, selection, policy, media, pictures = [], reference, match}: PlanInput): EditPlan | null {
  if (policy === 'Ask' || operations == null) return null;
  if (!Array.isArray(operations) || operations.length > 250) throw new InvalidSuggestion('Invalid number of edits.');
  if (!operations.length) return null;
  let edit = before;
  let automatic = policy === 'Edit' ? !reference : policy === 'Hybrid' && selection !== null;
  const sampleCards = policy === 'Edit' && !selection && !reference && !before.clips.length &&
    isDeepStrictEqual(before.texts, emptyEdit().texts) ? before.texts : [];
  const changes: string[] = [];
  let target: AgentTarget | undefined;
  const durations = new Map(media.map(m => [m.src, m.duration]));
  const clipById = (id: string): Clip => {
    const found = edit.clips.find(c => c.id === id);
    if (!found) throw new InvalidSuggestion('No such clip: ' + id);
    return found;
  };
  // What the creator reads about a step: "clip 3", in the order the cut has then, never an id or a path.
  const clipName = (id: string): string => 'clip ' + (edit.clips.indexOf(clipById(id)) + 1);
  const words = (text: TextItem): string => (text.card ? CARDS[text.card].name.toLowerCase() : text.kind) + ' “' + short((isLaid(text) ? textName(text) : text.text).replaceAll('*', '').replaceAll('\n', ' '), 48) + '”';
  const describe = (fields: Fields): string => describeFields(fields, clipName);
  const newId = (id: string): string => {
    if ([...edit.clips, ...edit.texts, ...(edit.sounds ?? []), ...(edit.comments ?? [])].some(item => item.id === id)) throw new InvalidSuggestion('Repeated id: ' + id);
    return id;
  };
  // A proposal may split a clip or remove its masks before changing its framing.
  const lockedFraming = new Set(before.clips.filter(hasPartialMask).map(clip => clip.id));
  const proposedDrawings: ProposedDrawing[] = [];
  // Later steps carry these same objects along, so a new box is still known after a trim or a split.
  const newBoxes = new Set<Box>();
  const addBox = (box: Box): Box => {
    const added = {...box};
    newBoxes.add(added);
    return added;
  };
  for (const raw of operations) {
    const action = object(raw);
    const op = action.op;
    const id = op === 'order' || op === 'style' || op === 'copyStyle' || op === 'matchReference' ? '' : requiredId(action.id);
    // A caption or sound attached to the selected shot belongs to that shot.
    // Changes elsewhere still need review, as do older single-item permissions.
    const onShot = policy === 'Edit' && selection?.kind === 'clip' && (
      ((op === 'split' || op === 'insert') && selection.id === id) ||
      ((op === 'addText' || op === 'addSound') && object(action.set).clip === selection.id)
    );
    if (selection && !onShot && op !== 'comment' && op !== 'addComment' && (selection.kind !== op || selection.id !== id)) {
      automatic = false;
    }
    if (op === 'draw' || op === 'deleteClip' || op === 'removeVisual' || op === 'deleteSound' ||
        (op === 'deleteText' && !sampleCards.some(card => card.id === id))) automatic = false;
    switch (op) {
      case 'removeVisual': {
        allowedKeys(action,['op','id','from']);
        const clip = clipById(id);
        const found = clip.visuals?.find(item => item.from === action.from);
        if (!found) throw new InvalidSuggestion('Choose an existing visual.');
        const visuals = clip.visuals!.filter(item => item !== found);
        edit = updateClip(edit,id,c => ({...c,visuals:visuals.length ? visuals : undefined}));
        changes.push('Remove visual from ' + clipName(id));
        target ??= {kind:'clip',id};
        break;
      }
      case 'insert': {
        allowedKeys(action, ['op','id','src','kind','in','from','frames']);
        if (match && !match.parts.includes('overlays')) throw new InvalidSuggestion('Inserts are off.');
        const host = clipById(id);
        const {kind,src} = action;
        const file = media.find(m => m.src === src && !m.protected && !m.missing);
        if ((kind !== 'screen' && kind !== 'broll') || !file) throw new InvalidSuggestion('Choose insert footage.');
        const length = clipFrames(host, edit.fps);
        const from = number(action.from, 0, length - 1, 'from');
        const frames = number(action.frames, 1, length - from, 'frames');
        const start = number(action.in, 0, file.duration, 'in');
        if (frames > Math.round((file.duration - start) * edit.fps)) throw new InvalidSuggestion('Insert ends after footage.');
        const item: Visual = {kind, src:file.src, from, frames, in:start};
        try {edit = updateClip(edit, id, clip => placeVisual(clip,item));}
        catch {throw new InvalidSuggestion('Invalid or overlapping insert.');}
        changes.push('Add a silent ' + (kind === 'screen' ? 'screen insert' : 'cutaway') + ' to ' + clipName(id));
        target ??= {kind:'clip',id};
        break;
      }
      case 'matchReference': {
        allowedKeys(action, ['op', 'parts']);
        if (!reference?.shots.length) throw new InvalidSuggestion('Choose a style reference.');
        const next = matchReference(edit, reference, action.parts, match, media);
        const affected = next.clips.filter((clip, i) => clip !== edit.clips[i]);
        const texts = next.texts.filter((item, i) => item !== edit.texts[i]);
        for (const clip of affected) {
          if (clip.transition) checkTransition(clip.transition);
          checkClip(clip, Math.max(clip.out, durations.get(clip.src) ?? 0));
        }
        for (const item of texts) checkAppearance(item);
        const trimmed = next.clips.filter((clip, i) => clip.out !== edit.clips[i].out).length;
        if (affected.length) target ??= {kind:'clip', id:affected[0].id};
        else if (texts.length) target ??= {kind:'text', id:texts[0].id};
        if (next.style !== edit.style) changes.push('Reference text style · ' + next.style);
        if (texts.length) changes.push('Match ' + texts.length + (texts.length === 1 ? ' text' : ' texts') + ' to the reference');
        if (affected.length) changes.push('Match ' + affected.length + (affected.length === 1 ? ' shot' : ' shots') +
          ' to the reference' + (trimmed ? ' · shorten ' + trimmed : ''));
        edit = next;
        break;
      }
      case 'copyStyle': {
        allowedKeys(action, ['op', 'kind', 'from', 'to', 'parts']);
        const {kind, to, parts} = action;
        const from = requiredId(action.from);
        if (kind !== 'clip' && kind !== 'text') throw new InvalidSuggestion('Choose a shot or text to copy.');
        let ids: Set<string> | undefined;
        if (to !== 'all') {
          if (!Array.isArray(to) || !to.length) throw new InvalidSuggestion('Choose style destinations.');
          ids = new Set(to.map(requiredId));
          if (ids.size !== to.length) throw new InvalidSuggestion('Choose distinct destinations.');
        }
        let count = 0;
        const changed = (id: string): void => {
          target ??= {kind, id};
          count++;
        };
        if (kind === 'clip') {
          const match = shotMatcher(clipById(from), parts);
          const clips = edit.clips.map((clip, index) => {
            if (ids && !ids.delete(clip.id)) return clip;
            if (clip.id === from) return clip;
            const next = match(clip, index);
            if (next !== clip) {
              if (next.transition) checkTransition(next.transition);
              changed(clip.id);
            }
            return next;
          });
          if (count) edit = {...edit, clips};
        } else {
          const source = edit.texts.find(item => item.id === from);
          if (!source) throw new InvalidSuggestion('Choose an existing text to copy.');
          const match = textMatcher(textStyle(source), parts);
          const texts = edit.texts.map(item => {
            if (item.kind !== source.kind || (ids ? !ids.delete(item.id) : item.hidden) || item.id === from) return item;
            const next = match(item);
            if (next !== item) {
              checkAppearance(next);
              changed(item.id);
            }
            return next;
          });
          if (count) edit = {...edit, texts};
        }
        if (ids?.size) throw new InvalidSuggestion('Copy style only between existing items of the same kind.');
        const detail = Array.isArray(parts) ? parts.join(', ') : 'style';
        if (count) changes.push('Match ' + detail + ' on ' + count + (kind === 'clip' ? ' shot' : ' text') + (count === 1 ? '' : 's'));
        break;
      }
      case 'clip': {
        allowedKeys(action, ['op', 'id', 'set']);
        const fields = {...object(action.set)};
        allowedKeys(fields, CLIP_KEYS);
        const old = clipById(id);
        if (fields.fit === (old.fit ?? 'fill')) {
          delete fields.fit;
          if (!Object.keys(fields).length) break;
        }
        if (fields.transition != null) checkTransition(fields.transition);
        // Asked for on every shot, the first has nothing to come in over.
        if ('transition' in fields && old === edit.clips[0]) {
          delete fields.transition;
          if (!Object.keys(fields).length) break;
        }
        const next: Clip = {...old, ...fields};
        if ('effects' in fields) {
          next.effects = fields.effects === null ? undefined : checkEffects(fields.effects);
          if (!next.effects) delete next.effects;
        }
        if (fields.backdrop === null) delete next.backdrop;
        else if ('backdrop' in fields) checkBackdrop(fields.backdrop);
        const changed = next.transition ? next : withoutTransition(next);
        checkClip(changed, Math.max(old.out, durations.get(old.src) ?? 0));
        // The whole list is sent to change one box: a box sent back as it was isn't new. A hand-written
        // edit can hold anything here, and sending a list repairs it.
        const saved = Array.isArray(old.blur) ? old.blur : [];
        // One that only changed keeps its times on other recordings: it is still in the same place of the list.
        const was = (i: number): Box['was'] => saved.length === changed.blur?.length ? saved[i]?.was : undefined;
        if ('blur' in fields) {
          changed.blur = changed.blur?.map((box, i) => saved.find(b => isDeepStrictEqual(shown(b), shown(box)))
            ?? addBox(was(i) && !box.was ? {...box, was: was(i)} : box));
        }
        if (hasPartialMask(changed)) lockedFraming.add(id);
        if ((old.fit ?? 'fill') !== (changed.fit ?? 'fill')) {
          if (lockedFraming.has(id)) {
            throw new InvalidSuggestion('Changing the framing could expose footage under a partial privacy mask.');
          }
          automatic = false;
        }
        // Changing which frames a mask covers requires the creator to check it.
        if ('blur' in fields || (old.blur?.length && ['in', 'out', 'speed', 'zoom'].some(key => key in fields))) automatic = false;
        edit = updateClip(edit, id, () => changed);
        target ??= {kind: 'clip', id};
        changes.push('Change ' + clipName(id) + ' · ' + describe(fields));
        break;
      }
      case 'draw': {
        allowedKeys(action, ['op', 'id', 'first', 'count', 'design']);
        const item = edit.texts.find(t => t.id === id);
        if (item?.kind !== 'caption') throw new InvalidSuggestion('Choose an existing caption for the drawing.');
        if (proposedDrawings.some(drawing => drawing.copies.has(id))) throw new InvalidSuggestion('Use one drawing per caption. Combine strokes as layers.');
        const first = number(action.first, 0, 1023, 'first');
        const count = number(action.count, 1, MAX_ANCHOR_WORDS, 'count');
        const originalMotion = bindMotion(item, action.design, {first, count, fps: edit.fps});
        edit = patchText(edit, id, {originalMotion});
        proposedDrawings.push({id, copies: new Set([id])});
        const phrase = captionWords(item.text).slice(first, first + count).map(w => w.word).join(' ');
        changes.push((item.originalMotion ? 'Refine drawing on ' : 'Draw on ') + '“' + short(phrase, 48) + '”');
        break;
      }
      case 'text':
      case 'addText': {
        allowedKeys(action, ['op', 'id', 'set']);
        const fields = {...object(action.set)};
        allowedKeys(fields, op === 'text' ? TEXT_KEYS : [...TEXT_KEYS, 'kind']);
        const old = edit.texts.find(t => t.id === id);
        if (op === 'text' && !old) throw new InvalidSuggestion('No such text: ' + id);
        if (op === 'addText' && fields.kind === 'drawing') throw new InvalidSuggestion('Use Draw to create a freehand drawing.');
        if (op === 'addText') newId(id);
        // Asked for on every text, a popup keeps the one way it has.
        if ((old ?? fields).kind === 'popup' && MOTION_KEYS.some(key => key in fields)) {
          for (const key of MOTION_KEYS) delete fields[key];
          if (!Object.keys(fields).length) break;
        }
        // A picture is one of the project's, and only has a width: a size asked for is one of that.
        if ((old ?? fields).kind === 'picture') {
          if ('scale' in fields) {
            fields.w ??= fields.scale === null ? null : Math.min(1, (old?.w ?? PICTURE.w) * number(fields.scale, 0.05, 20, 'scale'));
            delete fields.scale;
          }
          const src = fields.src === undefined ? old?.src : string(fields.src, 'picture');
          const file = [...pictures, ...edit.texts].find(one => one.src === src);
          if (!file) throw new InvalidSuggestion('No such picture: ' + String(src).slice(0, 80));
          if (src !== old?.src) Object.assign(fields, {src, ratio: file.ratio, credit: file.credit, whole: file.whole});
          fields.text ??= old?.text ?? '';
        } else if ('src' in fields || 'edge' in fields) throw new InvalidSuggestion('Only a picture has a file and a border.');
        if (fields.card !== undefined && (old ?? fields).kind !== 'card') throw new InvalidSuggestion('Only a card has a design.');
        if ((old ?? fields).kind === 'card') fields.text ??= old?.text ?? '';
        const item = {...old, ...fields, id} as TextItem;
        // Apply defaults before interpreting explicit clears and any later operations.
        const asked = old ? item : styleNewText(item, edit.preset, edit);
        for (const key of LOOK_KEYS) if (fields[key] === null) delete asked[key];
        for (const key of ['clip', 'behind', 'edge', 'turn', 'fill', ...MOTION_KEYS] as const) {
          if (fields[key] === null || fields[key] === false) delete asked[key];
        }
        checkText(asked, edit);
        const next = 'x' in fields ? offMargin(asked) : asked;
        if (old && ('hidden' in fields || 'clip' in fields || (partsOf(next).includes('text') && !next.text.trim()))) automatic = false;
        edit = {...edit, texts: old ? edit.texts.map(t => t === old ? orderText(next) : t) : [...edit.texts, next]};
        target ??= {kind: 'text', id};
        const {text: _text, kind: _kind, src: _src, ratio: _ratio, credit: _credit, whole: _whole, ...rest} = fields;
        const details = describe(rest);
        changes.push((old ? 'Change ' : 'Add ') + words(next) + (details ? ' · ' + details : ''));
        break;
      }
      case 'sound':
      case 'addSound': {
        allowedKeys(action, ['op', 'id', 'set']);
        allowedKeys(object(action.set), SOUND_KEYS);
        const {src, ...fields} = object(action.set);
        const old = findSound(edit, id);
        if (op === 'sound' && !old) throw new InvalidSuggestion('No such sound: ' + id);
        if (op === 'addSound') newId(id);
        // Another sound in its place plays whole: the trim was made for the old one.
        const file = !old || (src !== undefined && src !== old.src) ? {name: undefined, duration: undefined, in: undefined, dur: undefined, ...soundFile(src, edit)} : {};
        const next = orderSound({...old, ...file, ...fields, clip: 'clip' in fields ? fields.clip ?? undefined : old?.clip, id} as Sound);
        checkSound(next, edit);
        if (old && 'clip' in fields) automatic = false;
        const sounds = edit.sounds ?? [];
        edit = {...edit, sounds: old ? sounds.map(sound => sound === old ? next : sound) : [...sounds, next]};
        target ??= {kind: 'sound', id};
        const details = [old && next.src !== old.src ? 'now ' + soundName(next) : '', describe(fields)].filter(Boolean).join(', ');
        changes.push((old ? 'Change sound ' : 'Add sound ') + soundName(old ?? next) + (details ? ' · ' + details : ''));
        break;
      }
      case 'comment':
      case 'addComment': {
        allowedKeys(action, ['op', 'id', 'set']);
        const fields = object(action.set);
        if (op === 'comment') {
          allowedKeys(fields, ['done']);
          const old = findComment(edit, id);
          if (!old) throw new InvalidSuggestion('No such comment: ' + id);
          if (typeof fields.done !== 'boolean') throw new InvalidSuggestion('Invalid done');
          if (!!old.done === fields.done) break;
          edit = patchComment(edit, id, {done: fields.done || undefined});
          changes.push((fields.done ? 'Resolve' : 'Reopen') + ' comment “' + short(commentName(old), 60) + '”');
          break;
        }
        allowedKeys(fields, ['text', 'clip', 'start', 'x', 'y']);
        const text = string(fields.text, 'comment').trim();
        if (!text) throw new InvalidSuggestion('A comment needs words.');
        const clip = fields.clip == null ? undefined : clipById(requiredId(fields.clip)).id;
        const start = fields.start === undefined ? undefined : number(fields.start, 0, 1e5, 'start');
        const place = fields.x === undefined && fields.y === undefined ? {} : {x: number(fields.x, 0, 1, 'x'), y: number(fields.y, 0, 1, 'y')};
        const comment: Comment = orderComment({id: newId(id), text, clip, start, ...place});
        edit = {...edit, comments: [...(edit.comments ?? []), comment]};
        changes.push('Add comment “' + short(commentName(comment), 60) + '”');
        break;
      }
      case 'addClip': {
        allowedKeys(action, ['op', 'id', 'src', 'in', 'out']);
        const src = string(action.src, 'source');
        const len = durations.get(src);
        if (!len) throw new InvalidSuggestion('The source is not in this project.');
        const clip = {id: newId(id), src, in: number(action.in, 0, len, 'start'), out: number(action.out, 0, len, 'end')};
        checkClip(clip, len);
        edit = {...edit, clips: [...edit.clips, match && !match.parts.includes('shots') ? clip : styleNewClip(clip, edit.preset)]};
        changes.push('Add ' + path.parse(src).name + ' · ' + seconds(clip.in) + '–' + seconds(clip.out) + ' s');
        break;
      }
      case 'order': {
        allowedKeys(action, ['op', 'ids']);
        const ids = action.ids;
        if (!Array.isArray(ids) || ids.length !== edit.clips.length || new Set(ids).size !== ids.length) {
          throw new InvalidSuggestion('Include every clip exactly once when reordering.');
        }
        const clips = ids.map(value => clipById(requiredId(value)));
        const moved = clips.filter((c, i) => edit.clips[i] !== c);
        if (moved.length) {
          target ??= {kind: 'clip', id: moved[0].id};
          changes.push('Reorder ' + moved.length + ' shots · ' + moved.slice(0, 5).map(c =>
            (edit.clips.indexOf(c) + 1) + ' → ' + (clips.indexOf(c) + 1)).join(', '));
        }
        edit = {...edit, clips};
        break;
      }
      case 'split': {
        allowedKeys(action, ['op', 'id', 'frame', 'newId']);
        const nextId = newId(requiredId(action.newId));
        const next = splitClip(edit, id, Math.round(number(action.frame, 1, 1e8, 'split frame')), nextId, t => {
          const copy = newId(nextId + '.' + t.id);
          for (const {copies} of proposedDrawings) if (copies.has(t.id)) copies.add(copy);
          return copy;
        });
        if (next === edit) throw new InvalidSuggestion('The split must be inside the clip.');
        if (lockedFraming.has(id)) lockedFraming.add(nextId);
        changes.push('Split ' + clipName(id) + ' in two');
        edit = next;
        break;
      }
      case 'deleteClip':
      case 'deleteText':
      case 'deleteSound': {
        allowedKeys(action, ['op', 'id']);
        if (op === 'deleteClip') {
          const {src} = clipById(id);
          changes.push('Remove ' + clipName(id) + ' · ' + path.parse(src).name);
          edit = deleteClip(edit, id);
        } else if (op === 'deleteSound') {
          const old = findSound(edit, id);
          if (!old) throw new InvalidSuggestion('No such sound: ' + id);
          changes.push('Remove sound ' + soundName(old));
          edit = removeSound(edit, id);
        } else {
          const old = edit.texts.find(t => t.id === id);
          if (!old) throw new InvalidSuggestion('No such text: ' + id);
          changes.push('Remove ' + words(old));
          edit = removeText(edit, id);
        }
        break;
      }
      case 'style':
        allowedKeys(action, ['op', 'style']);
        choice(action.style, STYLE_NAMES, 'style');
        edit = {...edit, style: action.style as EditDoc['style']};
        changes.push('Text style · ' + action.style);
        break;
      default:
        throw new InvalidSuggestion('Unsupported operation: ' + String(op));
    }
  }
  // A browser draft starts with a sample biography and end card. Neither
  // belongs in the creator's first cut. Keep any card they or the model edited.
  if (edit.clips.length) for (const card of sampleCards) {
    if (!isDeepStrictEqual(edit.texts.find(item => item.id === card.id), card)) continue;
    edit = removeText(edit, card.id);
    changes.push(card.kind === 'title' ? 'Remove sample title' : 'Remove sample end card');
  }
  if (match?.keepCuts && !keepsCuts(before, edit, media[0])) {
    throw new InvalidSuggestion('This proposal changed locked footage.');
  }
  if (match) checkMatchParts(before,edit,match);
  requireLocks(before,edit);
  validate(edit);
  target = checkDrawings(edit, proposedDrawings) ?? target;
  const normalized = normalizeEdit(edit);
  if (normalized.warnings.length) throw new InvalidSuggestion(normalized.warnings.join(' '));
  const existing = new Set(checkEdit(before).map(w => w.msg));
  const problems = checkEdit(edit).filter(w => !existing.has(w.msg));
  if (problems.length) throw new InvalidSuggestion(problems[0].msg);
  checkNewBlur(edit, newBoxes);
  // Evaluate the combined effect of all steps, so a large trim or retime
  // can't become automatic by being split into several smaller operations.
  if (automatic && policy === 'Hybrid' && selection?.kind === 'clip') {
    const original = before.clips.find(c => c.id === selection.id)!;
    const result = clipById(selection.id);
    const length = clipFrames(original, before.fps);
    if (Math.abs(clipFrames(result, edit.fps) - length) > Math.min(before.fps, length / 3)) automatic = false;
  }
  if (isDeepStrictEqual(JSON.parse(JSON.stringify(before)), JSON.parse(JSON.stringify(edit)))) return null;
  return {after: edit, changes, automatic, target};
}

const seconds = (value: number): string => String(Number(value.toFixed(2))).replace('-', '−');

function describeFields(fields: Fields, clipName: (id: string) => string): string {
  return Object.entries(fields).map(([key, value]) => {
    if (key === 'muted') return value ? 'mute' : 'unmute';
    if (key === 'hidden') return value ? 'hide' : 'show';
    if (key === 'blur') return 'blur boxes';
    if (key === 'fit') return value === 'fit' ? 'Fit to canvas' : 'Fill canvas';
    if (key === 'zoom') return value ? 'reframe' : 'reset the crop';
    if (key === 'transition') {
      const {type, dur} = (value ?? {}) as Partial<Transition>;
      return type ? transitionName(type).toLowerCase() + ' transition' + (dur ? ' ' + seconds(dur) + ' s' : '') : 'plain cut';
    }
    if (key === 'card') return 'as a ' + CARDS[value as CardName].name.toLowerCase();
    if (key === 'edge') return value ? EDGE_NAMES[value as PictureEdge].toLowerCase() + ' border' : 'no border';
    if (key === 'turn') return value ? 'turned ' + seconds(value as number) + '°' : 'upright';
    if (key === 'behind') return value ? 'behind the person' : 'in front of the person';
    if (key === 'backdrop') return backdropWords(readBackdrop(value));
    if (key === 'effects') return effectWords(readEffects(value)).toLowerCase() || 'no effects';
    if (key === 'enter' || key === 'exit') return motionWords(key, value as TextMotion | null);
    if (key === 'shake') return value ? 'shake' : 'no shake';
    if (key === 'clip') return value === null ? 'off its clip' : 'on ' + clipName(String(value));
    if (value === null) return 'default ' + (LABELS[key] ?? key);
    if (key === 'align') return value + ' aligned';
    if (typeof value !== 'number') return (LABELS[key] ?? key) + ' ' + (String(value).slice(0, 38) || 'none');
    if (['x', 'y', 'w', 'scale', 'volume'].includes(key)) return (LABELS[key] ?? key) + ' ' + Math.round(value * 100) + '%';
    return (LABELS[key] ?? key) + ' ' + seconds(value) + (key === 'speed' ? '×' : ' s');
  }).join(', ');
}

const LABELS: Record<string, string> = {
  in: 'from', out: 'to', start: 'starts at', dur: 'lasts', x: 'across', y: 'down', w: 'width', scale: 'size', fadeIn: 'fade in', fadeOut: 'fade out',
  sub: 'second line', bar: 'window title', fill: 'background',
};
