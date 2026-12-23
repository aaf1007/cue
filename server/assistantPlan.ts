import {isDeepStrictEqual} from 'node:util';
import {blurAreaProblem, blursAnyFrame} from '../shared/blur.ts';
import {checkEdit, deleteClip, normalizeEdit, patchText, removeText, splitClip} from '../shared/texts.ts';
import {FONT_NAMES, STYLE_NAMES, TEXT_KINDS, clipFrames, type Box, type Clip, type EditDoc, type MediaInfo, type TextItem} from '../shared/types.ts';
import type {AgentTarget, EditPolicy} from '../shared/assistant.ts';
import {validate} from './validate.ts';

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

function checkText(text: TextItem, edit: EditDoc): void {
  choice(text.kind, TEXT_KINDS, 'text kind');
  string(text.text, 'text');
  if (text.clip !== undefined && !edit.clips.some(c => c.id === text.clip)) throw new InvalidSuggestion('Missing text anchor.');
  for (const k of ['time', 'sub', 'bar', 'button'] as const) if (text[k] !== undefined) string(text[k], k);
  for (const k of ['x', 'y', 'w'] as const) if (text[k] !== undefined) number(text[k], k === 'w' ? 0.01 : 0, 1, k);
  for (const k of ['start', 'dur'] as const) if (text[k] !== undefined) number(text[k], k === 'dur' ? 0.001 : 0, 86400, k);
  for (const k of ['color', 'highlight'] as const) {
    if (text[k] !== undefined && !/^#[0-9a-f]{6}$/i.test(string(text[k], k))) throw new InvalidSuggestion('Invalid text color.');
  }
  if (text.scale !== undefined) number(text.scale, 0.2, 5, 'scale');
  if (text.align !== undefined) choice(text.align, ['left', 'center', 'right'], 'alignment');
  if (text.font !== undefined) choice(text.font, FONT_NAMES, 'font');
  if (text.hidden !== undefined && typeof text.hidden !== 'boolean') throw new InvalidSuggestion('Invalid text visibility.');
}

const CLIP_KEYS = ['in', 'out', 'speed', 'zoom', 'muted', 'volume', 'fadeIn', 'fadeOut', 'blur'];
const TEXT_KEYS = ['text', 'clip', 'time', 'sub', 'bar', 'button', 'start', 'dur', 'x', 'y', 'w', 'scale', 'font', 'color', 'highlight', 'align', 'hidden'];

type PlanInput = {
  before: EditDoc;
  operations: unknown;
  selection: AgentTarget | null;
  policy: EditPolicy;
  media: MediaInfo[];
};

export type EditPlan = {after: EditDoc; changes: string[]; automatic: boolean; target?: AgentTarget};

// Only Studio can apply a plan. The model supplies operations and cannot choose its own review level.
export function planEdit({before, operations, selection, policy, media}: PlanInput): EditPlan | null {
  if (policy === 'Ask' || operations == null) return null;
  if (!Array.isArray(operations) || operations.length > 250) throw new InvalidSuggestion('Invalid number of edits.');
  if (!operations.length) return null;
  let edit = before;
  let automatic = policy === 'Hybrid' && selection !== null;
  const changes: string[] = [];
  let target: AgentTarget | undefined;
  const durations = new Map(media.map(m => [m.src, m.duration]));
  const clipById = (id: string): Clip => {
    const found = edit.clips.find(c => c.id === id);
    if (!found) throw new InvalidSuggestion('No such clip: ' + id);
    return found;
  };
  const newId = (id: string): string => {
    if ([...edit.clips, ...edit.texts].some(item => item.id === id)) throw new InvalidSuggestion('Repeated id: ' + id);
    return id;
  };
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
    const id = op === 'order' || op === 'style' ? '' : requiredId(action.id);
    if ((op !== 'text' && op !== 'clip') || selection?.kind !== op || selection?.id !== id) automatic = false;
    switch (op) {
      case 'clip': {
        allowedKeys(action, ['op', 'id', 'set']);
        const fields = object(action.set);
        allowedKeys(fields, CLIP_KEYS);
        const old = clipById(id);
        const changed = {...old, ...fields};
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
        // Changing which frames a mask covers requires the creator to check it.
        if ('blur' in fields || (old.blur?.length && ['in', 'out', 'speed', 'zoom'].some(key => key in fields))) automatic = false;
        edit = {...edit, clips: edit.clips.map(c => c === old ? changed : c)};
        target ??= {kind: 'clip', id};
        changes.push('Clip ' + (edit.clips.indexOf(changed) + 1) + ' · ' + describeFields(fields));
        break;
      }
      case 'text':
      case 'addText': {
        allowedKeys(action, ['op', 'id', 'set']);
        const fields = object(action.set);
        allowedKeys(fields, op === 'text' ? TEXT_KEYS : [...TEXT_KEYS, 'kind']);
        const old = edit.texts.find(t => t.id === id);
        if (op === 'text' && !old) throw new InvalidSuggestion('No such text: ' + id);
        if (op === 'addText') newId(id);
        const next = {...old, ...fields, id} as TextItem;
        if (fields.clip === null) delete next.clip;
        checkText(next, edit);
        if ('hidden' in fields || 'clip' in fields || !next.text.trim()) automatic = false;
        edit = old ? patchText(edit, id, {...next, clip: next.clip}) : {...edit, texts: [...edit.texts, next]};
        target ??= {kind: 'text', id};
        const details = describeFields(fields, ['text', 'kind']);
        changes.push((old ? 'Edit ' : 'Add ') + next.kind + ' “' + next.text.slice(0, 48) + '”' + (details ? ' · ' + details : ''));
        break;
      }
      case 'addClip': {
        allowedKeys(action, ['op', 'id', 'src', 'in', 'out']);
        const src = string(action.src, 'source');
        const len = durations.get(src);
        if (!len) throw new InvalidSuggestion('The source is not in this project.');
        const clip = {id: newId(id), src, in: number(action.in, 0, len, 'start'), out: number(action.out, 0, len, 'end')};
        checkClip(clip, len);
        edit = {...edit, clips: [...edit.clips, clip]};
        changes.push('Add ' + src + ' · ' + clip.in + '–' + clip.out + 's');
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
        const next = splitClip(edit, id, Math.round(number(action.frame, 1, 1e8, 'split frame')), nextId, t => newId(nextId + '.' + t.id));
        if (next === edit) throw new InvalidSuggestion('The split must be inside the clip.');
        edit = next;
        changes.push('Split ' + id);
        break;
      }
      case 'deleteClip':
      case 'deleteText': {
        allowedKeys(action, ['op', 'id']);
        if (op === 'deleteClip') {
          clipById(id);
          edit = deleteClip(edit, id);
        } else {
          if (!edit.texts.some(t => t.id === id)) throw new InvalidSuggestion('No such text: ' + id);
          edit = removeText(edit, id);
        }
        changes.push('Remove ' + id);
        break;
      }
      case 'style':
        allowedKeys(action, ['op', 'style']);
        choice(action.style, STYLE_NAMES, 'style');
        edit = {...edit, style: action.style as EditDoc['style']};
        changes.push('Project style · ' + action.style);
        break;
      default:
        throw new InvalidSuggestion('Unsupported operation: ' + String(op));
    }
  }
  validate(edit);
  const normalized = normalizeEdit(edit);
  if (normalized.warnings.length) throw new InvalidSuggestion(normalized.warnings.join(' '));
  const existing = new Set(checkEdit(before).map(w => w.msg));
  const problems = checkEdit(edit).filter(w => !existing.has(w.msg));
  if (problems.length) throw new InvalidSuggestion(problems[0].msg);
  checkNewBlur(edit, newBoxes);
  // Evaluate the combined effect of all steps, so a large trim or retime
  // can't become automatic by being split into several smaller operations.
  if (automatic && selection?.kind === 'clip') {
    const original = before.clips.find(c => c.id === selection.id)!;
    const result = clipById(selection.id);
    const length = clipFrames(original, before.fps);
    if (Math.abs(clipFrames(result, edit.fps) - length) > Math.min(before.fps, length / 3)) automatic = false;
  }
  if (isDeepStrictEqual(JSON.parse(JSON.stringify(before)), JSON.parse(JSON.stringify(edit)))) return null;
  return {after: edit, changes, automatic, target};
}

function describeFields(fields: Fields, omit: string[] = []): string {
  return Object.entries(fields).filter(([key]) => !omit.includes(key)).map(([key, value]) => {
    if (key === 'muted') return value ? 'mute' : 'unmute';
    if (key === 'blur') return 'privacy masks';
    if (key === 'zoom') return value ? 'reframe' : 'reset crop';
    if (key === 'clip' && value === null) return 'detach from shot';
    if (typeof value !== 'number') return key + ' ' + String(value).slice(0, 38);
    if (['x', 'y', 'w', 'scale', 'volume'].includes(key)) return key + ' ' + Math.round(value * 100) + '%';
    return key + ' ' + Number(value.toFixed(3)) + (key === 'speed' ? '×' : 's');
  }).join(', ');
}
