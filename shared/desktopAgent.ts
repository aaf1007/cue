import type {AgentReply, AgentTarget, EditPolicy, ModelId} from './assistant.ts';

// The renderer syncs both settings on startup and on every change. Each
// request must still opt in separately through DesktopRequest.sharing.
export type DesktopSharing = {allowFrames: boolean; allowTranscript: boolean};

export type DesktopRequest = {
  project: string; // The active video ID, as in edit and turn storage.
  conversation: string;
  turn: string;
  message: string;
  base: string;
  selection: AgentTarget | null;
  model: ModelId;
  policy: EditPolicy;
  history: {role: 'user' | 'assistant'; text: string}[];
  sharing: {frames: boolean; transcript: boolean; details: boolean; notes: boolean; history: boolean};
  guidance?: string;
  range?: {from: number; to: number}; // Timeline frames, to exclusive.
};

export type RequestPreview = {
  id: string;
  prompt: string;
  frames: {description: string; url: string}[];
  omitted?: {kind: string; reason: string}[];
  model: ModelId;
  expiresAt: number;
};

// A stale answer stays in its chat, without a target or actionable suggestion.
export type DesktopReply = AgentReply & {regenerate?: string};
