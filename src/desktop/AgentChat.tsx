import React, {forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore} from 'react';
import {MODELS, type AgentTarget, type EditPolicy, type ModelId, type StudioModel} from '../../shared/assistant.ts';
import {canon} from '../../shared/comparison.ts';
import type {DesktopRequest} from '../../shared/desktopAgent.ts';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import type {ProviderAvailability, ProviderStatus} from '../../shared/providers.ts';
import {api} from '../api.ts';
import type {ChatHandle} from '../components/ChatPanel.tsx';
import type {EditorHandle} from '../components/EditView.tsx';
import {IconCheck, IconChevron, IconClose, IconCompose, IconHistory, IconPlay, IconPlus, IconSearch, IconSend, IconStop} from '../components/icons.tsx';
import {ChatBook, ChatError, appliedTarget, checkPreview, checkReview, mayApplySmall, noSharing, type ChatInput, type Turn} from './agentChat.ts';
import {ChatDialog, ComparisonDialog, RequestDialog, messageOf, policyNames, providerName, revoke, type Comparison, type Outgoing} from './AgentDialogs.tsx';
import {desktopApi} from './api.ts';
import './agentChat.css';

type Props = {
  video: DesktopVideo;
  hidden: boolean;
  getEditor: () => EditorHandle | null;
  onBusy: (busy: boolean) => void;
  model: ModelId;
  onModel: (model: ModelId) => void;
  policy: EditPolicy;
  onPolicy: (policy: EditPolicy) => void;
  onManual: () => void;
  onMedia: () => void;
  onFind?: () => void;
  onStyles: () => void;
  range?: DesktopRequest['range'];
  guidance?: string;
  allowFrames: boolean;
  allowTranscript: boolean;
  revision: number;
};

type Dispatch = {id: string; request: DesktopRequest; controller: AbortController};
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

function Answer({item, disabled, stale, onFocus, onReview, onDismiss, onRepeat, onUndo}: {
  item: Turn; disabled: boolean; stale: boolean; onFocus: (target: AgentTarget) => void;
  onReview: () => void; onDismiss: () => void; onRepeat: () => void; onUndo: () => void;
}): React.ReactElement {
  const model = MODELS.find(m => m.id === item.model)!;
  return <>
    <div className="cue-chat-user">{item.message}</div>
    <article className="cue-chat-answer">
      <div className="cue-chat-byline" data-provider={model.provider}>
        <svg viewBox="0 0 20 20" width="19" height="19" aria-hidden="true" stroke="currentColor" strokeLinecap="round" strokeWidth="2">
          <path d="M3 8v4m4-9v14m4-12v10m4-8v6m3-4v2"/>
        </svg>
        <b title={model.label}>{providerName(model)}</b>
        <time dateTime={new Date(item.date).toISOString()}>{new Date(item.date).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}</time>
      </div>
      <div className="cue-answer-text">{item.answer}</div>
      {item.status === 'proposed' && item.plan && <>
        <div className="cue-plan-label">{item.plan.title}{item.plan.summary && ' · ' + item.plan.summary}</div>
        {stale && <p className="cue-chat-caption">The cut or selection changed. Ask again to use the current cut.</p>}
        <div className="cue-chat-actions">
          <button disabled={disabled} className="cue-watch" onClick={onReview}><IconPlay size={13}/>Watch change</button>
          <button disabled={disabled} onClick={onRepeat}>Ask again</button>
          <button disabled={disabled} onClick={onDismiss}>Dismiss</button>
        </div>
      </>}
      {item.status === 'applied' && <div className="cue-chat-actions">
        <span><IconCheck size={14}/>Applied</span>
        {item.target && <button className="cue-watch" onClick={() => onFocus(item.target!)}><IconPlay size={13}/>Watch change</button>}
        <button disabled={disabled} onClick={onUndo}>Undo</button>
      </div>}
      {item.status === 'dismissed' && <p className="cue-chat-caption">Suggestion dismissed</p>}
      {item.status === 'undone' && <p className="cue-chat-caption">Undone</p>}
      {!item.plan && item.target && <div className="cue-chat-actions">
        <button className="cue-watch" onClick={() => onFocus(item.target!)}><IconPlay size={13}/>Show {item.target.kind}</button>
      </div>}
    </article>
  </>;
}

export const AgentChat = forwardRef<ChatHandle, Props>((props, ref) => {
  const {video, hidden, getEditor, onBusy, model, policy = 'Review', revision, range, guidance, allowFrames, allowTranscript} = props;
  const [book] = useState(() => new ChatBook());
  const {chats, warning} = useSyncExternalStore(book.subscribe, () => book.forVideo(video));
  const chat = chats[0];
  const [agents, setAgents] = useState<ProviderAvailability>();
  const [check, checkAgain] = useReducer(count => count + 1, 0);
  const selected = MODELS.find(m => m.id === model)!;
  const status = agents?.[selected.provider];
  const [history, setHistory] = useState(false);
  const [request, setRequest] = useState<ChatInput & {protections: string}>();
  const [comparison, setComparison] = useState<Comparison & {protections: string}>();
  const [working, setWorking] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const address = JSON.stringify([video.id, chat.id]);
  const problem = problems[address];
  const report = (message: string, key = address): void => setProblems(values => ({...values, [key]:message}));
  const [sending, setSending] = useState<Dispatch[]>([]);
  const active = sending.find(job => job.request.project === video.id && job.request.conversation === chat.id);
  const busy = !!active || !!working;
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const scope = useRef(new AbortController());
  const editor = getEditor();
  const current = editor?.project === video.id ? editor.current() : null;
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

  const cancel = (job: Dispatch): void => {
    job.controller.abort();
    revoke(job.id);
    book.restoreDraft(job.request);
    setSending(jobs => jobs.filter(entry => entry !== job));
    report('Request stopped. Your draft is still here.', JSON.stringify([job.request.project, job.request.conversation]));
  };
  useLayoutEffect(() => {
    for (const job of sending) {
      if (job.request.sharing.frames && !allowFrames || job.request.sharing.transcript && !allowTranscript) cancel(job);
    }
  }, [sending, allowFrames, allowTranscript]);

  useEffect(() => onBusy(busy), [busy, onBusy]);
  useLayoutEffect(() => {
    if (list.current && !hidden) list.current.scrollTop = list.current.scrollHeight;
  }, [chat.id, chat.turns, hidden, busy, problem, status]);

  const append = (message: string): void => {
    setRequest(undefined);
    const draft = chat.draft && chat.draft !== message ? chat.draft + '\n' + message : message;
    book.change(video.id, chat.id, {draft});
    requestAnimationFrame(() => box.current?.focus());
  };
  useImperativeHandle(ref, () => ({send:append}));

  const requireEditor = (): EditorHandle & {assistant: NonNullable<EditorHandle['assistant']>} => {
    const live = getEditor();
    if (live?.project !== video.id || !live.assistant || !live.current()) throw new ChatError('Open this video in the editor first.');
    if (!live.canLeave()) throw new ChatError('Resolve the save conflict in the editor first.');
    return {...live, assistant:live.assistant};
  };

  const review = async (item: Turn, action: 'compare' | 'apply' | 'undo', options: {viewed?: Comparison; automatic?: Dispatch} = {}): Promise<void> => {
    if (item.project !== video.id || item.conversation !== chat.id) return;
    const {viewed, automatic} = options;
    const lifetime = scope.current.signal;
    const signal = automatic ? AbortSignal.any([lifetime, automatic.controller.signal]) : lifetime;
    setWorking(action === 'undo' ? 'Undoing…' : action === 'apply' ? 'Applying…' : 'Checking the cut…');
    report('');
    try {
      const origin = requireEditor();
      const record = await api.turn(item.project, item.turn);
      signal.throwIfAborted();
      if (!record.after) throw new ChatError('This suggestion is incomplete. Ask again.');
      const disk = await api.project(item.project);
      signal.throwIfAborted();
      const live = requireEditor();
      if (live.assistant !== origin.assistant || viewed && canon(viewed.after) !== canon(record.after)) {
        throw new ChatError('The review changed. Open the comparison again.');
      }
      const {edit, base} = live.current()!;
      const target = live.assistant.selection();
      const localRules = live.assistant.sourceRules();
      const undo = action === 'undo';
      const before = undo ? record.after : record.before;
      const after = checkReview({
        request:undo ? {...item, base, selection:target, range} : item, project:live.project, base, selection:target, range,
        edit, before, after:undo ? record.before : record.after, disk:disk.edit, hash:disk.hash,
        sources:disk.media.map(media => media.src), localRules, savedRules:disk.sourceRules,
      });
      if (action === 'compare') {
        live.assistant.pause();
        setComparison({item, media:disk.media, before, after, protections:JSON.stringify(localRules)});
        return;
      }
      if (!undo && policy === 'Ask') throw new ChatError('Advice only is on. Change edit approval to apply this suggestion.');
      const cue = undo ? undefined : appliedTarget(before, after, item.target);
      await live.assistant.apply(before, after, target, signal);
      book.mark(item, undo ? 'undone' : 'applied', cue);
      if (!signal.aborted) setComparison(undefined);
    } catch (error) {
      if (!signal.aborted) {
        setComparison(undefined);
        report(messageOf(error));
      }
    } finally {
      if (!lifetime.aborted) setWorking('');
    }
  };

  const prepare = async (): Promise<void> => {
    if (busy || request || !chat.draft.trim() || hidden || status !== 'ready' || !video.mediaIds.length) return;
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
      setRequest({video, chat, model, policy, base:live.current()!.base, selection:target, range, guidance,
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
      if (status !== 'ready' || input.project !== video.id || input.conversation !== chat.id || chat.draft !== input.message ||
        model !== input.model || policy !== input.policy || live.current()!.base !== input.base ||
        canon(live.assistant.selection()) !== canon(input.selection) || canon(range) !== canon(input.range) ||
        request?.protections !== JSON.stringify(live.assistant.sourceRules()) ||
        input.sharing.frames && !allowFrames || input.sharing.transcript && !allowTranscript) {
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
      const item = book.receive(input, reply);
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
    if (editor?.project === video.id) editor.assistant?.focus(target);
  };
  const open = (id?: string): void => {
    book.open(video.id, id);
    requestAnimationFrame(() => box.current?.focus());
  };
  const canReview = !!chat.draft.trim() && !!video.mediaIds.length && status === 'ready' && !busy;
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
        Styles{video.styleId && ' · 1'}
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
            <h2>Start with your footage</h2>
            <p>Keep your idea here and add a recording to make the first cut.</p>
            <button className="cue-pill" onClick={props.onMedia}><IconPlus/>Add footage</button>
          </> : <>
            <h2>{chat.draft ? 'Ready to review?' : 'What would you like to change?'}</h2>
            <p>Choose what to share and review your message before sending it to {providerName(selected)}.</p>
            {!chat.draft && <button className="cue-pill" onClick={() => append(current?.edit.clips.length ?
              'Tighten the opening' : 'Suggest a first cut')}>{current?.edit.clips.length ? 'Tighten the opening' : 'Suggest a first cut'}</button>}
          </>}
        </div>}
        {chat.turns.map(item => <Answer key={item.turn} item={item} disabled={busy}
          stale={!!current && (item.base !== current.base || canon(selection) !== canon(item.selection) || canon(range) !== canon(item.range))}
          onFocus={focus} onReview={() => void review(item, 'compare')} onDismiss={() => book.mark(item, 'dismissed')}
          onUndo={() => void review(item, 'undo')} onRepeat={() => append(item.message)}/>)}
        {active && chat.turns.at(-1)?.turn !== active.request.turn && <><div className="cue-chat-user">{active.request.message}</div>
          <div role="status">{providerName(MODELS.find(m => m.id === active.request.model)!)} is working…</div></>}
        {!active && status !== 'ready' && <Setup model={selected} status={status} onCheck={checkAgain} onManual={props.onManual}/>}
        {working && <div role="status">{working}</div>}
        {problem && <div role="alert" className="cue-chat-error">{problem}</div>}
      </div>
    </div>
    <form className="cue-composer" onSubmit={event => {event.preventDefault(); void prepare();}}>
      {(selection || range) && <div className="cue-chat-target">
        {selection && <><button type="button" onClick={() => focus(selection)}>Selected {selection.kind}</button>
          <button type="button" aria-label="Deselect" onClick={() => editor?.assistant?.deselect()}><IconClose size={14}/></button></>}
        {range && <span>{time(range.from,current?.edit.fps ?? 30)}–{time(range.to,current?.edit.fps ?? 30)}</span>}
      </div>}
      <textarea ref={box} rows={2} maxLength={16000} readOnly={busy} aria-label="Message Cue" placeholder={active ? 'Waiting for a reply…' : 'Ask Cue to edit…'}
        value={active ? '' : chat.draft} onChange={event => book.change(video.id,chat.id,{draft:event.target.value})}
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {event.preventDefault(); void prepare();}
        }}/>
      <div className="cue-composer-tools">
        <button type="button" className="cue-icon" aria-label="Add media" title="Add media" onClick={props.onMedia}><IconPlus size={17}/></button>
        <label className="cue-chat-select" title={providerName(selected) + ' · ' + selected.label}>
          <span>{selected.provider} {selected.label}</span><IconChevron size={13}/>
          <select aria-label="Model" value={model} disabled={busy} onChange={event => props.onModel(event.target.value as ModelId)}>
            {MODELS.map(item => <option key={item.id} value={item.id}>{providerName(item)} · {item.label} · {agents ? statusNames[agents[item.provider]] : 'Checking…'}</option>)}
          </select>
        </label>
        <label className="cue-chat-select" title={policyNames[policy]}>
          <span>{policyNames[policy]}</span><IconChevron size={13}/>
          <select aria-label="Edit approval" value={policy} disabled={busy} onChange={event => props.onPolicy(event.target.value as EditPolicy)}>
            {Object.entries(policyNames).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {active ? <button type="button" className="cue-icon cue-primary" aria-label="Stop request" title="Stop request" onClick={() => cancel(active)}><IconStop/></button> :
          <button className="cue-icon cue-primary" type="submit" aria-label="Review request" title="Review request (Enter)" disabled={!canReview}><IconSend size={18}/></button>}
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
    {!protectionsChanged && request && <RequestDialog input={request} model={selected} onClose={() => setRequest(undefined)} onSend={data => void send(data)}/>}
    {!protectionsChanged && comparison && <ComparisonDialog comparison={comparison} busy={busy} onClose={() => setComparison(undefined)}
      onApply={policy === 'Ask' ? undefined : () => void review(comparison.item, 'apply', {viewed:comparison})}/>}
  </aside>;
});
