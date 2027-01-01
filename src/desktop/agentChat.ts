import {delegation, validDirection} from '../../shared/direction.ts';
import {alternateOpening} from '../../shared/opening.ts';
import {readComment} from '../../shared/comments.ts';
import type {InstalledSkill} from '../../shared/skillLibrary.ts';
import {selectSkills, type SkillChoice, type SkillUse} from '../../shared/skillRouting.ts';
import {summarizeCoverage, type CoverageSummary} from '../../shared/coverage.ts';
import {recordingSources} from '../../shared/visuals.ts';
import {MODELS, focusFrame, targetFrame, type AgentTarget, type Suggestion} from '../../shared/assistant.ts';
import {canon, reviewMoments, type ReviewMoment} from '../../shared/comparison.ts';
import {plainExchange, recentTurnLimit, type DesktopReply, type DesktopRequest, type RequestPreview} from '../../shared/desktopAgent.ts';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import {plainFirstCut, requestPolicy} from '../../shared/editRequest.ts';
import {isMotionRequest} from '../../shared/motionBrief.ts';
import {maxReferenceStills, quickReferenceStills, stillsPerSheet} from '../../shared/storyboard.ts';
import {sourcePrivacyProblem, sourceRulesForEdit, type SourceRule} from '../../shared/sourcePrivacy.ts';
import {findSound, soundSpan} from '../../shared/sounds.ts';
import {clipAtFrame, clipsTotal, type Span} from '../../shared/timing.ts';
import {timelineFrames, type Comment, type EditDoc} from '../../shared/types.ts';

export type Sharing = DesktopRequest['sharing'];
export const noSharing: Sharing = {details:false, transcript:false, frames:false, notes:false, history:false};
export function opensMotionStudio(message: string, {hasFootage}: {hasFootage: boolean}): boolean {
  // A quick montage of recordings is a first cut, even though a launch montage can be all graphics.
  if (!message.trim() || requestPolicy(message, 'Edit') === 'Ask' || plainFirstCut(message)) return false;
  return !hasFootage || isMotionRequest(message);
}
export const matchVideoMessage = ({firstCut}: {firstCut:boolean}): string =>
  (firstCut ? 'Make a first cut using' : 'Match') +
  ' the selected parts of my reference video. Follow my timing choice and keep my footage and words.';
type Scope = Pick<DesktopRequest, 'project' | 'conversation' | 'turn' | 'base' | 'range' | 'selection'>;
export type Turn = Scope & Pick<DesktopRequest, 'message' | 'model'> & {
  // These are visible notes in the conversation, never provider history
  // receipts. Images, editable scenes and request IDs stay out of storage.
  motion?: 'local' | 'agent' | 'kept' | 'discarded';
  hook?: NonNullable<DesktopReply['hook']> & {origin:'local'|'provider'};
  policy?: DesktopRequest['policy']; // Older conversations predate saved approval settings.
  example?:NonNullable<RequestPreview['playback']> & {id:string};
  direction?: DesktopRequest['direction'];
  revise?: DesktopRequest['revise'];
  opening?: 'B';
  pins?: Comment[];
  holds?: string[];
  referenced?: boolean;
  notes?: DesktopReply['directionNotes'];
  coverage?: CoverageSummary;
  roles?: Pick<SkillUse,'name'|'role'|'version'>[];
  date: number;
  answer: string;
  recentTurns?: number;
  regenerate?: string;
  target?: AgentTarget;
  plan?: Pick<Suggestion, 'title' | 'summary' | 'changes'>;
  status?: 'proposed' | 'dismissed' | 'applied' | 'undone';
};
export type Chat = {id: string; draft: string; turns: Turn[]; pinClip?:string};
type VideoChats = {chats: Chat[]; warning?: string};

const emptyChat = (draft = ''): Chat => ({id:crypto.randomUUID(), draft, turns:[]});
type Store = Pick<Storage, 'getItem' | 'setItem'>;
const key = (video: string): string => 'cue.chats.' + encodeURIComponent(video);
const validTarget = (target?: AgentTarget | null): boolean => !target ||
  typeof target.id === 'string' && ['clip', 'sound', 'text'].includes(target.kind);

function validHook({hook,range,policy,plan,target}:Turn):boolean {
  return !!hook && (hook.origin==='local' || hook.origin==='provider') && policy==='Ask' && !plan && !target &&
    range?.from===0 && Number.isSafeInteger(range.to) && Number.isSafeInteger(hook.frame) && hook.frame>=0 && hook.frame<range.to &&
    typeof hook.alternative==='string' && !!hook.alternative.trim() && hook.alternative.length<=600 &&
    (hook.tokens===undefined || Number.isSafeInteger(hook.tokens) && hook.tokens>=0);
}

export function canShareTurn(item:Turn):boolean {
  return !item.motion && !item.hook;
}

function validChats(video: string, chats: Chat[]): boolean {
  return Array.isArray(chats) && chats.length > 0 && new Set(chats.map(chat => chat?.id)).size === chats.length &&
    chats.every(chat => typeof chat?.id === 'string' && typeof chat.draft === 'string' && (chat.pinClip === undefined || typeof chat.pinClip === 'string') &&
      Array.isArray(chat.turns) && chat.turns.every((turn: Turn) =>
        turn?.project === video && turn.conversation === chat.id && typeof turn.turn === 'string' &&
        typeof turn.base === 'string' && Number.isFinite(turn.date) && Number.isFinite(new Date(turn.date).getTime()) &&
        (turn.motion === undefined || ['local','agent','kept','discarded'].includes(turn.motion)) &&
        (turn.hook === undefined || validHook(turn)) &&
        MODELS.some(model => model.id === turn.model) &&
        (turn.policy === undefined || ['Edit', 'Hybrid', 'Ask', 'Review'].includes(turn.policy)) &&
        (turn.notes===undefined || Array.isArray(turn.notes?.assumptions) && turn.notes.assumptions.every(a=>typeof a==='string')) &&
        (turn.roles===undefined || Array.isArray(turn.roles) && turn.roles.every(r=>typeof r?.version==='string' && typeof r.name==='string')) &&
        (turn.pins===undefined || Array.isArray(turn.pins) && turn.pins.every(pin=>typeof pin?.id==='string' && readComment(pin)===pin)) &&
        (turn.holds===undefined || validDirection({mode:'direct',locks:turn.holds})) &&
        (turn.revise===undefined || (typeof turn.revise?.turn==='string' &&
          (turn.revise.holds===undefined || validDirection({mode:'direct',locks:turn.revise.holds})))) &&
        (turn.opening===undefined || turn.opening==='B') &&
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

  change(video: string, id: string, changes: Partial<Pick<Chat, 'draft' | 'turns' | 'pinClip'>>): void {
    const {chats} = this.videos.get(video)!;
    this.save(video, chats.map(chat => chat.id === id ? {...chat, ...changes} : chat));
  }

  // Asking from the player must never send the words left in another draft.
  pin(video: DesktopVideo, message: string, pinClip?: string, {keepConversation=false}={}): Chat {
    const {chats} = this.forVideo(video);
    const chat = chats[0].draft && !keepConversation ? emptyChat() : chats[0];
    // A preview receipt belongs to this conversation. Park any unsent words
    // in Previous chats so the pin can refine that preview on its own.
    const parked = chat.draft ? [{...emptyChat(chat.draft),pinClip:chat.pinClip}] : [];
    const next = {...chat, draft:message, pinClip};
    this.save(video.id, [next, ...parked, ...chats.filter(item => item !== chat)]);
    return next;
  }

  open(video: string, id?: string): void {
    const {chats} = this.videos.get(video)!;
    const next = id === undefined ? emptyChat() : chats.find(chat => chat.id === id);
    if (next) this.save(video, [next, ...chats.filter(chat => chat !== next)]);
  }

  recordMotion(input: Pick<Turn,'project'|'conversation'|'model'|'base'|'message'|'answer'> &
    {motion: NonNullable<Turn['motion']>}, acceptedDraft?: string): void {
    const {project, conversation, model, base, message, answer, motion} = input;
    const chat = this.videos.get(project)?.chats.find(item => item.id === conversation);
    if (!chat) return;
    const note: Turn = {project, conversation, model, base, message, answer, motion,
      selection:null, turn:crypto.randomUUID(), date:Date.now()};
    this.change(project, conversation, {turns:[...chat.turns, note],
      ...(chat.draft === acceptedDraft && {draft:'', pinClip:undefined})});
  }

  recordHook(request:DesktopRequest,reply:DesktopReply,origin:'local'|'provider'):void {
    const {project,conversation,model,base,message,turn,range,policy}=request;
    const chat=this.videos.get(project)?.chats.find(item=>item.id===conversation);
    if (!chat || chat.turns.some(item=>item.turn===turn)) return;
    const finding=reply.hook;
    if (!request.reviewOpening || !finding || reply.suggestion || reply.target || reply.regenerate ||
      typeof reply.text!=='string' || !reply.text.trim() || reply.text.length>600) throw new ChatError('Invalid opening review.');
    const {frame,alternative,tokens}=finding;
    const note:Turn={project,conversation,model,base,message,turn,range,policy,selection:null,answer:reply.text,
      date:Date.now(),hook:{origin,frame,alternative,tokens}};
    if (!validHook(note)) throw new ChatError('The reviewer pointed outside the opening.');
    this.change(project,conversation,{turns:[...chat.turns,note]});
  }

  receive(request: DesktopRequest, reply: DesktopReply, {playback, nextDraft, preview}: {
    playback?: RequestPreview['playback']; nextDraft?: string;
    preview?: Pick<RequestPreview,'skills'|'coverage'>;
  } = {}): Turn {
    const {project, conversation, turn, base, range, selection, model, policy, message} = request;
    const chat = this.videos.get(project)!.chats.find(chat => chat.id === conversation)!;
    const item: Turn = {project, conversation, turn, base, range, selection, model, policy, message, date:Date.now(), answer:reply.text};
    if (request.direction) item.direction = request.direction;
    if (request.reference) item.referenced = true;
    if (request.revise) {
      item.revise = request.revise;
      item.holds = request.revise.holds;
      item.pins = chat.turns.find(turn=>turn.turn===request.revise?.turn)?.pins;
    }
    if (reply.directionNotes) item.notes = reply.directionNotes;
    if (preview?.coverage) item.coverage = summarizeCoverage(preview.coverage);
    if (preview?.skills?.length) item.roles = preview.skills.map(({name,role,version})=>({name,role,version}));
    if (!reply.regenerate && plainExchange(request) && reply.recentTurns) item.recentTurns = reply.recentTurns;
    if (reply.regenerate !== undefined) item.regenerate = reply.regenerate;
    else if (matchesRequest(request, reply.suggestion)) {
      const {title, summary, changes, target} = reply.suggestion;
      item.plan = {title, summary, changes};
      item.target = target ?? reply.target;
      item.status = 'proposed';
      if (request.reference?.kind === 'file' && playback) item.example = {...playback,id:request.reference.id};
    } else if (!reply.suggestion) item.target = reply.target;
    const draft = nextDraft ?? (chat.draft === message ? '' : chat.draft);
    this.change(project, conversation, {draft, pinClip:undefined, turns:[...chat.turns, item]});
    return item;
  }

  updatePreview(item:Turn, changes:Pick<Turn,'opening'|'pins'|'holds'>):Turn {
    const chat = this.videos.get(item.project)!.chats.find(chat=>chat.id===item.conversation)!;
    const updated = {...item,...changes};
    this.change(item.project,chat.id,{turns:chat.turns.map(turn=>turn.turn===item.turn ? updated : turn)});
    return updated;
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

export type ChatInput = Pick<DesktopRequest, 'model' | 'effort' | 'direction' | 'revise' | 'sceneLabels' | 'selection' | 'range' | 'base' | 'sharing' | 'guidance' | 'reference' | 'match'> & {
  routing?: {library:InstalledSkill[]; choice:SkillChoice};
  video: DesktopVideo; chat: Chat; allowFrames: boolean; allowTranscript: boolean;
};

export function recentTurns({chat, model, range}: Pick<ChatInput, 'chat' | 'model' | 'range'>): number {
  const last = chat.turns.at(-1);
  const count = last?.recentTurns;
  if (range || !count || !Number.isInteger(count) || count < 1 || count > Math.min(chat.turns.length, recentTurnLimit)) return 0;
  return chat.turns.slice(-count).every(item => item.model === model && !item.regenerate && canShareTurn(item)) ? count : 0;
}

export function allowedSharing(input: ChatInput, choices: Sharing): Sharing {
  const frames = input.allowFrames && choices.frames;
  const transcript = input.allowTranscript && choices.transcript;
  const notes = !input.range && choices.details && transcript && choices.notes;
  const recent = plainExchange({...input, sharing:choices}) && recentTurns(input) > 0;
  const history = choices.history && (recent || (notes && frames && input.chat.turns.some(canShareTurn)));
  return {details:choices.details, frames, transcript, notes, history};
}

export function chatRequest(input: ChatInput): DesktopRequest {
  const {video, chat, model, selection, range, base, guidance} = input;
  const shot = input.revise ? input.revise.shot : selection?.kind==='clip' ? selection.id : undefined;
  if (chat.pinClip && (shot !== chat.pinClip || range)) {
    throw new ChatError('Select the pinned shot again or clear the pin before sending.');
  }
  if (input.revise && (input.reference || range || !input.sharing.details)) {
    throw new ChatError('A revision needs the draft timeline. Finish this preview before changing references or ranges.');
  }
  // A selected storyboard shot scopes revisions until the creator clears it
  // or delegates. Explicit limits and pins take precedence over delegation.
  const limit = chat.pinClip ?? input.direction?.only;
  const revise = input.revise?.shot && !limit && delegation(chat.draft) ? {...input.revise,shot:undefined} : input.revise;
  const only = limit ?? revise?.shot;
  const direction = only ? {...input.direction ?? {mode:'quick' as const,locks:[]},only} : input.direction;
  const sharing = allowedSharing(input, input.sharing);
  const reference = sharing.details ? input.reference : undefined;
  const count = plainExchange({...input, sharing}) ? recentTurns(input) : 50;
  const history: DesktopRequest['history'] = sharing.history ? chat.turns.filter(canShareTurn).slice(-count).flatMap(item => [
    {role:'user' as const, text:item.message}, {role:'assistant' as const, text:item.answer},
  ]) : [];
  return {project:video.id, conversation:chat.id, turn:crypto.randomUUID(), message:chat.draft,
    ...(revise && {revise}),
    ...(input.routing?.library.length && {skills:selectSkills(input.routing.library,chat.draft,input.routing.choice)}),
    ...(input.sceneLabels && sharing.details && !range && {sceneLabels:true}),
    model, ...(direction && {direction}), ...(input.effort && {effort:input.effort}), policy:'Edit', selection, range, base, history, sharing, guidance:sharing.notes ? guidance : undefined,
    ...(reference && !range && input.match && {match:input.match}),
    reference:reference?.kind === 'file' && !input.allowFrames ? {...reference, frames:false} : reference};
}

export class ChatError extends Error {}
export class MaskConflict extends ChatError {}

// Only the chosen picture and creator's local pins sit on top of the verified
// proposal. Rebuild the same edit for playback, acceptance and Undo.
export function previewEdit(edit:EditDoc,item:Pick<Turn,'opening'|'notes'|'pins'>):EditDoc {
  const candidate = item.opening ? alternateOpening(edit,item.notes?.teaserShot)?.edit : edit;
  if (!candidate) throw new ChatError('The alternate opening is no longer available. Review this cut again.');
  if (!item.pins?.length) return candidate;
  const pins = item.pins.filter(pin=>!pin.clip || candidate.clips.some(c=>c.id===pin.clip));
  return pins.length ? {...candidate,comments:[...candidate.comments ?? [],...pins]} : candidate;
}

export function referenceStillCount(preview: RequestPreview): number {
  return preview.frames.reduce((count, frame) => count + (frame.reference ? frame.cells ?? 1 : 0), 0);
}

export function checkPreview(request: DesktopRequest, preview: RequestPreview): void {
  if (!Number.isFinite(preview.expiresAt) || Date.now() >= preview.expiresAt) {
    throw new ChatError('This preview expired. Send your message again.');
  }
  const {omitted} = preview;
  const invalidOmissions = omitted !== undefined && (!Array.isArray(omitted) || omitted.some(item =>
    typeof item?.kind !== 'string' || !item.kind.trim() || typeof item.reason !== 'string' || !item.reason.trim()));
  const referenceFrames = request.reference?.kind === 'file' && request.reference.frames;
  const limit = request.motion?.stills.length ?? (referenceFrames === 'detail' ? maxReferenceStills : quickReferenceStills);
  const count = referenceStillCount(preview);
  if (count > limit || (request.motion && count !== limit) ||
    preview.frames.some(frame => frame.cells !== undefined && (!frame.reference || limit <= stillsPerSheet ||
      !Number.isSafeInteger(frame.cells) || frame.cells < 1 || frame.cells > stillsPerSheet))) {
    throw new ChatError('The reference images changed. Review the new selection before sending.');
  }
  const roles = preview.skills ?? [];
  const selected = request.skills?.versions ?? [];
  if (roles.length !== selected.length || roles.some(({id,version},i) => id !== selected[i].id || version !== selected[i].version)) {
    throw new ChatError('The selected skills changed. Review the new selection before sending.');
  }
  if (request.model !== preview.model || request.effort !== preview.effort || !preview.id || !preview.prompt || invalidOmissions ||
    preview.frames.some(frame => !(frame.reference ? referenceFrames : request.sharing.frames) ||
      !/^data:image\/jpeg;base64,[\w+/]+=*$/.test(frame.url))) {
    throw new ChatError('Couldn’t verify the outgoing request. Nothing was sent.');
  }
}

function matchesRequest(request: DesktopRequest, plan?: Suggestion): plan is Suggestion {
  return !!plan && request.policy !== 'Ask' && plan.project === request.project && plan.turn === request.turn;
}

export function mayApply(request: DesktopRequest, reply: DesktopReply): boolean {
  const plan = reply.suggestion;
  if (reply.regenerate !== undefined || request.reference || request.revise || !matchesRequest(request, plan) || plan.automatic !== true) return false;
  return request.policy === 'Edit' ||
    (request.policy === 'Hybrid' && !!request.selection && canon(request.selection) === canon(plan.target));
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
  if (!moment) return;
  if (moment.drawingId) return {kind:'text', id:moment.drawingId};
  const shot = clipAtFrame(after, Math.min(moment.frame, clipsTotal(after) - 1));
  if (shot) return {kind:'clip', id:shot.clip.id};
}

type CutScope = Omit<Scope, 'turn'>;

export function sameCut(request: CutScope, live: CutScope): boolean {
  return request.project === live.project && request.conversation === live.conversation && request.base === live.base &&
    canon(request.selection) === canon(live.selection) && canon(request.range) === canon(live.range);
}

type CurrentCut = CutScope & {
  edit: EditDoc; disk: EditDoc; hash: string; sources: string[];
  localRules?: readonly SourceRule[]; savedRules?: readonly SourceRule[];
};
type Review = CurrentCut & {request: Scope; before: EditDoc; after: EditDoc | null};

export function canFocus(edit: EditDoc, target: AgentTarget): boolean {
  if (target.kind === 'sound') {
    // The editor clamps negative sound starts to zero, even when the entire sound has moved off the cut.
    const sound = findSound(edit, target.id);
    const span = sound && soundSpan(edit, sound);
    return !!span && span.from + span.len > 0 && span.from < timelineFrames(edit);
  }
  const frame = focusFrame(edit, target);
  return frame !== undefined && frame >= 0 && frame < timelineFrames(edit);
}

export function selectionAvailable(edit: EditDoc, {selection, range}: Scope): boolean {
  if (selection !== null && (!selection || !canFocus(edit, selection))) return false;
  return range === undefined || !!range && Number.isSafeInteger(range.from) && Number.isSafeInteger(range.to) &&
    range.from >= 0 && range.from < range.to && range.to <= timelineFrames(edit);
}

function checkSaved({request, project, conversation, base, hash, edit, disk}: CurrentCut & {request: Scope}): void {
  if (request.project !== project || request.conversation !== conversation || base !== hash || canon(edit) !== canon(disk)) {
    throw new ChatError('The cut changed. Wait for it to save and try again.');
  }
}

function checkPlayback({edit, sources, localRules, savedRules}: CurrentCut, after?: EditDoc): void {
  if (!Array.isArray(savedRules) || !Array.isArray(localRules)) throw new ChatError('Couldn’t verify privacy rules. Reopen the video and try again.');
  const cuts = [edit];
  if (after) cuts.push(after);
  if (cuts.some(cut => [...recordingSources(cut)].some(src => !sources.includes(src)))) throw new ChatError('Relink missing footage before playback.');
  // A protection on either version applies to the other side of the comparison too.
  const rules = [...localRules, ...savedRules, ...cuts.flatMap(cut => sourceRulesForEdit(cut))];
  for (const [index, cut] of cuts.entries()) {
    const problem = sourcePrivacyProblem(cut, rules);
    if (problem) throw new MaskConflict((index ? 'Proposed' : 'Current') + ' cut · ' + problem + ' Open the timeline to adjust the mask or remove the range locally.');
  }
}

// Playback follows the target in the current cut. It grants no permission to restore an older edit.
export function checkWatch(live: CurrentCut & {request: Turn}): AgentTarget {
  checkSaved(live);
  const {request, edit} = live;
  if (request.status !== 'applied' || !request.plan || !request.target || !canFocus(edit, request.target)) {
    throw new ChatError('This change is no longer in the cut. Select a new moment and ask again.');
  }
  checkPlayback(live);
  return request.target;
}

export function checkComparison(review: Review): EditDoc {
  const {request, base, before, after, edit} = review;
  checkSaved(review);
  if (request.base !== base || canon(before) !== canon(edit)) {
    throw new ChatError('The cut changed. Your edits are safe. Ask again using the current cut.');
  }
  if (!after) throw new ChatError('This suggestion is incomplete. Ask again.');
  checkPlayback(review, after);
  return after;
}

// Restoring only moves the selection. Opening a comparison and applying it each require a fresh strict check.
export function checkRestore(review: Review & {request: Turn}): void {
  const {request, edit} = review;
  if (request.status !== 'proposed' || !request.plan || !selectionAvailable(edit, request)) {
    throw new ChatError('The original selection is unavailable. Select a new moment and ask again.');
  }
  checkComparison(review);
}

export function checkReview(review: Review): EditDoc {
  const after = checkComparison(review);
  if (!sameCut(review.request, review)) {
    throw new ChatError('Your selection changed. Restore it or ask again with the new selection.');
  }
  return after;
}
