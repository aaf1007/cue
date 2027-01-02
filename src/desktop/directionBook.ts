import type {DesktopReply, DesktopRequest, RequestPreview} from '../../shared/desktopAgent.ts';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import type {EditDoc} from '../../shared/types.ts';
import {checkDirection, delegateMessage, delegation, DirectionConflict, validDirection, type Direction, type DirectionMode} from '../../shared/direction.ts';
import type {SkillChoice} from '../../shared/skillRouting.ts';

type Store = Pick<Storage, 'getItem' | 'setItem'>;
export type Decision = {turn:string; question:string; answer?:string; delegated?:boolean; explanation?:string};
export type VideoDirection = Pick<Direction, 'mode' | 'locks'> & {
  brand?: string;
  decisions: Decision[];
  assumptions: string[];
};
type BriefOptions = {choice?:SkillChoice; sceneLabels?:boolean; review?:boolean};
export type StartDirection = BriefOptions & {mode:DirectionMode; pin?:boolean};
export type RequestChoice = BriefOptions & {only?:string};
const videoKey = (id:string) => 'cue.direction.' + encodeURIComponent(id);
const leadKey = (id:string) => 'cue.lead.' + encodeURIComponent(id);
const empty = ():VideoDirection => ({mode:'quick',locks:[],decisions:[],assumptions:[]});

function readDirection(text:string): VideoDirection {
  const {mode, locks, decisions, assumptions, brand} = JSON.parse(text);
  if (!validDirection({mode,locks}) || !Array.isArray(assumptions) || !assumptions.every(v=>typeof v==='string') ||
    !Array.isArray(decisions) || !decisions.every(d => d && typeof d.turn === 'string' && typeof d.question === 'string' &&
      (d.explanation === undefined || typeof d.explanation === 'string') &&
      (d.answer === undefined || typeof d.answer === 'string') && (d.delegated === undefined || typeof d.delegated === 'boolean'))) {
    throw new Error('Unreadable direction.');
  }
  return {mode,locks,decisions,assumptions,
    ...(typeof brand==='string' && brand.trim() && brand.length<=64 && !/[\u0000-\u001f]/.test(brand) && {brand})};
}

export function activeDirection({mode,locks}:VideoDirection, ids:string[], only?:string):Direction {
  const current = new Set(ids);
  return {mode,locks:locks.filter(id => current.has(id)),...(only && {only})};
}

export function awaiting({decisions}:VideoDirection):Decision | undefined {
  return decisions.findLast(d => d.answer === undefined);
}

const answerHeading = 'My answer to ';
export const answerPrompt = (question:string):string => answerHeading+JSON.stringify(question)+' — ';

type DecisionReply = {target:Decision; answer:string};
function answerFor(saved:VideoDirection, request:DesktopRequest, preview?:Pick<RequestPreview,'omitted'>):DecisionReply | undefined {
  if (request.direction?.mode!=='direct' || request.direction.only) return;
  const {message} = request;
  const action = delegation(message);
  // Another choice may have opened while the draft was waiting. A quoted
  // reply must never fall through to the latest pending question.
  if (action && message.startsWith(delegateMessage(action)+'.\n\n')) {
    const target = saved.decisions.findLast(d=>d.answer===undefined && delegateMessage(action,d.question)===message);
    if (target) return {target,answer:delegateMessage(action)};
    return;
  }
  const prompt = [...message.matchAll(/^My answer to "(?:[^"\\\n]|\\.)*" —(?: |$)/gm)].at(-1);
  if (prompt) {
    const quoted = message.slice(prompt.index);
    const target = saved.decisions.findLast(d=>d.answer===undefined && quoted.startsWith(answerPrompt(d.question)));
    if (!target) return;
    const answer = quoted.slice(answerPrompt(target.question).length).trim();
    return answer ? {target,answer} : undefined;
  }
  if (/^My answer to "/m.test(message)) return;
  const target = awaiting(saved);
  if (!target) return;
  if (action) return {target,answer:message.split('\n')[0].replace(/\.$/,'')};
  // An unrelated message after an intervening turn, or one sent without
  // the question in verified history, cannot resolve a pending decision.
  const previous = request.history.at(-1);
  if (!request.sharing.history || preview?.omitted?.some(item=>item.kind==='History') ||
      previous?.role!=='assistant' || !previous.text.endsWith(target.question)) return;
  return {target,answer:message};
}

// The mode, answers and locks belong to a video, independently of which chat
// is open. One-request choices, including sharing, never survive a relaunch.
export class DirectionBook {
  private readonly store:Store;
  private readonly videos = new Map<string,VideoDirection>();
  private readonly leads = new Map<string,string | undefined>();
  private readonly transient = new Map<string,RequestChoice>();
  private readonly subscribers = new Set<() => void>();
  private revision = 0;
  private readonly damaged = new Set<string>();
  warning = '';

  constructor(store:Store = {getItem:key=>localStorage.getItem(key), setItem:(key,text)=>localStorage.setItem(key,text)}) {
    this.store = store;
  }
  subscribe = (fn:()=>void):(()=>void) => {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  };
  snapshot = ():number => this.revision;
  private changed():void {
    this.revision++;
    for (const listener of this.subscribers) listener();
  }
  private write(key:string, value:unknown):void {
    try { this.store.setItem(key, JSON.stringify(value)); }
    catch { this.warning = 'Cue couldn’t save these choices. Keep the window open and free up space.'; }
  }
  read(id:string):VideoDirection {
    const known = this.videos.get(id);
    if (known) return known;
    let state = empty();
    try {
      const text = this.store.getItem(videoKey(id));
      if (text !== null) state = readDirection(text);
    } catch { this.damaged.add(id); }
    this.videos.set(id,state);
    return state;
  }
  unreadable(id:string):boolean {
    this.read(id);
    return this.damaged.has(id);
  }
  reset(id:string):void {
    this.damaged.delete(id);
    this.update(id,empty());
  }
  update(id:string, patch:Partial<VideoDirection>):void {
    if (this.unreadable(id)) return;
    const next = {...this.read(id),...patch};
    this.videos.set(id,next);
    this.write(videoKey(id),next);
    this.changed();
  }
  check(id:string, before:EditDoc, after:EditDoc, only?:string):void {
    if (this.unreadable(id)) throw new DirectionConflict('Review your saved locks before applying changes.');
    checkDirection(before,after,activeDirection(this.read(id),before.clips.map(c=>c.id),only));
  }
  toggleLock(id:string, clip:string):void {
    const {locks} = this.read(id);
    this.update(id,{locks:locks.includes(clip) ? locks.filter(c=>c!==clip) : [...locks,clip]});
  }
  projectLead(project?:string):string | undefined {
    if (!project) return;
    if (!this.leads.has(project)) {
      try {
        const lead = JSON.parse(this.store.getItem(leadKey(project)) ?? 'null');
        this.leads.set(project,typeof lead === 'string' ? lead : undefined);
      } catch { this.leads.set(project,undefined); }
    }
    return this.leads.get(project);
  }
  pin(project:string, lead?:string):void {
    this.leads.set(project,lead);
    this.write(leadKey(project),lead ?? null);
    this.changed();
  }
  next(id:string):RequestChoice | undefined { return this.transient.get(id); }
  choose(id:string, patch:RequestChoice):void {
    this.transient.set(id,{...this.next(id),...patch});
    this.changed();
  }
  consume(id:string, expected?:RequestChoice):void {
    if (this.next(id) === expected && this.transient.delete(id)) this.changed();
  }
  start(video:DesktopVideo,{mode,choice,pin,sceneLabels,review}:StartDirection):void {
    this.update(video.id,{mode});
    if (pin && choice?.lead) this.pin(video.projectId,choice.lead);
    if (choice || sceneLabels || review) this.choose(video.id,{choice,sceneLabels,review});
  }
  // Only an applied brand brief can supply a name for a new revision.
  // Never borrow arbitrary title text or resurrect a card after Undo.
  approvedBrand(id:string,edit:EditDoc):string|undefined {
    const {brand} = this.read(id);
    if (brand && edit.scenes?.some(scene=>scene.layers.some(layer=>layer.type==='text' && !layer.hidden &&
      layer.id==='title' && layer.name==='Brand' && layer.text===brand))) return brand;
  }
  discardQuestion(id:string,turn:string):void {
    const {decisions} = this.read(id);
    const kept = decisions.filter(d=>d.turn!==turn || d.answer!==undefined);
    if (decisions.length!==kept.length) this.update(id,{decisions:kept});
  }
  record(request:DesktopRequest, reply:DesktopReply, preview?:Pick<RequestPreview,'omitted'>):void {
    if (!request.direction || reply.regenerate || !reply.directionNotes) return;
    const {project:id,message,turn} = request;
    const saved = this.read(id);
    const delegated = request.direction.only ? undefined : delegation(message);
    const response = answerFor(saved,request,preview);
    let decisions = saved.decisions.map(d => response && d === response.target ?
      {...d,answer:response.answer.slice(0,1000),
        delegated:!!delegated,explanation:delegated ? reply.text.slice(0,1000) : undefined} : d);
    const {question,assumptions} = reply.directionNotes;
    if (question && !delegated) {
      decisions = decisions.filter(d=>d.answer!==undefined || d.question!==question);
      decisions.push({turn,question});
    }
    this.update(id,{decisions:decisions.slice(-100),assumptions:assumptions.length ? assumptions : saved.assumptions,
      mode:delegated === 'rest' ? 'quick' : saved.mode});
  }
  keepOpening(id:string, turn:string, option:'A'|'B', lock?:string):void {
    const {decisions,locks} = this.read(id);
    const key = turn+'-opening';
    const decision = {turn:key,question:'Which opening should we keep?',answer:'Opening '+option};
    this.update(id,{decisions:[...decisions.filter(d=>d.turn!==key),decision].slice(-100),
      locks:lock && !locks.includes(lock) ? [...locks,lock] : locks});
  }
  reopen(id:string, turn:string):void {
    const {decisions} = this.read(id);
    const chosen = decisions.find(d=>d.turn===turn);
    if (chosen) this.update(id,{mode:'direct',decisions:[...decisions.filter(d=>d!==chosen),{turn,question:chosen.question}]});
  }
}
