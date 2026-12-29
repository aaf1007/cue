import {drawingProgress, strokeAt} from '../remotion/textMotion.ts';
import {clipSpeed, timelineFrames, type EditDoc, type TextItem} from './types.ts';
import {settledFrame} from './motion.ts';
import {MAX_MOTION_SECONDS} from './motionDesign.ts';
import type {ResolvedMotion} from './originalMotion.ts';
import {findSound, soundSpan} from './sounds.ts';
import {clipSpans, heldTexts, motionPlan, textSpan, textWindow} from './texts.ts';
import {clipAtFrame, clipsTotal, type Span} from './timing.ts';
import {transitionFrames} from './transitions.ts';

// The first model is the default for a new browser.
export const MODELS = [
  {id: 'claude-opus-5-5', label: 'Opus 5.5', provider: 'Claude'},
  {id: 'claude-opus-5-6', label: 'Opus 5.6', provider: 'Claude'},
  {id: 'claude-haiku-5-5', label: 'Haiku 5.5', provider: 'Claude'},
  {id: 'gpt-6-luna', label: 'GPT-6 Luna', provider: 'Codex'},
  {id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', provider: 'Codex'},
] as const;
export type StudioModel = (typeof MODELS)[number];
export type ModelId = StudioModel['id'];

// Shared CLI effort levels. Leave --effort out for the provider default.
export const EFFORTS = [
  {id: 'low', label: 'Low'},
  {id: 'medium', label: 'Medium'},
  {id: 'high', label: 'High'},
  {id: 'xhigh', label: 'Extra high'},
] as const;
export type Effort = (typeof EFFORTS)[number]['id'];
export const effortName = (level:Effort):string => EFFORTS.find(option=>option.id===level)!.label;

// The most stills one message carries: of the cut, or of the clips while there is no cut yet.
export const FRAMES = {cut: 18, clips: 40};

export const ROLES = ['Director', 'Pacing', 'Type', 'Sound', 'Team review'] as const;
export type AgentRole = (typeof ROLES)[number];
export type AgentTarget = {kind: 'clip' | 'text' | 'sound'; id: string};
// Current clients send Edit. Keep accepting the narrower permissions on older
// requests and saved turns without upgrading them to automatic edits.
export type EditPolicy = 'Edit' | 'Hybrid' | 'Review' | 'Ask';
export type ChatOptions = {
  model: ModelId;
  effort?: Effort;
  role: AgentRole;
  policy: EditPolicy;
  selection: AgentTarget | null;
  base?: string;
  frames?: boolean;
  history: {role: 'user' | 'assistant'; text: string}[];
};
export type Suggestion = {
  turn: string;
  project: string;
  title: string;
  changes: string[];
  automatic: boolean;
  target?: AgentTarget;
  summary?: string;
  posters?: {src: string; at: number}[];
};
export type AgentReply = {
  type: 'studio_reply';
  role: AgentRole;
  text: string;
  target?: AgentTarget;
  suggestion?: Suggestion;
};

export function targetFrame(edit: EditDoc, target: AgentTarget): number | undefined {
  if (target.kind === 'clip') return clipSpans(edit).find(({clip}) => clip.id === target.id)?.from;
  if (target.kind === 'sound') {
    const sound = findSound(edit, target.id);
    const from = sound && soundSpan(edit, sound)?.from;
    return from === undefined ? undefined : Math.max(0, from);
  }
  const text = edit.texts.find(t => t.id === target.id);
  return text ? textSpan(edit, text)?.from : undefined;
}

export type ShotFocus = {id: string; at?: number};

// Use the picture behind the selected item, even when it only appears for
// part of a long take or a sound starts before its own shot.
export function selectedShot(edit: EditDoc, target?: AgentTarget | null, range?: {from:number; to:number}): ShotFocus | undefined {
  if (!target) return;
  if (target.kind === 'clip') return {id:target.id};
  const text = target.kind === 'text' && edit.texts.find(t => t.id === target.id);
  const sound = target.kind === 'sound' && findSound(edit, target.id);
  const span = text ? textWindow(edit, text) : sound ? soundSpan(edit, sound) : undefined;
  if (!span) return;
  const from = Math.max(range?.from ?? 0, span.from);
  const to = Math.min(range?.to ?? clipsTotal(edit), span.from + span.len);
  if (from >= to) return;
  const drawing = text && text.originalMotion && focusFrame(edit, target);
  const frame = typeof drawing === 'number' && drawing >= from && drawing < to ? drawing : Math.floor((from + to) / 2);
  const shot = clipAtFrame(edit, frame);
  if (shot) return {id:shot.clip.id, at:shot.clip.in + shot.offset * clipSpeed(shot.clip) / edit.fps};
}

export function drawingFocus(edit: EditDoc, text: TextItem, drawing: ResolvedMotion): {frame: number; range: Span} {
  // motionPlan has already checked that this fragment intersects the caption and cut.
  const span = textSpan(edit, text)!;
  const start = span.from + drawing.from;
  const from = Math.max(0, span.from, start);
  const end = Math.min(timelineFrames(edit), span.from + span.len, start + drawing.len);
  const len = end - from;
  const middle = from + Math.floor(len / 2);
  let frame = middle;
  let best = 0;
  // TextBlock's default caption pop is transparent on its first frame unless held.
  const pops = from === span.from && !text.enter && !heldTexts(edit).has(text.id);
  // A custom stroke can be transparent even halfway through. Prefer the most
  // ink, bounding the search even for unusually high frame rates.
  const samples = Math.min(len, MAX_MOTION_SECONDS * 60);
  for (let i = 0; i < samples; i++) {
    const at = from + Math.round(i * (len - 1) / Math.max(1, samples - 1));
    if (pops && at === span.from) continue;
    const progress = drawingProgress(drawing, at - span.from);
    if (progress === null) continue;
    let ink = 0;
    for (const layer of drawing.design.layers) {
      const {draw, opacity} = strokeAt(layer, progress);
      ink += draw * opacity;
    }
    if (ink > best || (ink === best && Math.abs(at - middle) < Math.abs(frame - middle))) {
      best = ink;
      frame = at;
    }
  }
  return {frame, range: {from, len}};
}

export function settledTextFrame(edit: EditDoc, text: TextItem, span = textSpan(edit, text)): number | undefined {
  if (!span) return undefined;
  return span.from + settledFrame(text, span.len, edit.fps);
}

// Keep markers at the in point, but jump past what a person following one couldn't see it in: the transition into a
// shot, and the first transparent frames of an animated caption.
export function focusFrame(edit: EditDoc, target: AgentTarget): number | undefined {
  if (target.kind === 'clip') {
    const span = clipSpans(edit).find(({clip}) => clip.id === target.id);
    return span && span.from + Math.min(span.len - 1, transitionFrames(edit, span.index));
  }
  if (target.kind === 'sound') return targetFrame(edit, target);
  const text = edit.texts.find(t => t.id === target.id);
  if (!text) return undefined;
  const drawing = text.originalMotion && motionPlan(edit).drawings.get(text);
  return drawing ? drawingFocus(edit, text, drawing).frame : settledTextFrame(edit, text);
}
