import type {EditDoc} from './types.ts';
import {settledFrame} from './motion.ts';
import {findSound, soundSpan} from './sounds.ts';
import {clipSpans, textSpan} from './texts.ts';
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

// Values of Claude Code's --effort. Default is the absence of one.
export const EFFORTS = [
  {id: 'low', label: 'Low'},
  {id: 'medium', label: 'Medium'},
  {id: 'high', label: 'High'},
  {id: 'xhigh', label: 'Extra high'},
] as const;
export type Effort = (typeof EFFORTS)[number]['id'];

// The most stills one message carries: of the cut, or of the clips while there is no cut yet.
export const FRAMES = {cut: 18, clips: 40};

export const ROLES = ['Director', 'Pacing', 'Type', 'Sound', 'Team review'] as const;
export type AgentRole = (typeof ROLES)[number];
export type AgentTarget = {kind: 'clip' | 'text' | 'sound'; id: string};
export type EditPolicy = 'Hybrid' | 'Review' | 'Ask';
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

// Keep markers at the in point, but jump past what a person following one couldn't see it in: the transition into a
// shot, and the first transparent frames of an animated caption.
export function focusFrame(edit: EditDoc, target: AgentTarget): number | undefined {
  if (target.kind === 'clip') {
    const span = clipSpans(edit).find(({clip}) => clip.id === target.id);
    return span && span.from + Math.min(span.len - 1, transitionFrames(edit, span.index));
  }
  if (target.kind === 'sound') return targetFrame(edit, target);
  const text = edit.texts.find(t => t.id === target.id);
  const span = text && textSpan(edit, text);
  if (!span) return undefined;
  return span.from + settledFrame(text, span.len, edit.fps);
}
