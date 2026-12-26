import {MODELS, targetFrame, type AgentTarget, type Suggestion} from '../../shared/assistant.ts';
import {canon, reviewMoments, type ReviewMoment} from '../../shared/comparison.ts';
import type {DesktopReply, DesktopRequest, RequestPreview} from '../../shared/desktopAgent.ts';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import {sourcePrivacyProblem, sourceRulesForEdit, type SourceRule} from '../../shared/sourcePrivacy.ts';
import {clipAtFrame, clipsTotal, type Span} from '../../shared/timing.ts';
import type {EditDoc} from '../../shared/types.ts';

export type Sharing = DesktopRequest['sharing'];
export const noSharing: Sharing = {details:false, transcript:false, frames:false, notes:false, history:false};
type Scope = Pick<DesktopRequest, 'project' | 'conversation' | 'turn' | 'base' | 'range' | 'selection'>;
export type Turn = Scope & Pick<DesktopRequest, 'message' | 'model'> & {
  date: number;
  answer: string;
  regenerate?: string;
  target?: AgentTarget;
  plan?: Pick<Suggestion, 'title' | 'summary' | 'changes'>;
  status?: 'proposed' | 'dismissed' | 'applied' | 'undone';
};
export type Chat = {id: string; draft: string; turns: Turn[]};
type VideoChats = {chats: Chat[]; warning?: string};

const emptyChat = (draft = ''): Chat => ({id:crypto.randomUUID(), draft, turns:[]});
type Store = Pick<Storage, 'getItem' | 'setItem'>;
const key = (video: string): string => 'cue.chats.' + encodeURIComponent(video);
const validTarget = (target?: AgentTarget | null): boolean => !target ||
  typeof target.id === 'string' && ['clip', 'sound', 'text'].includes(target.kind);

function validChats(video: string, chats: Chat[]): boolean {
  return Array.isArray(chats) && chats.length > 0 && new Set(chats.map(chat => chat?.id)).size === chats.length &&
    chats.every(chat => typeof chat?.id === 'string' && typeof chat.draft === 'string' &&
      Array.isArray(chat.turns) && chat.turns.every((turn: Turn) =>
        turn?.project === video && turn.conversation === chat.id && typeof turn.turn === 'string' &&
        typeof turn.base === 'string' && Number.isFinite(turn.date) && Number.isFinite(new Date(turn.date).getTime()) &&
        MODELS.some(model => model.id === turn.model) &&
        typeof turn.message === 'string' && typeof turn.answer === 'string' && validTarget(turn.selection) && validTarget(turn.target) &&
        (turn.regenerate === undefined || typeof turn.regenerate === 'string' && !turn.target && !turn.plan && !turn.status) &&
        (!turn.plan || typeof turn.plan.title === 'string' && Array.isArray(turn.plan.changes) &&
          turn.plan.changes.every(change => typeof change === 'string') &&
          (turn.plan.summary === undefined || typeof turn.plan.summary === 'string'))));
}

// The first chat is the open one. A delayed reply updates its own chat in place
// in this ordering, including if another video has since become active.
export class ChatBook {
  private readonly storage: Store;
  private readonly videos = new Map<string, VideoChats>();
  private readonly unreadable = new Set<string>();
  private readonly listeners = new Set<() => void>();
  constructor(storage: Store = {
    getItem: key => localStorage.getItem(key),
    setItem: (key, text) => localStorage.setItem(key, text),
  }) { this.storage = storage; }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  forVideo(video: DesktopVideo): VideoChats {
    const existing = this.videos.get(video.id);
    if (existing) return existing;
    let result: VideoChats;
    try {
      const text = this.storage.getItem(key(video.id));
      const chats: Chat[] = text === null ? [emptyChat(video.brief)] : JSON.parse(text);
      if (!validChats(video.id, chats)) throw new Error('Invalid chat history');
      result = text === null ? this.persist(video.id, chats) : {chats};
    } catch {
      this.unreadable.add(video.id);
      result = {chats:[emptyChat()], warning:'Couldn’t open saved chats. New messages are only available in this window.'};
    }
    this.videos.set(video.id, result);
    return result;
  }

  private persist(video: string, chats: Chat[]): VideoChats {
    let warning: string | undefined;
    if (this.unreadable.has(video)) warning = this.videos.get(video)?.warning;
    else {
      try { this.storage.setItem(key(video), JSON.stringify(chats)); }
      catch { warning = 'Couldn’t save chats. Keep this window open and free up storage.'; }
    }
    return {chats, warning};
  }

  private save(video: string, chats: Chat[]): void {
    this.videos.set(video, this.persist(video, chats));
    for (const listener of this.listeners) listener();
  }

  change(video: string, id: string, changes: Partial<Pick<Chat, 'draft' | 'turns'>>): void {
    const {chats} = this.videos.get(video)!;
    this.save(video, chats.map(chat => chat.id === id ? {...chat, ...changes} : chat));
  }

  open(video: string, id?: string): void {
    const {chats} = this.videos.get(video)!;
    const next = id === undefined ? emptyChat() : chats.find(chat => chat.id === id);
    if (next) this.save(video, [next, ...chats.filter(chat => chat !== next)]);
  }

  receive(request: DesktopRequest, reply: DesktopReply): Turn {
    const {project, conversation, turn, base, range, selection, model, message} = request;
    const chat = this.videos.get(project)!.chats.find(chat => chat.id === conversation)!;
    const item: Turn = {project, conversation, turn, base, range, selection, model, message, date:Date.now(), answer:reply.text};
    if (reply.regenerate !== undefined) item.regenerate = reply.regenerate;
    else if (matchesRequest(request, reply.suggestion)) {
      const {title, summary, changes, target} = reply.suggestion;
      item.plan = {title, summary, changes};
      item.target = target ?? reply.target;
      item.status = 'proposed';
    } else if (!reply.suggestion) item.target = reply.target;
    this.change(project, conversation, {draft:chat.draft === message ? '' : chat.draft, turns:[...chat.turns, item]});
    return item;
  }

  mark(item: Turn, status: Turn['status'], applied?: Pick<Turn, 'base' | 'selection' | 'range' | 'target'>): void {
    const chat = this.videos.get(item.project)!.chats.find(chat => chat.id === item.conversation)!;
    this.change(item.project, item.conversation, {turns:chat.turns.map(turn => turn.turn === item.turn ? {...turn, status, ...applied} : turn)});
  }

  cancel(request: DesktopRequest): void {
    const chat = this.videos.get(request.project)?.chats.find(chat => chat.id === request.conversation);
    if (!chat) return;
    // Stop can arrive after the answer, while the editor is checking an automatic edit.
    const turns = chat.turns.map(item => item.turn === request.turn && item.status === 'proposed'
      ? {...item, status:'dismissed' as const, target:undefined} : item);
    this.change(request.project, chat.id, {draft:chat.draft || request.message, turns});
  }
}

export type ChatInput = Pick<DesktopRequest, 'model' | 'policy' | 'selection' | 'range' | 'base' | 'sharing' | 'guidance'> & {
  video: DesktopVideo; chat: Chat; allowFrames: boolean; allowTranscript: boolean;
};

export function allowedSharing(input: ChatInput, choices: Sharing): Sharing {
  const frames = input.allowFrames && choices.frames;
  const transcript = input.allowTranscript && choices.transcript;
  const notes = !input.range && choices.details && transcript && choices.notes;
  const history = notes && frames && choices.history && input.chat.turns.length > 0;
  return {details:choices.details, frames, transcript, notes, history};
}

export function chatRequest(input: ChatInput): DesktopRequest {
  const {video, chat, model, policy, selection, range, base, guidance} = input;
  const sharing = allowedSharing(input, input.sharing);
  const history: DesktopRequest['history'] = sharing.history ? chat.turns.slice(-50).flatMap(item => [
    {role:'user' as const, text:item.message}, {role:'assistant' as const, text:item.answer},
  ]) : [];
  return {project:video.id, conversation:chat.id, turn:crypto.randomUUID(), message:chat.draft,
    model, policy, selection, range, base, history, sharing, guidance:sharing.notes ? guidance : undefined};
}

export class ChatError extends Error {}
export class MaskConflict extends ChatError {}

export function checkPreview(request: DesktopRequest, preview: RequestPreview): void {
  if (!Number.isFinite(preview.expiresAt) || Date.now() >= preview.expiresAt) {
    throw new ChatError('This preview expired. Review your request again.');
  }
  const {omitted} = preview;
  const invalidOmissions = omitted !== undefined && (!Array.isArray(omitted) || omitted.some(item =>
    typeof item?.kind !== 'string' || !item.kind.trim() || typeof item.reason !== 'string' || !item.reason.trim()));
  if (request.model !== preview.model || !preview.id || !preview.prompt || invalidOmissions ||
    (!request.sharing.frames && preview.frames.length) || preview.frames.some(frame => !/^data:image\/jpeg;base64,[\w+/]+=*$/.test(frame.url))) {
    throw new ChatError('Couldn’t verify the outgoing request. Nothing was sent.');
  }
}

function matchesRequest(request: DesktopRequest, plan?: Suggestion): plan is Suggestion {
  return !!plan && request.policy !== 'Ask' && plan.project === request.project && plan.turn === request.turn;
}

export function mayApplySmall(request: DesktopRequest, reply: DesktopReply): boolean {
  const plan = reply.suggestion;
  return reply.regenerate === undefined && request.policy === 'Hybrid' && !!request.selection && matchesRequest(request, plan) &&
    plan.automatic === true && canon(request.selection) === canon(plan.target);
}

// A split can add earlier shot changes while leaving the drawing on a later copy.
export function initialReviewMoment(moments: ReviewMoment[], target?: AgentTarget): ReviewMoment | undefined {
  const selected = target?.kind === 'text' && moments.find(moment => moment.drawingId === target.id);
  return selected || moments.find(moment => moment.drawingId) || moments[0];
}

// Player bounds are inclusive and require at least two frames on this side of the comparison.
export function reviewLoop(range: Span | undefined, duration: number): {inFrame: number; outFrame: number} | undefined {
  if (!range) return;
  const outFrame = Math.min(range.from + range.len, duration) - 1;
  if (outFrame <= range.from) return;
  return {inFrame: range.from, outFrame};
}

// First cuts and splits can have no provider focus. Prefer a proposed drawing,
// otherwise cue the shot that now occupies the first changed moment.
export function appliedTarget(before: EditDoc, after: EditDoc, target?: AgentTarget): AgentTarget | undefined {
  if (target && targetFrame(after, target) != null) return target;
  const moment = initialReviewMoment(reviewMoments(before, after));
  if (!moment || !after.clips.length) return;
  if (moment.drawingId) return {kind:'text', id:moment.drawingId};
  const shot = clipAtFrame(after, Math.min(moment.frame, clipsTotal(after) - 1));
  if (shot) return {kind:'clip', id:shot.clip.id};
}

type CutScope = Omit<Scope, 'turn'>;

export function sameCut(request: CutScope, live: CutScope): boolean {
  return request.project === live.project && request.conversation === live.conversation && request.base === live.base &&
    canon(request.selection) === canon(live.selection) && canon(request.range) === canon(live.range);
}

type Review = CutScope & {
  request: Scope;
  before: EditDoc; after: EditDoc | null; edit: EditDoc; disk: EditDoc; hash: string; sources: string[];
  localRules?: readonly SourceRule[]; savedRules?: readonly SourceRule[];
};

export function checkReview(review: Review): EditDoc {
  const {request, project, conversation, base, before, after, edit, disk, hash, sources, localRules, savedRules} = review;
  if (request.project !== project || request.conversation !== conversation || request.base !== base ||
    base !== hash || canon(before) !== canon(edit) || canon(before) !== canon(disk)) {
    throw new ChatError('The cut changed. Your edits are safe. Ask again using the current cut.');
  }
  if (!sameCut(request, review)) {
    throw new ChatError('Your selection changed. Restore it or ask again with the new selection.');
  }
  if (!after || !Array.isArray(savedRules) || !Array.isArray(localRules)) throw new ChatError('Couldn’t verify this comparison. Reopen the video and try again.');
  if ([...before.clips, ...after.clips].some(clip => !sources.includes(clip.src))) throw new ChatError('Relink missing footage before comparing cuts.');
  // A protection on either version applies to the other side of the comparison too.
  const rules = [...localRules, ...savedRules, ...sourceRulesForEdit(before), ...sourceRulesForEdit(after)];
  for (const [side, cut] of [['Current', before], ['Proposed', after]] as const) {
    const problem = sourcePrivacyProblem(cut, rules);
    if (problem) throw new MaskConflict(side + ' cut · ' + problem + ' Open the timeline to adjust the mask or remove the range locally.');
  }
  return after;
}
