import {isMotionRequest} from '../../shared/motionBrief.ts';
import {recordingSources} from '../../shared/visuals.ts';
import React, {forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore} from 'react';
import {MODELS, targetFrame, type AgentTarget, type EditPolicy, type ModelId, type StudioModel} from '../../shared/assistant.ts';
import {canon} from '../../shared/comparison.ts';
import {sharesFrames, type DesktopRequest} from '../../shared/desktopAgent.ts';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import type {ProviderAvailability, ProviderStatus} from '../../shared/providers.ts';
import type {EditDoc} from '../../shared/types.ts';
import {api, onEvent} from '../api.ts';
import type {ChatHandle} from '../components/ChatPanel.tsx';
import type {EditorHandle} from '../components/EditView.tsx';
import {IconCheck, IconChevron, IconClose, IconCompose, IconHistory, IconPlay, IconPlus, IconSearch, IconSend, IconStop} from '../components/icons.tsx';
import {
  ChatBook, ChatError, MaskConflict, appliedTarget, canFocus, checkPreview, checkRestore, checkReview, checkWatch,
  matchVideoMessage, mayApplySmall, noSharing, sameCut, selectionAvailable, type ChatInput, type Turn,
} from './agentChat.ts';
import {ChatDialog, ComparisonDialog, RequestDialog, messageOf, policyNames, providerName, revoke, type Comparison, type Outgoing} from './AgentDialogs.tsx';
import {desktopApi} from './api.ts';
import './agentChat.css';

type Props = {
  video: DesktopVideo;
  references?: Pick<DesktopVideo, 'id' | 'title'>[];
  hidden: boolean;
  getEditor: () => EditorHandle | null;
  onBusy: (busy: boolean) => void;
  model: ModelId;
  onModel: (model: ModelId) => void;
  policy: EditPolicy;
  onPolicy: (policy: EditPolicy) => void;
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

type Dispatch = {id: string; request: DesktopRequest; controller: AbortController};
type Problem = {message: string; repair?: boolean};
const messageLimit = 16000;
const statusNames = {missing:'Not installed', 'signed-out':'Sign in', ready:'Ready', unknown:'Check required'};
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
      <button className="cue-pill" onClick={onManual}>Edit manually</button>
    </div>
  </div>;
}

function Answer({item, disabled, stale, edit, onRestore, onFocus, onReview, onDismiss, onRepeat, onUndo}: {
  item: Turn; disabled: boolean; stale: boolean; edit?: EditDoc; onRestore?: () => void; onFocus: () => void;
  onReview: () => void; onDismiss: () => void; onRepeat: () => void; onUndo: () => void;
}): React.ReactElement {
  const model = MODELS.find(m => m.id === item.model)!;
  const proposed = !!item.plan && item.status === 'proposed';
  const applied = !!item.plan && item.status === 'applied';
  const advice = !item.plan && !!item.target;
  // Resolving the focus frame of a drawing can inspect every caption. Skip it while typing.
  const watch = useMemo(() => applied && !!edit && !!item.target && canFocus(edit, item.target), [applied, edit, item]);
  const available = useMemo(() => proposed && stale && !!edit && selectionAvailable(edit, item), [proposed, stale, edit, item]);
  const restore = available && onRestore;
  const outdated = (stale && (proposed || advice)) || (applied && !watch);
  const retry = item.regenerate !== undefined || outdated;
  return <>
    <div className="cue-chat-user">{item.message}</div>
    <article className="cue-chat-answer">
      <div className="cue-chat-byline" data-provider={model.provider}>
        <svg viewBox="0 0 20 20" width="19" height="19" aria-hidden="true" stroke="currentColor" strokeLinecap="round" strokeWidth="2">
          <path d="M3 8v4m4-9v14m4-12v10m4-8v6m3-4v2"/>
        </svg>
        <b title={item.policy ? model.label + ' · ' + policyNames[item.policy] : model.label}>{providerName(model)}</b>
        <time dateTime={new Date(item.date).toISOString()}>{new Date(item.date).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}</time>
      </div>
      <div className="cue-answer-text">{item.answer}</div>
      {proposed && item.plan && <div className="cue-plan-label">{item.plan.title}{item.plan.summary && ' · ' + item.plan.summary}</div>}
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
      {item.status === 'dismissed' && <p className="cue-chat-caption">Suggestion dismissed</p>}
      {item.status === 'undone' && <p className="cue-chat-caption">Undone</p>}
    </article>
  </>;
}

export const AgentChat = forwardRef<ChatHandle, Props>((props, ref) => {
  const {video, hidden, getEditor, onBusy, model, policy = 'Review', revision, range, guidance, allowFrames, allowTranscript} = props;
  const [book] = useState(() => new ChatBook());
  const {chats, warning} = useSyncExternalStore(book.subscribe, () => book.forVideo(video));
  const chat = chats[0];
  const tooLong = chat.draft.length > messageLimit;
  const [agents, setAgents] = useState<ProviderAvailability>();
  const [check, checkAgain] = useReducer(count => count + 1, 0);
  const [history, setHistory] = useState(false);
  const [request, setRequest] = useState<ChatInput & {protections: string; firstCut: boolean; cut: string; usedSources: Set<string>}>();
  const [comparison, setComparison] = useState<Comparison & {protections: string}>();
  const [working, setWorking] = useState('');
  const [problems, setProblems] = useState<Record<string, Problem>>({});
  const address = JSON.stringify([video.id, chat.id]);
  const problem = problems[address];
  const report = (message: string, options: {key?: string; repair?: boolean} = {}): void =>
    setProblems(values => ({...values, [options.key ?? address]:{message, repair:options.repair}}));
  const [sending, setSending] = useState<Dispatch[]>([]);
  const active = sending.find(job => job.request.project === video.id && job.request.conversation === chat.id);
  const selected = MODELS.find(m => m.id === (active?.request.model ?? model))!;
  const selectedPolicy = active?.request.policy ?? policy;
  const status = agents?.[selected.provider];
  const busy = !!active || !!working;
  const canReview = !tooLong && !!chat.draft.trim() && !!video.mediaIds.length && status === 'ready' && !busy;
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const scope = useRef(new AbortController());
  const editor = getEditor();
  const current = editor?.project === video.id ? editor.current() : null;
  const motion = props.onMotion && !busy && !tooLong && !!chat.draft.trim() && policy !== 'Ask' &&
    (!video.mediaIds.length || isMotionRequest(chat.draft));
  const submitDraft = () => motion ? props.onMotion?.(chat.draft) : void prepare();

  const selection = current ? editor?.assistant?.selection() ?? null : null;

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

  // Changing tools invalidates local approval and automatic edits. An already
  // sent answer can still arrive and be filed in the chat it came from.
  const context = canon([video.id, video.mediaIds, chat.id, hidden, revision, range, guidance, model, policy, allowFrames, allowTranscript]);
  // A sibling can protect shared footage without changing this cut or its selection.
  const approval = request ?? comparison;
  const protectionsChanged = !!approval && approval.protections !== JSON.stringify(current ? editor?.assistant?.sourceRules() : null);
  useLayoutEffect(() => {
    if (protectionsChanged && (request?.video.id ?? comparison?.item.project) === video.id)
      report('Privacy rules changed. Review again to check for protected footage.');
    const lifetime = new AbortController();
    scope.current = lifetime;
    setWorking('');
    setRequest(undefined);
    setComparison(undefined);
    setHistory(false);
    return () => lifetime.abort();
  }, [context, protectionsChanged]);

  // The example may live outside the selected recordings, so a new mask on
  // that file need not change the current editor's own rules.
  useEffect(() => {
    if (!comparison?.example) return;
    return onEvent(event => {
      if (event.type === 'resync' || (event.type === 'protection' && event.project === video.projectId)) {
        setComparison(undefined);
      }
    });
  },[comparison,video.projectId]);

  const cancel = (job: Dispatch): void => {
    job.controller.abort();
    revoke(job.id);
    book.cancel(job.request);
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
  }, [chat.id, chat.turns, hidden, busy, problem, status]);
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
  }, [hidden]);

  const append = (message: string): void => {
    setRequest(undefined);
    const latest = book.forVideo(video).chats[0];
    if (latest.id !== chat.id) return;
    const alreadyIncluded = latest.draft === message || latest.draft.endsWith('\n' + message);
    if (!alreadyIncluded) {
      const draft = latest.draft ? latest.draft + '\n' + message : message;
      book.change(video.id, chat.id, {draft});
    }
    requestAnimationFrame(() => box.current?.focus());
  };
  useImperativeHandle(ref, () => ({send:append}));

  const requireEditor = (): EditorHandle & {assistant: NonNullable<EditorHandle['assistant']>} => {
    const live = getEditor();
    if (live?.project !== video.id || !live.assistant || !live.current()) throw new ChatError('Open this video in the editor first.');
    if (!live.canLeave()) throw new ChatError('Resolve the save conflict in the editor first.');
    return {...live, assistant:live.assistant};
  };

  const review = async (item: Turn, action: 'compare' | 'apply' | 'undo' | 'focus' | 'restore', options: {viewed?: Comparison; automatic?: Dispatch} = {}): Promise<void> => {
    if (hidden || item.regenerate !== undefined || item.project !== video.id || item.conversation !== book.forVideo(video).chats[0].id) return;
    const {viewed, automatic} = options;
    const lifetime = scope.current.signal;
    const signal = automatic ? AbortSignal.any([lifetime, automatic.controller.signal]) : lifetime;
    setWorking(action === 'undo' ? 'Undoing…' : action === 'apply' ? 'Applying…' : 'Checking the cut…');
    report('');
    try {
      const origin = requireEditor();
      const watching = action === 'focus' && item.status === 'applied';
      const proposal = item.plan && !watching ? await api.turn(item.project, item.turn) : undefined;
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
      const before = item.status === 'applied' ? record.after : record.before;
      const comparison = {...snapshot, before, after:undo ? record.before : record.after};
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
      if (action === 'compare') {
        live.assistant.pause();
        setComparison({item, example, media:disk.media, before, after, protections:JSON.stringify(localRules)});
        return;
      }
      if (!undo && (policy === 'Ask' || item.policy === 'Ask')) throw new ChatError('Advice only is on. Change edit approval to apply this suggestion.');
      const cue = undo ? undefined : appliedTarget(before, after, item.target);
      await live.assistant.apply(before, after, target, signal);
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

  const prepare = async (): Promise<void> => {
    if (!canReview || request || hidden) return;
    const signal = scope.current.signal;
    report('');
    setWorking('Saving your cut…');
    try {
      const origin = requireEditor();
      const target = origin.assistant.selection();
      await origin.flush();
      signal.throwIfAborted();
      const live = requireEditor();
      if (live.assistant !== origin.assistant || canon(target) !== canon(live.assistant.selection())) throw new ChatError('The selection changed. Review again.');
      // Local checks leave the composer editable. If the creator continued
      // typing during a save, keep the newer draft and wait for another review.
      if (book.forVideo(video).chats[0].draft !== chat.draft) return;
      const {edit, base} = live.current()!;
      setRequest({video, chat, model, policy, base, selection:target, range, guidance, firstCut:!edit.clips.length, cut:canon(edit),
        usedSources:recordingSources(edit),
        allowFrames, allowTranscript, sharing:noSharing, protections:JSON.stringify(live.assistant.sourceRules())});
    } catch (error) {
      if (!signal.aborted) report(messageOf(error));
    } finally {
      if (!signal.aborted) setWorking('');
    }
  };

  const send = async ({request: input, preview}: Outgoing): Promise<void> => {
    const signal = scope.current.signal;
    setRequest(undefined);
    try {
      signal.throwIfAborted();
      checkPreview(input, preview);
      const live = requireEditor();
      const {edit, base} = live.current()!;
      const latest = book.forVideo(video).chats[0];
      if (status !== 'ready' || latest.draft !== input.message || model !== input.model || policy !== input.policy ||
        !sameCut(input, {project:live.project, conversation:latest.id, base, selection:live.assistant.selection(), range}) ||
        request?.cut !== canon(edit) || request.protections !== JSON.stringify(live.assistant.sourceRules()) ||
        sharesFrames(input) && !allowFrames || input.sharing.transcript && !allowTranscript) {
        throw new ChatError('The request changed. Review it again before sending.');
      }
    } catch (error) {
      revoke(preview.id);
      report(messageOf(error));
      return;
    }
    const job = {id:preview.id, request:input, controller:new AbortController()};
    setSending(jobs => [...jobs, job]);
    try {
      const reply = await desktopApi.send(job.id, job.controller.signal);
      if (job.controller.signal.aborted) return;
      const item = book.receive(input, reply, preview.playback);
      if (!signal.aborted && mayApplySmall(input, reply)) await review(item, 'apply', {automatic:job});
    } catch (error) {
      if (job.controller.signal.aborted) return;
      const text = messageOf(error);
      const unavailable = /isn’t on this Mac|not installed/i.test(text) ? 'missing' :
        /sign in|sign-in|login|expired (?:token|session)/i.test(text) ? 'signed-out' : undefined;
      if (unavailable) setAgents(known => known && {...known, [selected.provider]:unavailable});
      report(unavailable ? 'Your draft is still here. Review it again after setup.' : text);
    } finally {
      setSending(jobs => jobs.filter(entry => entry !== job));
    }
  };

  const focus = (target: AgentTarget): void => {
    const live = getEditor();
    if (live?.project !== video.id || !live.assistant || !current || live.current()?.edit !== current.edit) return;
    if (canon(target) === canon(live.assistant.selection())) live.assistant.focus(target);
  };
  const open = (id?: string): void => {
    book.open(video.id, id);
    requestAnimationFrame(() => box.current?.focus());
  };
  return <aside className="chat cue-panel cue-chat" hidden={hidden} aria-label="Video conversation">
    <div className="cue-chat-top">
      <button className="cue-pill" onClick={props.onMedia}>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.1">
          <rect x="2" y="1.8" width="12" height="12.4" rx="2"/><path d="M5 2v12m6-12v12M2 5h3m6 0h3M2 8h12M2 11h3m6 0h3"/>
        </svg>
        Media · {video.mediaIds.length}
      </button>
      {props.onFind && <button className="cue-pill cue-chat-find" onClick={props.onFind} aria-label="Find a moment"
        title="Find a moment locally without sharing"><IconSearch size={15}/><span>Find a moment</span></button>}
      <button className="cue-pill cue-chat-styles" onClick={props.onStyles}>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round">
          <path d="m7 6 4.2-4.2a1.9 1.9 0 0 1 2.7 2.7L9.7 8.7m-5-4.6 7.2 7.2-2 2-7.2-7.2zM3.8 7.2 1 10l2.5 1.3.9 2.6 2.8.8 1.7-2.3"/>
        </svg>
        Styles{current?.edit.preset && ' · 1'}
      </button>
      <div className="cue-chat-tools">
        <button className="cue-icon" onClick={() => setHistory(true)} title="Previous chats" aria-label="Previous chats"><IconHistory size={18}/></button>
        <button className="cue-icon" onClick={() => open()} title="New chat" aria-label="New chat"><IconCompose size={17}/></button>
      </div>
    </div>
    {warning && <div role="alert" className="cue-chat-error">{warning}</div>}
    <div ref={list} className="cue-chat-scroll">
      <div className="cue-chat-thread" role="log" aria-label="Conversation">
        {!chat.turns.length && !active && <div className="cue-chat-start">
          {!video.mediaIds.length ? <>
            <h2>{current?.edit.scenes?.length ? 'Refine your animation' : 'Start with an idea or footage'}</h2>
            <p>Describe a graphic, add your logo or import a recording.</p>
            {props.onMotion && <button className="cue-pill" onClick={()=>props.onMotion?.(chat.draft)}>Motion graphics</button>}
            <button className="cue-pill" onClick={props.onMedia}><IconPlus/>Add footage</button>
          </> : <>
            <h2>{chat.draft ? 'Ready to review?' : 'What would you like to change?'}</h2>
            <p>Choose what to share and review your message before sending it to {providerName(selected)}.</p>
            {!chat.draft && <button className="cue-pill" onClick={() => append(current?.edit.clips.length ?
              'Tighten the opening' : 'Suggest a first cut')}>{current?.edit.clips.length ? 'Tighten the opening' : 'Suggest a first cut'}</button>}
            {!chat.draft && <button className="cue-pill" onClick={() =>
              append(matchVideoMessage({firstCut:!current?.edit.clips.length}))}>Match a video</button>}
          </>}
        </div>}
        {chat.turns.map(item => {
          const stale = !current || !sameCut(item, {project:video.id, conversation:chat.id, base:current.base, selection, range});
          return <Answer key={item.turn} item={item} disabled={busy} stale={stale} edit={current?.edit}
            onRestore={current?.base === item.base ? () => void review(item, 'restore') : undefined}
            onFocus={() => void review(item, 'focus')} onReview={() => void review(item, 'compare')} onDismiss={() => book.mark(item, 'dismissed')}
            onUndo={() => void review(item, 'undo')} onRepeat={() => append(item.message)}/>;
        })}
        {active && chat.turns.at(-1)?.turn !== active.request.turn && <><div className="cue-chat-user">{active.request.message}</div>
          <div role="status">{active.request.reference && 'Reference checked · '}{providerName(selected)} is working…</div></>}
        {!active && status !== 'ready' && <Setup model={selected} status={status} onCheck={checkAgain} onManual={props.onManual}/>}
        {working && <div role="status">{working}</div>}
        {problem?.message && <div role="alert" className="cue-chat-error">{problem.message}
          {problem.repair && <div className="cue-chat-actions"><button className="cue-pill" onClick={props.onManual}>Edit timeline</button></div>}
        </div>}
      </div>
    </div>
    <form className="cue-composer" onSubmit={event => {event.preventDefault(); submitDraft();}}>
      {(selection || range) && <div className="cue-chat-target">
        {selection && <><button type="button" onClick={() => focus(selection)}>Selected {selection.kind}</button>
          <button type="button" aria-label="Deselect" onClick={() => editor?.assistant?.deselect()}><IconClose size={14}/></button></>}
        {range && <span>{time(range.from,current?.edit.fps ?? 30)}–{time(range.to,current?.edit.fps ?? 30)}</span>}
      </div>}
      {tooLong && <p className="cue-chat-error" role="alert">Shorten your message to 16,000 characters before reviewing.</p>}
      <textarea ref={box} rows={2} maxLength={messageLimit} readOnly={!!active} aria-label="Message Cue" placeholder={active ? 'Waiting for a reply…' : 'Ask Cue to edit…'}
        value={active ? '' : chat.draft} onChange={event => book.change(video.id,chat.id,{draft:event.target.value})}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {event.preventDefault(); submitDraft();}
        }}/>
      <div className="cue-composer-tools">
        <button type="button" className="cue-icon" aria-label="Add media" title="Add media" onClick={props.onMedia}><IconPlus size={17}/></button>
        <label className="cue-chat-select" title={providerName(selected) + ' · ' + selected.label}>
          <span>{selected.provider} {selected.label}</span><IconChevron size={13}/>
          <select aria-label="Model" value={selected.id} disabled={busy} onChange={event => props.onModel(event.target.value as ModelId)}>
            {MODELS.map(item => <option key={item.id} value={item.id}>{providerName(item)} · {item.label} · {agents ? statusNames[agents[item.provider]] : 'Checking…'}</option>)}
          </select>
        </label>
        <label className="cue-chat-select" title={policyNames[selectedPolicy]}>
          <span>{policyNames[selectedPolicy]}</span><IconChevron size={13}/>
          <select aria-label="Edit approval" value={selectedPolicy} disabled={busy} onChange={event => props.onPolicy(event.target.value as EditPolicy)}>
            {Object.entries(policyNames).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {active ? <button type="button" className="cue-icon cue-primary" aria-label="Stop request" title="Stop request"
          onClick={event => {
            // Cancelling makes this same control a submit button before the click finishes.
            event.preventDefault();
            cancel(active);
          }}><IconStop/></button> :
          <button className="cue-icon cue-primary" type="submit" aria-label="Review request" title={motion?"Review motion brief":"Review request (Enter)"} disabled={!motion && !canReview}><IconSend size={18}/></button>}
      </div>
    </form>
    {history && <ChatDialog title="Previous chats" onClose={() => setHistory(false)}>
      <div className="cue-chat-history">
        {chats.length === 1 && <p>No other chats for this video yet.</p>}
        {chats.slice(1).map((previous, index) => <button key={previous.id} data-chat={previous.id} onClick={() => open(previous.id)}>
          <b>{previous.turns[0]?.message || previous.draft || 'New chat'}</b>
          <small>Chat {chats.length - index - 1} · {previous.turns.length * 2} messages{previous.draft && ' · Draft'}</small>
        </button>)}
      </div>
    </ChatDialog>}
    {!protectionsChanged && request && <RequestDialog input={request} references={props.references} model={selected} onClose={() => setRequest(undefined)} onSend={data => void send(data)}/>}
    {!protectionsChanged && comparison && <ComparisonDialog comparison={comparison} busy={busy} onClose={() => setComparison(undefined)}
      onApply={policy === 'Ask' ? undefined : () => void review(comparison.item, 'apply', {viewed:comparison})}/>}
  </aside>;
});
