import type {SkillSelection, SkillUse} from './skillRouting.ts';
import type {FootageEvidence} from './footageEvidence.ts';
import type {Direction} from './direction.ts';
import type {MotionBrief, MotionProposal} from './motionBrief.ts';
import type {AgentReply, AgentTarget, EditPolicy, Effort, ModelId} from './assistant.ts';
import type {MatchChoices, MatchSummary} from './referenceMatch.ts';

// The renderer syncs both settings on startup and on every change. Each
// request must still opt in separately through DesktopRequest.sharing.
export type DesktopSharing = {allowFrames: boolean; allowTranscript: boolean};
// Older chat requests opt in to the quick sample with true. A larger
// selection always needs its own choice. Motion briefs list exact indices.
export type DesktopReference = {kind:'cut'; id:string} | {kind:'file'; id:string; frames:boolean|'detail'};

export type DesktopRequest = {
  project: string; // The active video ID, as in edit and turn storage.
  conversation: string;
  turn: string;
  message: string;
  base: string;
  selection: AgentTarget | null;
  model: ModelId;
  effort?: Effort;
  skills?: SkillSelection;
  policy: EditPolicy;
  reviewOpening?: true;
  history: {role: 'user' | 'assistant'; text: string}[];
  sharing: {frames: boolean; transcript: boolean; details: boolean; notes: boolean; history: boolean};
  guidance?: string;
  reference?: DesktopReference;
  match?: MatchChoices;
  motion?: MotionBrief;
  motionPreview?: string;
  // Only when the creator explicitly quotes or accepts the last reply.
  motionSuggestion?: string;
  referenceShot?: number; // One-based focus for a read-only storyboard question.
  direction?: Direction;
  // Resolve an unaccepted draft from this conversation. Never upload a client-supplied cut.
  revise?: {turn:string; shot?:string; holds?:string[]; opening?:'B'; teaserShot?:number};
  sceneLabels?: boolean; // One request only, independent of permission to share images.
  range?: {from: number; to: number}; // Timeline frames, to exclusive.
};

export function sharesFrames({sharing, reference}: Pick<DesktopRequest, 'sharing' | 'reference'>): boolean {
  return sharing.frames || (reference?.kind === 'file' && !!reference.frames);
}

// Continuations can only repeat ordinary exchanges already seen by this model.
// Any additional material requires the separate, explicit history permissions.
export const recentTurnLimit = 3;
export function plainExchange(request: Pick<DesktopRequest, 'sharing' | 'range' | 'reference' | 'sceneLabels'>): boolean {
  const {sharing, range, reference} = request;
  return !request.sceneLabels && sharing.details && !sharing.frames && !sharing.transcript && !sharing.notes && !reference && !range;
}

export type FootageCoverage = {
  unavailable: number;
  protected: number;
  takes: {alias: string; evidence: FootageEvidence}[];
};

export type RequestPreview = {
  skills?: SkillUse[];
  effort?: Effort;
  coverage?: FootageCoverage; // For local review only. The outgoing prompt is separate.
  id: string;
  prompt: string;
  sourceCount?: number; // Aliases in the reviewed clip list, after privacy and reference filtering.
  frames: {description: string; url: string; reference?: true; cells?: number}[];
  analysis?: MatchSummary;
  playback?: {sourceRevision:string; lengths:number[]; referenceFps?:number};
  omitted?: {kind: string; reason: string}[];
  model: ModelId;
  expiresAt: number;
};

export type DirectionNotes = {question?:string; assumptions:string[]; teaserShot?:number};

export type HookFinding = {frame:number; alternative:string; tokens?:number};
// A stale answer stays in its chat, without a target or actionable suggestion.
export type DesktopReply = AgentReply & {hook?:HookFinding; localCue?:string; directionNotes?: DirectionNotes; regenerate?: string; recentTurns?: number; motion?: MotionProposal};
