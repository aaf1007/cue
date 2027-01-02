import {rendererCommand} from './rendererChat.ts';
import {motionEngine} from '../../shared/skillRouting.ts';
import type {MotionThread, PausedBrief} from './MotionChat.tsx';
import {createPortal} from 'react-dom';
import {EditProgress} from './EditProgress.tsx';
import {SelectedShot} from './ShotStrip.tsx';
import {PixelCamera} from './PixelArt.tsx';
import {DraftStage} from './DraftStage.tsx';
import {ModelPicker, modelEffort} from './ModelPicker.tsx';
import {recordingSources} from '../../shared/visuals.ts';
import React, {forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore} from 'react';
import {MODELS, targetFrame, type AgentTarget, type ModelId, type StudioModel} from '../../shared/assistant.ts';
import {canon} from '../../shared/comparison.ts';
import {sharesFrames, type DesktopRequest} from '../../shared/desktopAgent.ts';
import {plainFirstCut, requestPolicy} from '../../shared/editRequest.ts';
import type {MatchSetup} from '../../shared/referenceMatch.ts';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import type {ProviderAvailability, ProviderStatus} from '../../shared/providers.ts';
import {coverageLabel, summarizeCoverage} from '../../shared/coverage.ts';
import {hasContent, type EditDoc} from '../../shared/types.ts';
import {api, onEvent} from '../api.ts';
import {AssistantText} from '../components/AssistantText.tsx';
import type {ChatHandle} from '../components/ChatPanel.tsx';
import type {EditorHandle} from '../components/EditView.tsx';
import {
  IconCheck, IconClose, IconCompose, IconEye, IconHistory, IconMedia, IconNotes,
  IconPlay, IconPlus, IconSearch, IconSend, IconStop, IconStyle,
} from '../components/icons.tsx';
import {
  ChatBook, ChatError, MaskConflict, appliedTarget, canFocus, chatRequest, checkComparison, checkPreview, checkRestore, checkReview, checkWatch,
  matchVideoMessage, mayApply, previewEdit, noSharing, opensMotionStudio, recentTurns, sameCut, selectionAvailable, type Turn,
} from './agentChat.ts';
import {MessageContext, type MessageInput, type Outgoing} from './MessageContext.tsx';
import {ChatDialog, ComparisonDialog, messageOf, providerName, revoke, type Comparison} from './AgentDialogs.tsx';
import {desktopApi} from './api.ts';
import {ModePicker, SkillPicker} from './DirectionControls.tsx';
import {Decisions} from './Decisions.tsx';
import {TimingCheck} from './TimingCheck.tsx';
import {HookReview} from './HookReview.tsx';
import {openingInsert,openingPreview} from './openingPreview.ts';
import type {EditorSnapshot} from './VideoWorkspace.tsx';
import {checkDirection, delegateMessage} from '../../shared/direction.ts';
import {activeDirection, answerPrompt, awaiting} from './directionBook.ts';
import {useEditing} from './EditingContext.tsx';
import './agentChat.css';

type Props = {
  video: DesktopVideo;
  references?: Pick<DesktopVideo, 'id' | 'title'>[];
  hidden: boolean;
  renderMotion?:(thread:MotionThread)=>React.ReactNode;
  stage?: HTMLDivElement | null;
  statusHost?: HTMLElement | null;
  muted?: boolean;
  getEditor: () => EditorHandle | null;
  onBusy: (busy: boolean) => void;
  model: ModelId;
  onModel: (model: ModelId) => void;
  onEnableSharing: (choice: 'frames' | 'transcript') => void;
  startBrief?: boolean;
  onBriefOpened?: () => void;
  onManual: () => void;
  onMotion?: (message:string)=>void;
  onMedia: () => void;
  onFind?: () => void;
  onStyles: () => void;
  range?: DesktopRequest['range'];
  setRange: (value?: DesktopRequest['range']) => void;
  guidance?: string;
  allowFrames: boolean;
  allowTranscript: boolean;
  revision: number;
};

type Dispatch = {id?: string; coverage?:string; committing?:boolean; dispatched?: boolean; nextDraft?: string; request: DesktopRequest; controller: AbortController};
type Problem = {message: string; repair?: boolean};
const messageLimit = 16000;
// Previewing changes to an existing cut uses the same player with or
// without a specialist. Keep the separate first-cut and reference reviews.
function playableTurn(item:Turn, before:EditDoc):boolean {
  return !!item.revise || item.direction?.mode==='direct' ||
    (!!item.roles?.length || !item.referenced && hasContent(before)) && requestPolicy(item.message,'Edit')==='Review';
}
const time = (frames: number, fps: number): string => {
  const seconds = frames / fps;
  return Math.floor(seconds / 60) + ':' + (seconds % 60).toFixed(2).padStart(5, '0');
};

function Setup({model, status, onCheck, onManual}: {
  model: StudioModel; status?: ProviderStatus; onCheck: () => void; onManual: () => void;
}): React.ReactElement {
  const claude = model.provider === 'Claude';
  const name = providerName(model);
  if (!status) return <div className="cue-chat-caption" role="status">Checking {name}…</div>;
  return <div className="cue-agent-setup">
    <b>{status === 'missing' ? 'Set up ' + name : status === 'signed-out' ? 'Sign in to ' + name : 'Couldn’t check ' + name}</b>
    {status === 'missing' && <p>Install in Terminal with Homebrew <code>brew install --cask {claude ? 'claude-code' : 'codex'}</code></p>}
    <p>Sign in from Terminal using <code>{claude ? 'claude auth login' : 'codex login'}</code></p>
    <div className="cue-chat-actions">
      <button className="cue-pill" onClick={onCheck}>Check again</button>
      <button className="cue-pill" onClick={onManual} title="Open the timeline and arrange clips yourself">Show tracks</button>
    </div>
  </div>;
}

function UserMessage({message}:{message:string}) {
  // Keep the complete coordinates in the outgoing message and in What Cue sees.
  const point = /\n\nAt ([\d.]+) s into the cut(?:, [\d.]+ s into the selected shot)?, at x [\d.]+, y [\d.]+ of the picture \(0 to 1 from its top left\)\.$/.exec(message);
  return <div className="cue-chat-user">{point ? <>{message.slice(0,point.index)}
    <span className="cue-pin-time" title={point[0].trim()}>Pinned at {time(Number(point[1]),1)}</span>
  </> : message}</div>;
}

function Answer({item, text, localCue, disabled, stale, viewing, earlier, edit, onRestore, onFocus, onReview, onDismiss, onRepeat, onUndo, onOpening}: {
  item: Turn; text:string; localCue?:string; disabled: boolean; stale: boolean; viewing:boolean; earlier:boolean; edit?: EditDoc; onRestore?: () => void; onFocus: () => void;
  onReview: () => void; onDismiss: () => void; onRepeat: () => void; onUndo: () => void;
  onOpening?:()=>void;
}): React.ReactElement {
  const model = MODELS.find(m => m.id === item.model)!;
  const proposed = !earlier && !viewing && !!item.plan && item.status === 'proposed';
  const applied = !!item.plan && item.status === 'applied';
  const advice = !item.plan && !!item.target;
  const plan = (viewing || proposed || applied) && item.plan;
  const provider = item.hook?.origin==='local' ? 'On this Mac' : !item.motion || item.motion === 'agent' ? providerName(model) : undefined;
  // Resolving the focus frame of a drawing can inspect every caption. Skip it while typing.
  const watch = useMemo(() => applied && !!edit && !!item.target && canFocus(edit, item.target), [applied, edit, item]);
  const available = useMemo(() => proposed && stale && !!edit && selectionAvailable(edit, item), [proposed, stale, edit, item]);
  const restore = available && onRestore;
  const insert=useMemo(()=>item.hook && item.range && edit && !stale ? openingInsert(edit,item.range.to) : undefined,[item,edit,stale]);
  const outdated = (stale && (proposed || advice)) || (applied && !watch);
  const retry = item.regenerate !== undefined || outdated;
  return <>
    {item.message && <UserMessage message={item.message}/>}
    <article className="cue-chat-answer">
      <div className="cue-chat-byline">
        <PixelCamera />
        <strong>{item.hook ? 'Hook reviewer' : 'Cue'}</strong>
        <time dateTime={new Date(item.date).toISOString()}>{new Date(item.date).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}</time>
        <span>
          {provider && <b title={item.hook?.origin==='local' ? 'Timing only' : model.label}>{provider}</b>}
          {provider && item.coverage && ' · '}
          {item.coverage && <>On this Mac · {coverageLabel(item.coverage)}</>}
        </span>
      </div>
      {item.roles?.map(role=><span className="cue-chat-caption" key={role.name} title={role.version}>
        {role.name} · {role.role} · {role.version.slice(0,7)} </span>)}
      {item.hook ? <div className="cue-hook-note">
        <strong>{item.answer}</strong>
        <p>{item.hook.alternative}</p>
        <div className="cue-chat-actions">
          {stale || !edit ? <span>Earlier cut</span> : <button disabled={disabled} className="cue-watch" onClick={onFocus}>
            <IconPlay size={13}/>Jump to {time(item.hook.frame,edit.fps)}
          </button>}
          {insert && onOpening && <button disabled={disabled} onClick={onOpening}
            title="Try a local edit with the original audio. Nothing changes until you keep it.">
            {insert.kind==='punch' ? 'Preview closer start' : 'Preview shot 2 first'}
          </button>}
          {item.hook.tokens!==undefined && <span>{item.hook.tokens.toLocaleString()} tokens</span>}
        </div>
      </div> : text && <AssistantText text={text}/>}
      {localCue && <p className="cue-chat-caption" title="Estimated from a few frames on your Mac. These labels can be wrong.">{localCue}</p>}
      {earlier && <p className="cue-chat-caption">Earlier draft</p>}
      <div className={plan ? 'cue-plan' : undefined}>
        {plan && <div className="cue-plan-label"><strong>{plan.title}</strong> {plan.summary}</div>}
        {retry && <p className="cue-chat-caption">{item.regenerate || (restore
          ? 'Restore the original selection' + (item.range && edit ? ' (' + time(item.range.from, edit.fps) + '–' + time(item.range.to, edit.fps) + ')' : '') + ' to review this suggestion.'
          : 'The cut or selection changed. Select a new moment and ask again.')}</p>}
        {(proposed || applied || advice || retry) && <div className="cue-chat-actions">
          {applied && <span><IconCheck size={14}/>Applied</span>}
          {restore && <button disabled={disabled} onClick={restore}>Restore selection</button>}
          {!retry && (proposed || item.target) && <button disabled={disabled} className="cue-watch" onClick={proposed ? onReview : onFocus}>
            <IconPlay size={13}/>{advice ? 'Show ' + item.target?.kind : 'Watch change'}
          </button>}
          {!stale && applied && <button disabled={disabled} onClick={onUndo}>Undo</button>}
          {(retry || proposed) && <button disabled={disabled} onClick={onRepeat}>Ask again</button>}
          {proposed && <button disabled={disabled} onClick={onDismiss}>Dismiss</button>}
        </div>}
        {item.notes?.assumptions.map((assumption,index)=><p key={index} className="cue-chat-caption">{assumption}</p>)}
      </div>
      {item.status === 'dismissed' && <p className="cue-chat-caption">Suggestion dismissed</p>}
      {item.status === 'undone' && <p className="cue-chat-caption">Undone</p>}
    </article>
  </>;
}

export type AgentChatHandle = ChatHandle & {reviewReference:(setup:MatchSetup)=>void};
type Attachment = {video:string;chat:string;setup:MatchSetup};
export const AgentChat = forwardRef<AgentChatHandle, Props>((props, ref) => {
  const {video, hidden, getEditor, onBusy, model, revision, range, guidance, allowFrames, allowTranscript} = props;
  const {book:director,library,loading,draftPoster} = useEditing();
  const direction = director.read(video.id);
  const blocked = director.unreadable(video.id);
  const pending = director.next(video.id);
  const pinned = director.projectLead(video.projectId);
  const choice = pending?.choice ?? {lead:pinned};
  const [book] = useState(() => new ChatBook());
  const {chats, warning} = useSyncExternalStore(book.subscribe, () => book.forVideo(video));
  const chat = chats[0];
  const tooLong = chat.draft.length > messageLimit;
  const [agents, setAgents] = useState<ProviderAvailability>();
  const [check, checkAgain] = useReducer(count => count + 1, 0);
  const [decisions,setDecisions] = useState(false);
  const [timing,setTiming] = useState<EditorSnapshot>();
  const [opening,setOpening] = useState<EditorSnapshot & {base:string}>();
  const analyzers = library.filter(skill=>skill.enabled && skill.engine?.operation==='analyze-timing');
  const question = direction.mode==='direct' ? awaiting(direction) : undefined;
  const replyPrompt = question && answerPrompt(question.question);
  const [history, setHistory] = useState(false);
  const [request, setRequest] = useState<MessageInput>();
  const [paused,pause] = useState<PausedBrief>();
  const [attachment,attach] = useState<Attachment>();
  const handoff = attachment?.video===video.id && attachment.chat===chat.id ? attachment.setup : undefined;
  const opened = useRef<MatchSetup|undefined>(undefined);
  const [pin, setPin] = useState<{video:string;chat:string;message:string}>();
  const [outgoing, setOutgoing] = useState<Outgoing>();
  const [expanded, setExpanded] = useState(false);
  const resetContext = (): void => {
    setRequest(undefined);
    setOutgoing(undefined);
    setExpanded(false);
  };
  const [cue,setCue] = useState<{turn:string;text:string}>();
  const [comparison, setComparison] = useState<Comparison & {protections: string; previous?:EditDoc}>();
  const [shot,setShot] = useState<string>();
  const draft = props.stage && comparison && !comparison.item.range && !comparison.item.referenced &&
    playableTurn(comparison.item,comparison.before) && hasContent(comparison.after) ? comparison : undefined;
  const selectDraft = (id?:string) => {resetContext();setShot(id);};
  const [working, setWorking] = useState('');
  const [problems, setProblems] = useState<Record<string, Problem>>({});
  const address = JSON.stringify([video.id, chat.id]);
  const problem = problems[address];
  const report = (message: string, options: {key?: string; repair?: boolean} = {}): void =>
    setProblems(values => ({...values, [options.key ?? address]:{message, repair:options.repair}}));
  const [sending, setSending] = useState<Dispatch[]>([]);
  const active = sending.find(job => job.request.project === video.id && job.request.conversation === chat.id);
  const selected = MODELS.find(m => m.id === (active?.request.model ?? model))!;
  const status = agents?.[selected.provider];
  const busy = !!active || !!working;
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const scope = useRef(new AbortController());
  const editor = getEditor();
  const current = editor?.project === video.id ? editor.current() : null;
  const ready = !loading && !blocked && !!current && !!editor?.assistant && status === 'ready' && !busy;
  const canSend = ready && !tooLong && !!chat.draft.trim() && (!request || outgoing?.request.message === chat.draft);
  const resume = paused && paused.video===video.id && paused.conversation===chat.id && paused.base===current?.base &&
    paused.draft===chat.draft ? paused : undefined;
  const drawing=motionEngine(library,chat.draft,choice);
  const motion = !draft && !handoff && !chat.pinClip && !pending?.only && !!props.onMotion && !!current && !request && !busy && !tooLong && !hidden &&
    (!!resume || !!drawing && !drawing.instructions && !!chat.draft.trim() || opensMotionStudio(chat.draft, {hasFootage:video.mediaIds.length > 0}) ||
      !!current.edit.scenes?.length && !!chat.draft.trim() && (!current.edit.clips.length || !!rendererCommand(chat.draft)));
  const selection = current ? editor?.assistant?.selection() ?? null : null;
  const selectedShot = draft ? shot : selection?.kind==='clip' ? selection.id : undefined;
  const pinMoved = chat.pinClip && (range || selectedShot !== chat.pinClip);
  const shotMoved = pending?.only && (range || selectedShot !== pending.only);
  // A review note neither describes the editor's save state nor authorizes
  // reusing its question as a first-cut request.
  const lastTurn = chat.turns.at(-1);
  const previous = lastTurn?.hook ? undefined : lastTurn;
  const continuing = recentTurns({chat, model, range}) > 0;
  const missedCut = previous?.policy === 'Ask' && !previous.plan && !previous.regenerate && !chat.draft &&
    current && !current.edit.clips.length && plainFirstCut(previous.message);

  useEffect(() => {
    const controller = new AbortController();
    setAgents(undefined);
    void desktopApi.agents(controller.signal).then(result => {
      if (!controller.signal.aborted) setAgents(result);
    }).catch(() => {
      if (!controller.signal.aborted) setAgents({Claude:'unknown', Codex:'unknown'});
    });
    return () => controller.abort();
  }, [check]);

  // Changing tools invalidates local preparation and automatic edits. A reply
  // that is already on its way still belongs to its original chat.
  const cutScope = canon([video.id, video.mediaIds, chat.id, hidden, revision, range, guidance, !!props.stage,direction.locks]);
  const context = canon([cutScope,model,library.map(s=>[s.id,s.version,s.enabled])]);
  // A sibling can protect shared footage without changing this cut or its selection.
  const snapshot = request ?? comparison;
  const permissionChanged = !!request && (request.allowFrames !== allowFrames || request.allowTranscript !== allowTranscript);
  const protectionsChanged = !!snapshot && snapshot.protections !== JSON.stringify(current ? editor?.assistant?.sourceRules() : null);
  useLayoutEffect(() => {
    if (protectionsChanged && (request?.video.id ?? comparison?.item.project) === video.id)
      report('Privacy rules changed. Check the protected footage before trying again.');
    const lifetime = new AbortController();
    scope.current = lifetime;
    setWorking('');
    resetContext();
    setHistory(false);
    setDecisions(false);
    setTiming(undefined);
    setOpening(undefined);
    return () => lifetime.abort();
  }, [context, protectionsChanged, permissionChanged]);
  useLayoutEffect(()=>{
    setComparison(undefined);
    setCue(undefined);
    setShot(undefined);
  },[cutScope,protectionsChanged]);

  // The example may live outside the selected recordings, so a new mask on
  // that file need not change the current editor's own rules.
  useEffect(() => {
    if (!comparison?.example && !comparison?.openingChanges && !timing && !opening) return;
    return onEvent(event => {
      if (event.type === 'resync' || (event.type === 'protection' && event.project === video.projectId)) {
        setComparison(undefined);
        setTiming(undefined);
        setOpening(undefined);
      }
    });
  },[comparison,timing,opening,video.projectId]);

  const cancel = (job: Dispatch): void => {
    job.controller.abort();
    if (job.id) revoke(job.id);
    book.cancel(job.request);
    director.discardQuestion(job.request.project,job.request.turn);
    setSending(jobs => jobs.filter(entry => entry !== job));
    report('Request stopped. Your draft is still here.', {key:JSON.stringify([job.request.project, job.request.conversation])});
  };
  useLayoutEffect(() => {
    for (const job of sending) {
      const {sharing} = job.request;
      if (sharesFrames(job.request) && !allowFrames || sharing.transcript && !allowTranscript) cancel(job);
    }
  }, [sending, allowFrames, allowTranscript]);

  useEffect(() => onBusy(busy), [busy, onBusy]);
  useLayoutEffect(() => {
    if (list.current && !hidden) list.current.scrollTop = list.current.scrollHeight;
  }, [chat.id, chat.turns, hidden, busy, problem, status, !!props.renderMotion]);
  useLayoutEffect(() => {
    const pane = list.current;
    if (hidden || !pane) return;
    // Keep the last reply in view when the timeline opens, unless the user scrolled back to read.
    let atEnd = true;
    const remember = (): void => { atEnd = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 2; };
    const resize = new ResizeObserver(() => {
      if (atEnd) pane.scrollTop = pane.scrollHeight;
    });
    pane.addEventListener('scroll', remember);
    resize.observe(pane);
    return () => {
      pane.removeEventListener('scroll', remember);
      resize.disconnect();
    };
  }, [hidden, !!props.renderMotion]);

  const append = (message: string): void => {
    resetContext();
    const latest = book.forVideo(video).chats[0];
    if (latest.id !== chat.id) return;
    const alreadyIncluded = latest.draft === message || latest.draft.endsWith('\n' + message);
    if (!alreadyIncluded) {
      const draft = latest.draft ? latest.draft + '\n' + message : message;
      book.change(video.id, chat.id, {draft});
    }
    requestAnimationFrame(() => box.current?.focus());
  };

  const requireEditor = (): EditorHandle & {assistant: NonNullable<EditorHandle['assistant']>} => {
    const live = getEditor();
    if (live?.project !== video.id || !live.assistant || !live.current()) throw new ChatError('Open this video in the editor first.');
    if (!live.canLeave()) throw new ChatError('Resolve the save conflict in the editor first.');
    return {...live, assistant:live.assistant};
  };

  const review = async (item: Turn, action: 'compare' | 'apply' | 'undo' | 'focus' | 'restore', options: {viewed?: Comparison; automatic?: Dispatch; lockOpening?:boolean} = {}): Promise<void> => {
    if (hidden || item.regenerate !== undefined || item.project !== video.id || item.conversation !== book.forVideo(video).chats[0].id) return;
    const {viewed, automatic} = options;
    const lifetime = scope.current.signal;
    const signal = automatic ? AbortSignal.any([lifetime, automatic.controller.signal]) : lifetime;
    setWorking(action === 'compare' ? 'Building preview…' : 'Checking the cut…');
    report('');
    try {
      const origin = requireEditor();
      const watching = action === 'focus' && item.status === 'applied';
      const proposal = item.plan && !watching ? await api.turn(item.project, item.turn) : undefined;
      signal.throwIfAborted();
      const ancestor = item.revise && !watching && action!=='undo' ? await api.turn(item.project,item.revise.turn) : undefined;
      signal.throwIfAborted();
      const example = action === 'compare' && item.example ? (await desktopApi.media(video.projectId,signal)).find(row =>
        row.id === item.example?.id && row.sourceRevision === item.example.sourceRevision &&
        !row.protected && !row.missing && !row.unverified) : undefined;
      // Read the privacy rules last. A sibling can protect footage while the proposal loads.
      const disk = await api.project(item.project);
      signal.throwIfAborted();
      const record = proposal ?? {before:disk.edit, after:disk.edit};
      if (!record.after) throw new ChatError('This suggestion is incomplete. Ask again.');
      const live = requireEditor();
      if (live.assistant !== origin.assistant || viewed && canon(viewed.after) !== canon(record.after)) {
        throw new ChatError('The review changed. Open the comparison again.');
      }
      const {edit, base} = live.current()!;
      const target = live.assistant.selection();
      const localRules = live.assistant.sourceRules();
      const snapshot = {
        request:item, project:live.project, conversation:book.forVideo(video).chats[0].id, base, selection:target, range,
        edit, disk:disk.edit, hash:disk.hash, sources:disk.media.filter(media => !media.missing).map(media => media.src),
        localRules, savedRules:disk.sourceRules,
      };
      if (watching) {
        const cue = checkWatch(snapshot);
        live.assistant.focus(cue);
        // Only an already valid Undo can follow a selection change made by Watch itself.
        if (sameCut(item, snapshot) && canon(cue) !== canon(target)) {
          book.mark(item, 'applied', {base, selection:cue, range, target:cue});
        }
        return;
      }
      const undo = action === 'undo';
      const candidate = previewEdit(record.after,item);
      const before = item.status === 'applied' ? candidate : record.before;
      const comparison = {...snapshot, before, after:undo ? record.before : candidate};
      if (action === 'restore') {
        checkRestore(comparison);
        if (canon(selection) !== canon(target)) throw new ChatError('Your selection changed. Try restoring it again.');
        if (item.selection) live.assistant.focus(item.selection);
        else live.assistant.deselect();
        props.setRange(item.range);
        return;
      }
      const after = checkReview(comparison);
      if (action === 'focus') {
        if (!item.target || targetFrame(edit, item.target) == null) throw new ChatError('This item is no longer in the cut. Ask again.');
        live.assistant.focus(item.target);
        return;
      }
      let previous:EditDoc | undefined;
      if (!undo && item.revise) {
        if (!ancestor?.after) throw new ChatError('This revision has lost its original preview.');
        previous = checkReview({...comparison,before:ancestor.before,after:previewEdit(ancestor.after,{
          opening:item.revise.opening,notes:{teaserShot:item.revise.teaserShot,assumptions:[]},
        })});
      }
      if (!undo) {
        director.check(video.id,before,after);
        checkDirection(previous ?? before,after,{locks:item.revise?.holds ?? [],only:item.direction?.only});
      }
      if (action === 'compare') {
        live.assistant.pause();
        resetContext();
        setShot(undefined);
        setComparison({item,example,media:disk.media,before,after:record.after,previous,protections:JSON.stringify(localRules)});
        return;
      }
      if (!undo && item.policy === 'Ask') throw new ChatError('Send a new request to edit this video.');
      const cue = undo ? undefined : appliedTarget(before, after, item.target);
      if (automatic) automatic.committing = true;
      setWorking(undo ? 'Undoing…' : 'Applying changes…');
      await live.assistant.apply(before, after, target, signal);
      if (!undo && item.holds?.length) {
        const locks = new Set(director.read(video.id).locks);
        for (const id of item.holds) if (after.clips.some(clip=>clip.id===id)) locks.add(id);
        director.update(video.id,{locks:[...locks]});
      }
      if (!undo && options.lockOpening!==undefined && !hasContent(before) && after.clips.length) {
        const first = after.clips[0];
        let revision = item.revise;
        for (const ancestor of chat.turns.toReversed()) {
          if (!revision || revision.opening) break;
          if (ancestor.turn===revision.turn) revision = ancestor.revise;
        }
        director.keepOpening(video.id,item.turn,item.opening || revision?.opening || 'A',options.lockOpening ? first.id : undefined);
      }
      const saved = live.current();
      // Watch and Undo refer to the saved result, not the cut that preceded it.
      book.mark(item, undo ? 'undone' : 'applied', !undo && saved && canon(saved.edit) === canon(after)
        ? {base:saved.base, selection:live.assistant.selection(), range, target:cue} : undefined);
      if (!signal.aborted) setComparison(undefined);
    } catch (error) {
      if (!signal.aborted) {
        setComparison(undefined);
        report(messageOf(error), {repair:error instanceof MaskConflict});
      }
    } finally {
      if (!lifetime.aborted) setWorking('');
    }
  };

  const dispatch = async (input: MessageInput, prepared?: Outgoing): Promise<void> => {
    const request = prepared?.request ?? chatRequest(input);
    const lifetime = scope.current.signal;
    const job: Dispatch = {request, controller:new AbortController()};
    const preparing = AbortSignal.any([lifetime, job.controller.signal]);
    resetContext();
    setSending(jobs => [...jobs, job]);
    try {
      const preview = await (prepared ? prepared.claim(preparing) : desktopApi.prepare(request, preparing));
      job.id = preview.id;
      preparing.throwIfAborted();
      checkPreview(request, preview);
      const live = requireEditor();
      const {edit, base} = live.current()!;
      if (!edit.clips.length && request.sharing.details && preview.sourceCount === 0 && plainFirstCut(request.message)) {
        throw new ChatError(video.mediaIds.length ? 'No clips are available for this cut. Check for missing or protected footage in Media.' :
          'Add a recording to make this cut. Your message is saved here.');
      }
      const latest = book.forVideo(video).chats[0];
      if (latest.draft !== (job.nextDraft ?? request.message) || model !== request.model || request.policy !== 'Edit' ||
          !sameCut(request, {project:live.project, conversation:latest.id, base, selection:live.assistant.selection(), range}) ||
          input.cut !== canon(edit) || input.protections !== JSON.stringify(live.assistant.sourceRules()) ||
          sharesFrames(request) && !allowFrames || request.sharing.transcript && !allowTranscript) {
        throw new ChatError('The cut or message changed. Nothing was sent.');
      }
      // Navigation cancels local preparation. A dispatched reply may finish in
      // its own chat, but cannot apply to a different selection or a later cut.
      director.consume(video.id,pending);
      if (preview.coverage) job.coverage = coverageLabel(summarizeCoverage(preview.coverage));
      job.dispatched = true;
      setSending(jobs => [...jobs]);
      const reply = await desktopApi.send(preview.id, job.controller.signal);
      if (job.controller.signal.aborted) return;
      if (handoff && !reply.regenerate) attach(previous=>previous?.setup===handoff ? undefined : previous);
      const item = book.receive(request, reply, {preview,playback:preview.playback, nextDraft:job.nextDraft});
      if (!lifetime.aborted) {
        if (reply.localCue) setCue({turn:item.turn,text:reply.localCue});
        director.record(request,reply,preview);
      }
      if (!lifetime.aborted && mayApply(request, reply)) await review(item, 'apply', {automatic:job});
      else if (!lifetime.aborted && props.stage && item.plan && !range && playableTurn(item,edit)) await review(item,'compare',{automatic:job});
    } catch (error) {
      if (job.controller.signal.aborted) {
        if (job.id && !job.dispatched) revoke(job.id);
        return;
      }
      if (job.id) revoke(job.id);
      if (lifetime.aborted && !job.dispatched) return;
      const text = messageOf(error);
      const unavailable = /isn’t on this Mac|not installed/i.test(text) ? 'missing' :
        /sign in|sign-in|login|expired (?:token|session)/i.test(text) ? 'signed-out' : undefined;
      if (unavailable) setAgents(known => known && {...known, [selected.provider]:unavailable});
      report(unavailable ? 'Your draft is still here. Send it after signing in.' : text);
    } finally {
      setSending(jobs => jobs.filter(entry => entry !== job));
    }
  };

  const compose = async (message: string, action: 'send' | 'context', brief?: {sceneLabels?:boolean}): Promise<void> => {
    if (!ready || hidden || message.length > messageLimit || action === 'send' && !message.trim()) return;
    if (shotMoved && !chat.pinClip) return report('Select the original shot or clear the shot limit.');
    if (pinMoved) return report('Return to the pinned shot before sending.');
    if (message !== chat.draft) {
      if (book.forVideo(video).chats[0].draft) return;
      book.change(video.id, chat.id, {draft:message});
    }
    const signal = scope.current.signal;
    report('');
    setWorking('Saving your cut…');
    try {
      const origin = requireEditor();
      const target = origin.assistant.selection();
      await origin.flush();
      signal.throwIfAborted();
      const live = requireEditor();
      if (live.assistant !== origin.assistant || canon(target) !== canon(live.assistant.selection())) {
        throw new ChatError('The selection changed. Send your message again.');
      }
      const latest = book.forVideo(video).chats[0];
      if (latest.id !== chat.id || latest.draft !== message) return;
      const {edit, base} = live.current()!;
      const revise = draft && {turn:draft.item.turn,shot,opening:draft.item.opening,holds:draft.item.holds,
        teaserShot:draft.item.opening ? draft.item.notes?.teaserShot : undefined};
      if (handoff && (range || revise)) throw new ChatError('Clear the range or finish the draft before reviewing this reference.');
      const input: MessageInput = {video, revise, reference:handoff?.reference, match:handoff?.match, chat:latest, model, effort:modelEffort(model), base, selection:target, range, guidance,
        direction:activeDirection(direction,edit.clips.map(c=>c.id),pending?.only),
        routing:{library,choice},sceneLabels:!draft && !hasContent(edit) && !range && brief?.sceneLabels,
        firstCut:!draft && !hasContent(edit), cut:canon(edit), usedSources:recordingSources(draft?.after ?? edit),
        allowFrames, allowTranscript, sharing:{...noSharing, details:true, history:!handoff && continuing}, protections:JSON.stringify(live.assistant.sourceRules())};
      if (action === 'context' || handoff || message === matchVideoMessage(input)) {
        setRequest(input);
        setExpanded(true);
      } else {
        void dispatch(input);
      }
    } catch (error) {
      if (!signal.aborted) report(messageOf(error));
    } finally {
      if (!signal.aborted) setWorking('');
    }
  };

  const submit = (): void => {
    if (motion) return props.onMotion?.(chat.draft);
    if (!canSend) return;
    if (request) {
      if (outgoing) void dispatch(request, outgoing);
      return;
    }
    void compose(chat.draft, 'send');
  };
  const startCut = (): void => {
    if (chat.draft) return submit();
    const message = missedCut ? previous.message : 'Make a first cut';
    if (request) book.change(video.id, chat.id, {draft:message});
    else if (ready) void compose(message, 'send');
    else append(message);
  };
  useImperativeHandle(ref, () => ({
    reviewReference:setup=>{
      if (!setup.reference || setup.match.montage) return;
      resetContext();
      setComparison(undefined);
      director.choose(video.id,{only:undefined});
      const message = matchVideoMessage({firstCut:!current?.edit.clips.length});
      const latest = book.forVideo(video).chats[0];
      const next = latest.pinClip ? book.pin(video,message) : latest;
      if (!next.draft) book.change(video.id,next.id,{draft:message});
      attach({video:video.id,chat:next.id,setup});
    },
    send: (message, options) => {
      if (options?.firstCut) return startCut();
      if (!options?.fromPin) return append(message);
      resetContext();
      attach(undefined);
      const next = book.pin(video,message,options.pinClip);
      setPin({video:video.id,chat:next.id,message});
    },
  }));

  // Handing a reference to chat only prepares context. A different model,
  // mode or skill can invalidate that preview, but must never send without it.
  useEffect(()=>{
    if (!handoff || opened.current===handoff || !ready || hidden || range || draft || request) return;
    opened.current = handoff;
    void compose(chat.draft,'context');
  },[handoff,ready,hidden,range,draft,request,chat.draft]);

  // Wait for the editor's selection and range changes before taking the
  // snapshot. A reopened draft never triggers an automatic send.
  useEffect(() => {
    if (!pin) return;
    setPin(undefined);
    if (pin.video !== video.id || pin.chat !== chat.id || chat.draft !== pin.message || hidden) return;
    if (ready && !pinMoved) void compose(pin.message, 'send');
    else report('Your note is in chat. Check the selected shot and send when ready.');
  }, [pin]);

  // Only a foreground action in New video can start a brief. Never
  // dispatch on cold start, on a background import, or when reopening a draft.
  useEffect(() => {
    if (loading || !props.startBrief || !status || !current || busy) return;
    if (!canSend || hidden || request || chat.turns.length || chat.draft !== video.brief || current.edit.clips.length) {
      props.onBriefOpened?.();
      return;
    }
    // Loading the editor and its protections can register separate revisions.
    // Consume the brief only after the local save survives that handover.
    const {signal} = scope.current;
    // Pass the opt-in to this handoff alone. Reset or changing models
    // must never restore a sharing choice from the creation screen.
    void compose(chat.draft, pending?.review ? 'context' : 'send', pending).finally(() => {
      if (!signal.aborted) props.onBriefOpened?.();
    });
  }, [loading, props.startBrief, status, current, chat, hidden, busy, canSend, request]);

  const focus = (target: AgentTarget): void => {
    const live = getEditor();
    if (live?.project !== video.id || !live.assistant || !current || live.current()?.edit !== current.edit) return;
    if (draft && target.kind==='clip') return selectDraft(target.id);
    if (targetFrame(current.edit,target) !== undefined) live.assistant.focus(target);
  };
  const open = (id?: string): void => {
    attach(undefined);
    book.open(video.id, id);
    requestAnimationFrame(() => box.current?.focus());
  };
  const collapseContext = (): void => {
    setExpanded(false);
    box.current?.focus();
  };
  const extras = outgoing?.request.sharing;
  const included = [outgoing?.request.sceneLabels && 'scene labels', extras?.frames && 'stills', extras?.transcript && 'transcript',
    extras?.notes && 'notes', (extras?.history ?? continuing) && 'chat', outgoing?.request.reference && 'reference'].filter(Boolean);
  const step = working || (active && (active.dispatched ? 'Waiting for '+providerName(selected)+'…' :
    active.request.sharing.details && !active.request.revise && current && !hasContent(current.edit) && video.mediaIds.length ?
      'Inspecting footage on this Mac…' : 'Preparing your message…'));
  const revised = new Set(chat.turns.filter(t=>t.status==='applied' || t.status==='proposed').map(t=>t.revise?.turn));
  const reviewOpening = current?.edit.clips.length && editor?.snapshot && !comparison && !busy && !request && !handoff && !props.renderMotion ?
    async (note?:Turn) => {
      const signal=scope.current.signal;
      try {
        const origin=requireEditor();
        origin.assistant.pause();
        await origin.flush();
        if (signal.aborted) return;
        const live=requireEditor(), saved=live.current()!, shot=live.snapshot?.();
        if (!shot || origin.assistant!==live.assistant || saved.edit!==shot.edit) throw new ChatError('Reopen the cut to check the opening.');
        if (!note) setOpening({...shot,base:saved.base});
        else if (note.hook && note.project===live.project && note.conversation===chat.id && note.base===saved.base) live.seek?.(note.hook.frame);
        else throw new ChatError('The cut changed. Review the opening again.');
      } catch (error) {if (!signal.aborted) report(messageOf(error));}
    } : undefined;
  // This local action never promotes a read-only reply to an editable plan.
  const tryOpening = async (item:Turn, viewed?:Comparison) => {
    if (!item.hook || !item.range || busy || hidden || blocked || request || handoff || draft) return;
    const signal=scope.current.signal;
    setWorking(viewed ? 'Applying opening…' : 'Building preview…');
    report('');
    try {
      const origin=requireEditor();
      origin.assistant.pause();
      const disk=await api.project(video.id);
      signal.throwIfAborted();
      const live=requireEditor(), shot=live.snapshot?.();
      const {edit,base}=live.current()!;
      if (!shot || live.assistant!==origin.assistant || shot.edit!==edit ||
          viewed && (viewed.item!==item || canon(viewed.media)!==canon(disk.media))) {
        throw new ChatError('The preview changed. Review the opening again.');
      }
      const latest=book.forVideo(video).chats[0];
      const otherShot=[director.next(video.id)?.only,latest.pinClip].some(id=>id && id!==edit.clips[0]?.id);
      if (range && (range.from!==0 || range.to<item.range.to) || otherShot) {
        throw new ChatError('Clear your selection to preview the opening.');
      }
      const localRules=live.assistant.sourceRules();
      const before=viewed?.before ?? edit;
      const {after,changes}=openingPreview(shot,item.range.to);
      checkComparison({request:item,project:live.project,conversation:latest.id,base,selection:live.assistant.selection(),
        before,after,edit,disk:disk.edit,hash:disk.hash,sources:disk.media.filter(m=>!m.missing).map(m=>m.src),
        localRules,savedRules:disk.sourceRules});
      const verified=openingPreview({project:live.project,edit:disk.edit,media:disk.media,savedRules:disk.sourceRules},item.range.to);
      if (canon(after)!==canon(verified.after) || viewed && canon(viewed.after)!==canon(after)) {
        throw new ChatError('The cut changed. Review the opening again.');
      }
      director.check(video.id,before,after,edit.clips[0].id);
      if (!viewed) {
        setComparison({item,before,after,media:disk.media,openingChanges:changes,protections:JSON.stringify(localRules)});
        return;
      }
      await live.assistant.apply(before,after,live.assistant.selection(),signal);
      setComparison(undefined);
    } catch (error) {
      if (!signal.aborted) {
        setComparison(undefined);
        report(messageOf(error),{repair:error instanceof MaskConflict});
      }
    } finally {if (!signal.aborted) setWorking('');}
  };
  const fresh = (item:Turn) => !!current && (item.hook ? item.base===current.base :
    sameCut(item, {project:video.id, conversation:chat.id, base:current.base, selection, range}));
  const dismiss = (item:Turn) => {
    if (draft?.item.turn===item.turn) {resetContext();setComparison(undefined);}
    book.mark(item,'dismissed');
    director.discardQuestion(video.id,item.turn);
  };
  const delegate = (action:'choice'|'rest') => {
    const text = delegateMessage(action,question?.question);
    if (chat.draft || request || !ready) return append(text);
    void compose(text,'send');
  };
  // Directing stores the question in the verified exchange. Only move its standalone paragraph
  // into the live choice card. Earlier answers and the text sent as history stay intact.
  const pendingQuestion = !busy && !blocked && !props.renderMotion && question && previous?.turn === question.turn
    ? question.question : undefined;
  const inCard = pendingQuestion && (previous?.answer === pendingQuestion || previous?.answer.endsWith('\n\n' + pendingQuestion));
  // An unsaved first cut has no library cover. Only its active Recent row can borrow
  // the composited opening, with the same protection checks as the selected shot.
  const poster = draft && draft.item.project === video.id && !hasContent(draft.before) &&
    draftPoster?.dataset.video === video.id ? draftPoster : null;
  const shotSource = (selectedShot || poster) && current && !hidden && !protectionsChanged && !props.renderMotion ? editor?.snapshot?.() : undefined;
  const shotPreview = useMemo(() => draft && !protectionsChanged ? previewEdit(draft.after, draft.item) : undefined,
    [draft, protectionsChanged]);
  const still = (id?: string) => shotSource && id && <SelectedShot {...shotSource} clipId={id}
    edit={shotPreview ?? shotSource.edit} media={draft?.media ?? shotSource.media}/>;
  const thumbnail = still(selectedShot);
  const historyItems = chat.turns.map(item => {
    const text = item === previous && inCard ? item.answer.slice(0, -pendingQuestion.length).trimEnd() : item.answer;
    return <Answer key={item.turn} item={item} text={text} disabled={busy || !!props.renderMotion || !!item.hook && !reviewOpening} stale={!fresh(item)} edit={current?.edit}
      localCue={cue?.turn===item.turn && draft?.item.turn===item.turn && !protectionsChanged ? cue.text : undefined}
      viewing={draft?.item.turn===item.turn} earlier={item.status==='proposed' && revised.has(item.turn) && draft?.item.turn!==item.turn}
      onRestore={current?.base === item.base ? () => void review(item, 'restore') : undefined}
      onOpening={blocked || direction.locks.includes(current?.edit.clips[0]?.id ?? '') ? undefined : ()=>void tryOpening(item)}
      onFocus={() => item.hook ? void reviewOpening?.(item) : void review(item, 'focus')} onReview={() => void review(item, 'compare')} onDismiss={()=>dismiss(item)}
      onUndo={() => void review(item, 'undo')} onRepeat={() => append(item.message)}/>;
  });
  if (props.renderMotion && props.stage && !hidden) return <aside className="chat cue-panel cue-chat cue-motion-thread motion-studio" aria-label="Video conversation">
    {warning && <p className="cue-chat-error" role="alert">{warning}</p>}
    {props.renderMotion({chat,book,resume,pause,statusHost:props.statusHost,history:historyItems,stage:props.stage,onModel:props.onModel,enableFrames:()=>props.onEnableSharing('frames')})}
  </aside>;
  const details = draft ? 'Preview timeline' : current?.edit.clips.length ? 'Timeline' : 'Clip list';
  const contextLabel = extras && !extras.details ? 'Message only' : details;
  return <aside className="chat cue-panel cue-chat" hidden={hidden} aria-label="Video conversation">
    {poster && createPortal(still(shotPreview?.clips[0]?.id), poster)}
    {!hidden && props.statusHost && <EditProgress host={props.statusHost} stage={props.stage} step={step}
      last={previous} problem={problem?.message} current={!!previous && fresh(previous)} preview={!!draft}
      stop={active && !active.committing ? ()=>cancel(active) : undefined} undo={()=>previous && void review(previous,'undo')}
      review={()=>previous && void review(previous,'compare')}/>}
    <div className="cue-chat-top">
      <button className="cue-pill" title="Choose recordings for this video or import more" onClick={props.onMedia}>
        <IconMedia size={15} weight="regular"/>
        <span>Media <small>· {video.mediaIds.length}</small></span>
      </button>
      {props.onFind && <button className="cue-pill cue-chat-find" onClick={props.onFind} aria-label="Find a moment"
        title="Find a moment locally without sharing"><IconSearch size={15}/><span>Find a moment</span></button>}
      <button className="cue-pill cue-chat-styles" title="Reuse colors, typography and treatments" onClick={props.onStyles}>
        <IconStyle size={15} weight="regular"/>
        Saved looks{current?.edit.preset && ' · 1'}
      </button>
      <div className="cue-chat-tools">
        <button className="cue-icon" onClick={() => setHistory(true)} title="Reopen another conversation about this video" aria-label="Previous chats"><IconHistory size={18}/></button>
        <button className="cue-icon" onClick={() => open()} title="Start a fresh conversation. This cut, decisions and locks stay with the video." aria-label="New chat"><IconCompose size={17}/></button>
      </div>
    </div>
    {(warning || director.warning) && <div role="alert" className="cue-chat-error">{warning || director.warning}</div>}
    {blocked && <div role="alert" className="cue-chat-error">Cue couldn’t read the saved decisions and locks for this video.
      <button className="cue-pill" onClick={()=>director.reset(video.id)}>Reset decisions and locks</button>
    </div>}
    <div ref={list} className="cue-chat-scroll">
      <div className={'cue-chat-thread' + (!active && !chat.turns.length ? ' is-empty' : '')} role="log" aria-label="Conversation">
        {!chat.turns.length && !active && !question && <div className="cue-chat-start">
          {!video.mediaIds.length ? <>
            <h2>{current?.edit.scenes?.length ? 'Refine your animation' : 'Start with an idea or footage'}</h2>
            <p>Describe an animated title or logo below, or add a recording to edit.</p>
            <button className="cue-pill" onClick={props.onMedia}><IconPlus/>Add footage</button>
          </> : <>
            <h2>{current?.edit.clips.length ? 'What would you like to change?' : 'Ready for a first cut?'}</h2>
            <p>{current?.edit.clips.length ? 'Describe an edit or ask for feedback.' : 'Describe the video you want. Cue will build it on the timeline.'}</p>
            {!chat.draft && (current?.edit.clips.length ?
              <button className="cue-pill" disabled={!reviewOpening} onClick={() => void reviewOpening?.()}>Review opening</button> :
              <button className="cue-pill" onClick={startCut}>Make a first cut</button>)}
            {!chat.draft && <button className="cue-pill" onClick={() => {
              const message = matchVideoMessage({firstCut:!current?.edit.clips.length});
              if (ready) void compose(message, 'context');
              else append(message);
            }} title="Borrow the pacing or look of another video without adding it to the cut">Add reference</button>}
          </>}
        </div>}
        {historyItems}
        {!busy && !blocked && direction.mode==='direct' && (question || draft || previous && current && hasContent(current.edit)) && <div className="cue-question">
          {question && (inCard || previous?.turn !== question.turn) && <p>{question.question}</p>}
          <div className="cue-chat-actions">
            {question && replyPrompt && !chat.draft.includes(replyPrompt) && <button type="button" className="cue-primary"
              title="Quote this question in your draft and type your answer" onClick={()=>{if (draft) selectDraft();append(replyPrompt);}}>Answer<IconSend size={13}/></button>}
            {question && <button type="button" disabled={!!chat.draft || !!request || !!pending?.only}
              title="Send this question to Cue to decide it and stay in Direct with me" onClick={()=>delegate('choice')}>You decide</button>}
            <button type="button" disabled={!!chat.draft || !!request || !!pending?.only}
              title="Ask Cue to finish in Quick draft. Keep your locks and any open preview."
              onClick={()=>delegate('rest')}>Handle the rest</button>
          </div>
        </div>}
        {missedCut && <div className="cue-chat-actions">
          <button className="cue-pill cue-watch" disabled={!ready} onClick={startCut}>
            <IconPlay size={13}/>Make this cut
          </button>
        </div>}
        {active && chat.turns.at(-1)?.turn !== active.request.turn && <><UserMessage message={active.request.message}/>
          <div role="status" className="cue-chat-pending">
            <span aria-hidden="true"/>{active.coverage ? 'On this Mac · '+active.coverage : step}
          </div></>}
        {!active && status !== 'ready' && <Setup model={selected} status={status} onCheck={checkAgain} onManual={props.onManual}/>}
        {working && <div role="status">{working}</div>}
        {problem?.message && <div role="alert" className="cue-chat-error">{problem.message}
          {problem.repair && <div className="cue-chat-actions"><button className="cue-pill" onClick={props.onManual} title="Open the tracks to correct the privacy mask">Show tracks</button></div>}
        </div>}
      </div>
    </div>
    {!pinMoved && !protectionsChanged && !permissionChanged && request && <div className="cue-context-area" hidden={!expanded}>
      <MessageContext input={request} chat={chat} references={props.references} ready={outgoing} setReady={setOutgoing}
        onReferenceChange={handoff ? (reference,match)=>{
          if (!reference) return attach(undefined);
          const setup = {match,reference:reference.kind==='file' ? {...reference,frames:false} : reference};
          opened.current = setup;
          attach({video:video.id,chat:chat.id,setup});
        } : undefined}
        model={selected} onCollapse={collapseContext} onClose={()=>{attach(undefined);resetContext();}} onEnableSharing={choice => {
          props.onEnableSharing(choice);
          setRequest({...request, [choice === 'frames' ? 'allowFrames' : 'allowTranscript']:true});
        }}/>
    </div>}
    <div className="cue-direction-bar">
      <ModePicker compact mode={direction.mode} disabled={busy || blocked} onChange={mode=>{
        resetContext();
        director.update(video.id,{mode});
      }}/>
      <SkillPicker compact message={chat.draft} choice={choice} pinned={pinned} disabled={busy}
        onOpening={reviewOpening}
        onTiming={analyzers.length && !draft && current && hasContent(current.edit) && editor?.snapshot ? ()=>{
          editor.assistant?.pause();
          setTiming(editor.snapshot?.());
        } : undefined}
        onPin={lead=>director.pin(video.projectId,lead)} onChange={choice=>{
          resetContext();
          director.choose(video.id,{choice});
        }} shot={!!selectedShot} onPreview={(draft ?? current?.edit.clips.length) && !range && !chat.pinClip ? target=>{
          const only = target==='shot' ? selectedShot : undefined;
          if (draft && !only) selectDraft();
          director.choose(video.id,{only});
          append(only ? 'Preview this skill on the selected shot for review.' : 'Preview this skill on unlocked shots for review.');
        } : undefined}/>
      <button type="button" className="cue-choices-button" aria-label="Decisions and locks" disabled={blocked}
        title="Reopen a choice, review assumptions or unlock a shot" onClick={()=>setDecisions(true)}>
        <IconNotes size={15}/>{direction.decisions.length || direction.locks.length || ''}
      </button>
    </div>
    <form className="cue-composer" onSubmit={event => {event.preventDefault(); submit();}}>
      {handoff && !request && <div className="cue-chat-target">
        <button type="button" disabled={!ready || tooLong} onClick={()=>void compose(chat.draft,'context')}>Review reference</button>
        <button type="button" onClick={()=>attach(undefined)}>Remove reference</button>
      </div>}
      {pending?.only && !chat.pinClip && <div className="cue-chat-target">
        <button type="button" onClick={()=>focus({kind:'clip',id:pending.only!})}>{shotMoved ? 'Return to original shot' : 'This shot only'}</button>
        <button type="button" onClick={()=>{resetContext();director.choose(video.id,{only:undefined});}}>Clear limit</button>
      </div>}
      {pinMoved && <div className="cue-chat-target">
        <button type="button" onClick={() => {props.setRange(undefined); focus({kind:'clip',id:chat.pinClip!});}}>Return to pinned shot</button>
        <button type="button" onClick={() => book.change(video.id,chat.id,{pinClip:undefined})}>Clear pin</button>
      </div>}
      {draft && <div className="cue-chat-target">
        <button type="button" onClick={()=>shot ? selectDraft() : box.current?.focus()}
          title={shot ? 'Clear the shot limit and refine the full preview' : 'Describe a change to the preview in the player'}>
          {thumbnail}{shot ? 'Preview · Shot '+(draft.after.clips.findIndex(c=>c.id===shot)+1)+' only ×' : 'Refining preview'}
        </button>
      </div>}
      {!draft && (selection || range) && <div className="cue-chat-target">
        {selection && <span className="cue-selected-target"><button type="button" onClick={() => focus(selection)}>{thumbnail}Selected {selection.kind}
          {selection.kind==='clip' && current && ' · Shot '+(current.edit.clips.findIndex(c=>c.id===selection.id)+1)}</button>
          <button type="button" aria-label="Deselect" onClick={() => editor?.assistant?.deselect()}><IconClose size={14}/></button></span>}
        {range && <span>{time(range.from,current?.edit.fps ?? 30)}–{time(range.to,current?.edit.fps ?? 30)}</span>}
      </div>}
      {resume && motion && <div className="cue-chat-target">
        <button type="button" onClick={submit} title="Resume this brief. Choose any stills again before sharing.">
          Resume {resume.reference?'with reference':'draft'}</button>
        <button type="button" aria-label="Forget draft settings" title="Keep the text only" onClick={()=>pause(undefined)}><IconClose/></button>
      </div>}
      {tooLong && <p className="cue-chat-error" role="alert">Shorten your message to 16,000 characters before sending.</p>}
      <textarea ref={box} rows={2} maxLength={messageLimit} aria-label="Message Cue" placeholder={active ? 'Draft a follow-up…' : 'Message Cue…'}
        value={active ? active.nextDraft ?? '' : chat.draft} onChange={event => {
          const draft = event.target.value;
          // The submitted message is immutable. Keep the next draft separate,
          // even if it happens to be identical to the message in flight.
          if (active) active.nextDraft = draft;
          book.change(video.id, chat.id, draft ? {draft} : {draft,pinClip:undefined});
        }}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape' && expanded) collapseContext();
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {event.preventDefault(); submit();}
        }}/>
      <div className="cue-composer-tools">
        <button type="button" className="cue-icon" aria-label="Add media" title="Choose footage for this video or import more" onClick={props.onMedia}><IconPlus size={17}/></button>
        <ModelPicker value={selected.id} onChange={props.onModel} agents={agents} disabled={busy} compact onEffortChange={resetContext}/>
        {!active && <button type="button" className="cue-context-button" aria-label="Message context"
          aria-expanded={expanded} disabled={!ready || tooLong}
          title={'What Cue sees · ' + contextLabel + (included.length ? ' · ' + included.join(', ') : ' · Check what Cue sends. Stills and transcript start off.')}
          onClick={() => {
            if (!request) void compose(chat.draft, 'context');
            else setExpanded(!expanded);
          }}>
          <IconEye size={16}/><span>What Cue sees</span>{included.length > 0 && <b>+{included.length}</b>}
        </button>}
        {active ? <button type="button" disabled={active.committing} className="cue-icon cue-primary" aria-label="Stop request" title="Stop request"
          onClick={event => {
            // Cancelling makes this same control a submit button before the click finishes.
            event.preventDefault();
            cancel(active);
          }}><IconStop/></button> :
          <button className="cue-icon cue-primary" type="submit" aria-label={motion ? 'Review motion brief' : 'Send message'}
            title={motion ? 'Review motion brief' : 'Send to ' + providerName(selected) + ' (Enter)'} disabled={!motion && !canSend}><IconSend size={18}/></button>}
      </div>
    </form>
    {opening && <HookReview snapshot={opening} conversation={chat.id} model={selected} ready={ready} getEditor={getEditor}
      allowFrames={allowFrames} allowTranscript={allowTranscript} onEnableSharing={props.onEnableSharing} onClose={()=>setOpening(undefined)}
      onNote={(request,reply,origin)=>{book.recordHook(request,reply,origin);setOpening(undefined);}}/>}
    {timing && analyzers.length>0 && <TimingCheck snapshot={timing} tools={analyzers} getEditor={getEditor}
      onClose={()=>setTiming(undefined)}/>}
    {decisions && <Decisions video={video.id} edit={current?.edit} busy={busy} onClose={()=>{
      setDecisions(false);
      resetContext();
      requestAnimationFrame(()=>box.current?.focus());
    }} onUse={append}/>}
    {history && <ChatDialog title="Previous chats" onClose={() => setHistory(false)}>
      <div className="cue-chat-history">
        {chats.length === 1 && <p>No other chats for this video yet.</p>}
        {chats.slice(1).map((previous, index) => <button key={previous.id} data-chat={previous.id} onClick={() => open(previous.id)}>
          <b>{previous.turns[0]?.message || previous.draft || 'New chat'}</b>
          <small>Chat {chats.length - index - 1} · {previous.turns.length * 2} messages{previous.draft && ' · Draft'}</small>
        </button>)}
      </div>
    </ChatDialog>}
    {!protectionsChanged && draft && props.stage && createPortal(<DraftStage key={draft.item.turn} comparison={draft}
      previous={draft.previous} muted={props.muted} busy={busy} locks={direction.locks} selected={shot} onSelect={selectDraft}
      onUpdate={changes=>{
        resetContext();
        setComparison({...draft,item:book.updatePreview(draft.item,changes)});
      }}
      onDiscard={()=>dismiss(draft.item)}
      onKeep={lockOpening=>void review(draft.item,'apply',{viewed:draft,lockOpening})}
      onRefine={()=>box.current?.focus()} onAsk={(message,clip)=>{
        selectDraft(clip);
        const next = book.pin(video,message,clip,{keepConversation:true});
        setPin({video:video.id,chat:next.id,message});
      }}/>,props.stage)}
    {!protectionsChanged && !draft && comparison && <ComparisonDialog comparison={comparison} busy={busy} onClose={() => setComparison(undefined)}
      onApply={() => comparison.openingChanges ? void tryOpening(comparison.item,comparison) :
        void review(comparison.item, 'apply', {viewed:comparison})}/>}
  </aside>;
});
