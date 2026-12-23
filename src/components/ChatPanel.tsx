import React, {forwardRef, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {EditDoc} from '../../shared/types.ts';
import {EFFORTS, MODELS, ROLES, type AgentReply, type AgentRole, type AgentTarget, type ChatOptions, type EditPolicy, type Effort, type IdeaSuggestion, type ModelId, type Suggestion} from '../../shared/assistant.ts';
import {api, chatStream} from '../api.ts';
import {canon, editChanges, newId} from '../util.ts';
import {savesOf, type EditorHandle} from './EditView.tsx';
import {IconChevron, IconCursor, IconPlus, IconSend, IconSparkle} from './icons.tsx';
import {useActivity} from './AgentActivity.tsx';
import {ProposalCard, ProposalPreview} from './ProposalPreview.tsx';
import {acceptIdea, flushIdeas} from './IdeasView.tsx';
import {startingOver} from '../startOver.ts';
import '../effort.css';

type Msg = {
  role: 'user' | 'assistant' | 'error' | 'info' | 'turn';
  text: string;
  model?: string;
  effort?: string;
  agent?: AgentRole;
  target?: AgentTarget;
  suggestion?: Suggestion;
  ideas?: IdeaSuggestion[];
  project?: string;
  turn?: string;
  undone?: boolean;
  mine?: boolean;
};
type SavedChat = {date: number; messages: Msg[]; draft: string};

export type ChatHandle = {send: (message: string) => void};
export type AssistantEditor = {
  selection: () => AgentTarget | null;
  apply: (before: EditDoc, after: EditDoc, expected?: AgentTarget, signal?: AbortSignal) => Promise<void>;
  focus: (target: AgentTarget) => void;
  pause: () => void;
};

type Props = {
  hidden: boolean;
  view: 'edit' | 'ideas';
  project?: string;
  getContext: () => string;
  getEditor: () => (EditorHandle & {assistant?: AssistantEditor}) | null;
  onBusy: (busy: boolean) => void;
};

type Confirm = {project: string; turn: string; lost: string[]; mine: boolean; before: EditDoc; base: string; seen: string};
const errorText = (e: unknown): string => e instanceof Error ? e.message : String(e);

function read(key: string): string {
  try {return localStorage.getItem(key) || '';} catch {return '';}
}
function remember(key: string, value: string): boolean {
  if (startingOver()) return true; // a later page's conversation is there now
  try {localStorage.setItem(key, value); return true;} catch {return false;}
}
const asEffort = (value: string): Effort | undefined => EFFORTS.find(e => e.id === value)?.id;
const savedEffort = (model: ModelId): Effort | undefined => asEffort(read('studio.effort.' + model));

function previousChats(scope: string, project?: string): SavedChat[] {
  const recent = read(scope + '.recent');
  if (recent) {
    try {
      const saved = JSON.parse(recent);
      return Array.isArray(saved) ? saved.filter(chat => Array.isArray(chat?.messages) && typeof chat.draft === 'string') : [];
    } catch {return [];}
  }
  // Before project conversations, only turn records carried their project.
  // Keep those restore points available without attaching unrelated prompts.
  if (!project) return [];
  const turns = loadMessages('studio.chat.messages').filter(message => message.role === 'turn' && message.project === project);
  return turns?.length ? [{date: 0, messages: turns, draft: ''}] : [];
}

function ChatHistory({chats, open, close}: {
  chats: SavedChat[]; open: (chat: SavedChat) => void; close: () => void;
}): React.ReactPortal {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(<dialog ref={dialog} className="cut-review chat-history" onCancel={close}
    aria-label="Recent conversations" onKeyDown={event => event.stopPropagation()}>
    <div className="review-top">
      <b>Recent conversations</b>
      <button aria-label="Close history" onClick={close}>×</button>
    </div>
    <div className="chat-history-list">
      <p>Up to ten previous chats for this project are kept in this browser. Opening one keeps your current draft.</p>
      {chats.map((chat, i) => <button key={i} onClick={() => open(chat)}>
        <span>{chat.messages.find(m => m.role === 'user')?.text || chat.draft || 'Previous Studio edits'}</span>
        <small>{chat.date ? new Date(chat.date).toLocaleString() : 'Earlier restore points'} · {chat.messages.length} messages</small>
      </button>)}
    </div>
  </dialog>, document.body);
}
function loadMessages(key: string): Msg[] {
  try {
    const saved = JSON.parse(read(key));
    return Array.isArray(saved) ? saved : [];
  } catch {return [];}
}

const policies: Record<EditPolicy, string> = {
  Hybrid: 'Apply small changes to the current selection. Review everything else.',
  Review: 'Preview every proposed edit first.',
  Ask: 'Advice only. No changes.',
};

// A session survives layout changes. Leaving the project cancels the stream,
// including any pending automatic apply, and restores that project's own draft on return.
export const ChatPanel = forwardRef<ChatHandle, Props>((props, ref) =>
  <Conversation key={props.view + ':' + props.project} ref={ref} {...props}/>
);

const Conversation = forwardRef<ChatHandle, Props>(({hidden, view, project, getContext, getEditor, onBusy}, ref) => {
  const scope = 'studio.conversation.' + (view === 'ideas' ? '@ideas' : project?.replaceAll('.', '%2E') || '@empty');
  const [msgs, setMsgs] = useState<Msg[]>(() => loadMessages(scope));
  const [input, setInput] = useState(() => read(scope + '.draft'));
  const [recent, setRecent] = useState<SavedChat[]>(() => previousChats(scope, project));
  const [showHistory, setShowHistory] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [model, setModel] = useState<ModelId>(() => MODELS.find(m => m.id === read('studio.model'))?.id ?? MODELS[0].id);
  const [effort, setEffort] = useState<Effort | undefined>(() => savedEffort(model));
  const [role, setRole] = useState<AgentRole>('Director');
  const [policy, setPolicy] = useState<EditPolicy>(() => read(scope + '.policy') === 'Ask' ? 'Ask' : read(scope + '.policy') === 'Review' ? 'Review' : 'Hybrid');
  const [frames, setFrames] = useState(false);
  const [sentFrames, setSentFrames] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<Suggestion | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const abort = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const inputBox = useRef<HTMLTextAreaElement>(null);
  const alive = useRef(true);
  const {state, setState} = useActivity();
  const {label: modelLabel, provider: modelProvider} = MODELS.find(m => m.id === model)!;
  const claude = modelProvider === 'Claude';
  const effortLabel = claude ? EFFORTS.find(e => e.id === effort)?.label : undefined;
  const team = role === 'Team review';
  const currentItem = view === 'edit' && project === state.selection?.project ? state.selection : undefined;

  useEffect(() => {
    alive.current = true;
    setState(prev => ({...prev, project, pointers: []}));
    return () => {alive.current = false; abort.current?.abort();};
  }, [project, setState]);
  useEffect(() => {if (!remember(scope, JSON.stringify(msgs.slice(-200)))) setStorageError(true);}, [scope, msgs]);
  useEffect(() => {if (!remember(scope + '.draft', input)) setStorageError(true);}, [scope, input]);
  useEffect(() => {
    if (!hidden) list.current?.scrollTo({top: list.current.scrollHeight});
  }, [msgs, confirm, hidden, busy]);
  useEffect(() => onBusy(busy), [busy, onBusy]);

  const push = (m: Msg) => {if (alive.current) setMsgs(xs => [...xs, m]);};
  const follow = (target: AgentTarget) => getEditor()?.assistant?.focus(target);
  const applied = (plan: Suggestion) => setMsgs(xs => xs.map(m => m.suggestion?.turn === plan.turn
    ? {...m, suggestion: undefined, role: 'turn', text: plan.title, project: plan.project, turn: plan.turn} : m));

  const apply = async (plan: Suggestion, expected?: AgentTarget, signal?: AbortSignal): Promise<void> => {
    const editor = getEditor();
    if (!editor?.assistant || editor.project !== plan.project) throw new Error('Open this cut to apply the suggestion.');
    if (!editor.canLeave()) throw new Error('Resolve the file conflict before applying.');
    const {before, after} = await api.turn(plan.project, plan.turn);
    signal?.throwIfAborted();
    if (!alive.current || !after || editor !== getEditor()) throw new Error('The editor changed. Please try again.');
    if (expected && canon(editor.assistant.selection()) !== canon(expected)) throw new Error('Your selection changed. Review the suggestion first.');
    await editor.assistant.apply(before, after, expected, signal);
  };

  const accept = async (plan: Suggestion): Promise<void> => {
    if (saving || busy) return;
    setSaving(true);
    try {await apply(plan); applied(plan);}
    finally {setSaving(false);}
  };

  const receive = async (reply: AgentReply, selection: AgentTarget | null, signal: AbortSignal) => {
    if (signal.aborted || !alive.current) return;
    const {role: agent, target, suggestion} = reply;
    setState(prev => ({...prev, project, pointers: [
      ...prev.pointers.filter(p => p.role !== agent), ...(target ? [{role: agent, target, pending: false}] : []),
    ]}));
    push({role: 'assistant', text: reply.text, model: modelLabel, effort: effortLabel, agent, target, ideas: reply.ideas});
    if (!suggestion) return;
    if (suggestion.automatic && selection && !signal.aborted) {
      try {
        await apply(suggestion, selection, signal);
        push({role: 'turn', project, turn: suggestion.turn, text: suggestion.title});
        return;
      } catch (e) {
        if (signal.aborted) return;
        push({role: 'info', text: errorText(e), suggestion});
        return;
      }
    }
    push({role: 'info', text: '', suggestion});
  };

  // A file written by the external-change fixture is observed through the normal
  // watcher. Its snapshot may arrive slightly after a Stop.
  const externalTurn = async (name: string, turn: string, initialSaves: number) => {
    try {
      let record = await api.turn(name, turn);
      for (let i = 0; !record.after && i < 12; i++) {
        await new Promise(resolve => setTimeout(resolve, 250));
        record = await api.turn(name, turn);
      }
      if (record.after && canon(record.before) !== canon(record.after)) {
        const editor = getEditor();
        if (editor?.project === name) await editor.catchUp();
        push({role: 'turn', text: '', project: name, turn, mine: savesOf(name) !== initialSaves});
      }
    } catch { /* Stopped before writing. */ }
  };

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || abort.current || saving) return;
    const ed = getEditor();
    if (view === 'edit' && (!ed || !project || ed.project !== project)) {
      push({role: 'error', text: 'Open a video project before asking about a cut.'});
      return;
    }
    const selection = ed?.assistant?.selection() ?? null;
    const context = getContext();
    const turn = ed ? {project: ed.project, turn: newId('turn-')} : undefined;
    const controller = new AbortController();
    abort.current = controller;
    let initialSaves = 0;
    let external = false;
    push({role: 'user', text: message});
    setBusy(true);
    setSentFrames(frames && !team ? 0 : null);
    setConfirm(null);
    setFrames(false);
    setState(prev => ({...prev, project, pointers: []}));
    try {
      await ed?.flush();
      const boardBase = view === 'ideas' ? await flushIdeas() : undefined;
      if (!alive.current || controller.signal.aborted) return;
      if (turn) initialSaves = savesOf(turn.project);
      const history: ChatOptions['history'] = msgs.flatMap<ChatOptions['history'][number]>(m =>
        m.role === 'user' || m.role === 'assistant' ? [{role: m.role, text: m.text.slice(0, 3000)}] : []);
      const options: ChatOptions = {
        model, effort: claude ? effort : undefined, role, policy: team ? 'Ask' : policy, selection, base: ed?.current()?.base ?? boardBase,
        frames: !team && frames, history: history.slice(-14),
      };
      for await (const ev of chatStream(message, context, controller.signal, options, turn)) {
        if (controller.signal.aborted || !alive.current) break;
        if (ev.type === 'studio_start') {
          setSentFrames(ev.frames || null);
          if (selection) setState(prev => ({...prev, project, pointers: [...prev.pointers, {role: ev.role, target: selection, pending: true}]}));
        } else if (ev.type === 'studio_reply') {
          await receive(ev, selection, controller.signal);
        } else if (ev.type === 'studio_error' || ev.type === 'studio_info') {
          push({role: ev.type === 'studio_error' ? 'error' : 'info', text: ev.message ?? ev.text});
        } else if (ev.type === 'system' && ev.session_id === 'stub') {
          external = true;
        } else if (ev.type === 'assistant') {
          for (const block of ev.message?.content ?? []) if (block.type === 'text') push({role: 'assistant', text: block.text});
        }
      }
    } catch (e) {
      if (controller.signal.aborted) push({role: 'info', text: 'stopped'});
      else push({role: 'error', text: errorText(e)});
    } finally {
      if (external && turn) await externalTurn(turn.project, turn.turn, initialSaves);
      if (alive.current) {
        setState(prev => ({...prev, pointers: prev.pointers.filter(p => !p.pending)}));
        setBusy(false);
      }
      abort.current = null;
    }
  };

  useImperativeHandle(ref, () => ({send: (m) => void send(m)}));

  const markUndone = (turn: string) => setMsgs((xs) => xs.map((m) => (m.turn === turn ? {...m, undone: true} : m)));

  // Put the edit back as it was before the turn. If it changed since the turn ended (your edits or a
  // later turn), list what would be lost and ask first; also when you saved changes while it ran, which
  // the undo takes back with the assistant's.
  const undoTurn = async (m: Msg) => {
    if (saving || busy) return;
    const ed = getEditor();
    if (!m.project || !m.turn) return;
    if (!ed || ed.project !== m.project) {
      push({role: 'info', text: `Open ${m.project} in Edit to undo that turn.`});
      return;
    }
    setSaving(true);
    try {
      // While the editor's banner asks which version to keep, the undo would answer for it.
      if (!ed.canLeave()) throw new Error('first choose in the editor: load the disk version, or keep yours');
      const r = await api.turn(m.project, m.turn);
      // The editor's doc and the edit.json it comes from; while the editor can't show the project (or is
      // still loading it), the file on disk. The undo is refused if the file is no longer that one when
      // it is written (by the stand-in, if the editor fails while the question is up).
      const live = ed.current();
      const disk = live ? null : await api.project(m.project);
      if (!alive.current || ed !== getEditor()) return;
      const now = ed.current(); // the editor may have loaded (and been changed) while the file was read
      const cur = now ? now.edit : disk!.edit;
      const base = now ? now.base : disk!.hash;
      const lost = r.after ? editChanges(r.after, cur) : ['everything since the turn started'];
      if (lost.length || m.mine) setConfirm({project: m.project, turn: m.turn, lost, mine: !!m.mine, before: r.before, base, seen: canon(cur)});
      else {
        await ed.restore(r.before, base);
        markUndone(m.turn);
      }
    } catch (e) {
      push({role: 'error', text: 'Could not undo that turn: ' + errorText(e)});
    } finally {
      setSaving(false);
    }
  };

  const confirmUndo = async () => {
    const c = confirm;
    const ed = getEditor();
    setConfirm(null);
    if (!c || busy || saving) return;
    // The editor may have moved to another project while the question was up.
    if (!ed || ed.project !== c.project) {
      push({role: 'info', text: `Open ${c.project} in Edit to undo that turn.`});
      return;
    }
    setSaving(true);
    try {
      if (!ed.canLeave()) throw new Error('first choose in the editor: load the disk version, or keep yours');
      const live = ed.current();
      if (live && canon(live.edit) !== c.seen) throw new Error('The cut changed again. Click Undo this turn to review the latest changes.');
      await ed.restore(c.before, c.base);
      markUndone(c.turn);
    } catch (e) {
      push({role: 'error', text: 'Could not undo that turn: ' + errorText(e)});
    } finally {
      setSaving(false);
    }
  };


  const submit = () => {
    if (!input.trim() || busy || saving) return;
    void send(input);
    setInput('');
    inputBox.current?.focus();
  };
  const switchConversation = (next?: SavedChat) => {
    if (busy || saving) return;
    const saved = recent.filter(chat => chat !== next);
    if (msgs.length || input) saved.unshift({date: Date.now(), messages: msgs.slice(-200), draft: input});
    const page = saved.slice(0, 10);
    if (!remember(scope + '.recent', JSON.stringify(page))) setStorageError(true);
    setRecent(page);
    setShowHistory(false);
    setMsgs(next?.messages ?? []);
    setInput(next?.draft ?? '');
    setFrames(false);
    setConfirm(null);
    setState(prev => ({...prev, pointers: []}));
    requestAnimationFrame(() => inputBox.current?.focus());
  };
  const empty = view === 'edit' && state.cut?.project === project && state.cut?.clips === 0;
  const hasMedia = !!state.cut?.sources;
  const starters = view === 'ideas'
    ? ['Suggest five video ideas', 'Sharpen the selected hook', 'Write a shot list']
    : empty
      ? hasMedia ? ['Suggest a first cut', 'Plan a 20-second reel', 'Help me choose a hook']
        : ['Plan a day in my life', 'Write a shot list', 'Help me choose a hook']
    : team || policy === 'Ask'
      ? ['How strong is the hook?', 'Check the text timing', 'Where could I cut faster?']
      : currentItem?.target.kind === 'text'
        ? ['Lift this text', 'Make this 15% bigger', 'Shorten the wording', 'Check readability']
        : currentItem?.target.kind === 'clip'
          ? ['Trim 0.2 s off the end', 'Add a time label', 'Fade the sound out', 'Make this the opening shot']
          : ['Tighten the opening', 'Suggest a title', 'Review the pacing', 'Try a different first shot'];
  const disabled = busy || saving;
  return (
    <aside className="chat studio-chat" hidden={hidden}>
      <div className="chat-head">
        <span className="chat-title">Conversation</span>
        <div className="spacer"/>
        {busy ? <button onClick={() => abort.current?.abort()}>Stop</button> : null}
        {recent.length > 0 && !busy && <button className="chat-recent" onClick={() => setShowHistory(true)} disabled={disabled}>History</button>}
        <button className="chat-new" onClick={() => switchConversation()} disabled={disabled} title="Start a new conversation in this project">
          <IconPlus size={13}/> New
        </button>
      </div>
      {showHistory && <ChatHistory chats={recent} open={switchConversation} close={() => setShowHistory(false)}/>}
      {storageError && <p className="chat-storage-warning" role="alert">Browser storage is full or unavailable. Chats may be lost when you leave.</p>}
      <div className="chat-list" ref={list} role="log" aria-label="Project conversation">
        {!msgs.length && <div className="chat-hint">
          <div className="assistant-mark"><IconSparkle size={22}/></div>
          <h2>{view === 'ideas' || empty ? 'What are you filming?' : 'What do you want to change?'}</h2>
          <p>{view === 'ideas' ? 'Plan a hook, a script or a shot list for the next reel.' :
            empty ? hasMedia ? 'Describe your reel for a first cut. Turn on Send frames to include stills from your recordings.' :
            'Describe the story you want to tell. We can plan the shots here before you import footage.' :
            'Select a clip or text to edit it directly. You can preview bigger changes before applying them.'}</p>
          <div className="chat-chips">
            {starters.map(s => <button key={s} onClick={() => {setInput(s); inputBox.current?.focus();}}>{s}</button>)}
          </div>
        </div>}
        {msgs.map((m, i) => m.suggestion ? (
          <ProposalCard key={i} plan={m.suggestion} disabled={disabled} note={m.text} failed={m.role === 'error'}
            preview={() => {getEditor()?.assistant?.pause(); setPreview(m.suggestion!);}}
            discard={() => setMsgs(xs => xs.map(item => item === m ? {role: 'info', text: 'Suggestion dismissed'} : item))}
            apply={() => void accept(m.suggestion!).catch(err => {
              setMsgs(xs => xs.map(item => item === m ? {...item, role: 'error', text: errorText(err)} : item));
            })}/>
        ) : m.role === 'turn' ? (
          <div key={i} className="msg turn" data-turn={m.turn}>
            {m.undone ? <span>Turn undone</span> : <>
              {m.text && <span>Applied · {m.text}</span>}
              <button disabled={disabled} onClick={() => void undoTurn(m)} title="Restore the cut from before this turn">Undo this turn</button>
            </>}
            {confirm && confirm.turn === m.turn && <div className="turn-confirm" data-confirm={m.turn}>
              {!!confirm.lost.length && <div>Changed since this turn, and lost if you undo it: {confirm.lost.join(', ')}.</div>}
              {confirm.mine && <div>This turn also holds changes you saved while the assistant was working. Undoing it takes them too (⌘Z brings everything back).</div>}
              <div className="row">
                <button className="danger" onClick={() => void confirmUndo()}>Undo anyway</button>
                <button onClick={() => setConfirm(null)}>Cancel</button>
              </div>
            </div>}
          </div>
        ) : (
          <div key={i} className={'msg ' + m.role}>
            {m.model && <div className="answer-by"><IconSparkle size={16}/><b>{m.model}</b><span>{m.agent}{m.effort && ' · ' + m.effort + ' effort'}</span></div>}
            {m.text}
            {m.target && <button className="agent-jump" title="Select this item in the timeline" onClick={() => follow(m.target!)}><IconCursor size={13}/> {m.target.kind} · {m.target.id}</button>}
            {m.ideas?.map((idea, index) => <div className="suggestion idea-suggestion" key={index}>
              <b>{idea.title}</b>
              <span>{idea.hook}</span>
              {(idea.script || idea.shots.length > 0) && <details><summary>Script and shots</summary>
                {idea.script}<ul>{idea.shots.map((shot, j) => <li key={j}>{shot.text}</li>)}</ul>
              </details>}
              <button onClick={() => {
                if (!acceptIdea(idea)) return push({role: 'error', text: 'This idea changed or is unavailable. Check the board and ask for an updated suggestion.'});
                setMsgs(xs => xs.map(item => item === m ? {...item, ideas: item.ideas?.filter(x => x !== idea)} : item));
                push({role: 'info', text: 'Updated the board · ' + idea.title});
              }}>{idea.id ? 'Apply to idea' : 'Add to board'}</button>
            </div>)}
          </div>
        ))}
        {busy && <div className="agent-working" role="status"><IconSparkle size={15}/>
          {team ? 'Pacing and Type are reviewing…' : sentFrames === 0 ? 'Preparing frames…' :
            modelLabel + (sentFrames ? ' is reviewing ' + sentFrames + (sentFrames === 1 ? ' frame…' : ' frames…') : ' is working…')}
        </div>}
      </div>
      {view === 'edit' && <div className="agent-options">
        <label className="role-picker"><IconCursor size={14}/>
          <select aria-label="Agent role" value={role} disabled={disabled} onChange={e => {setRole(e.target.value as AgentRole); setFrames(false);}}>
            {ROLES.map(r => <option key={r}>{r}</option>)}
          </select>
          <IconChevron size={13}/>
        </label>
        {team ? <span className="team-note">2 calls · read-only</span> :
          <label title="Include up to 18 small source frames from the sequence, or footage for an empty cut. Clips with blur masks are skipped. Resets after each message.">
            <input type="checkbox" checked={frames} onChange={e => setFrames(e.target.checked)} disabled={disabled}/> Send frames
          </label>}
        <div className="spacer"/>
        {state.pointers.length > 0 && <button className="pointer-toggle" aria-pressed={!state.hidden} title={state.hidden ? 'Show timeline pointers' : 'Hide timeline pointers'}
          onClick={() => setState(prev => ({...prev, hidden: !prev.hidden}))}><IconCursor size={14}/> {state.hidden ? 'Show' : 'Hide'}</button>}
      </div>}
      <form className="chat-input" onSubmit={e => {e.preventDefault(); submit();}}>
        {currentItem && <button type="button" className="chat-target" title={'Jump to ' + currentItem.label}
          onClick={() => follow(currentItem.target)}>
          <IconCursor size={13}/><span>{currentItem.label}</span>
        </button>}
        <textarea ref={inputBox} value={input} maxLength={16000} aria-label="Message the assistant"
          placeholder={busy ? 'Draft your next request…' : view === 'ideas' ? 'Ask about an idea…' :
            currentItem ? 'Ask about this ' + currentItem.target.kind + '…' : 'Ask about this cut…'}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {e.preventDefault(); submit();}
            e.stopPropagation();
          }}/>
        <div className="composer-controls">
          <label className="model-picker">
            <select aria-label="Model" value={model} disabled={disabled} onChange={e => {
              const next = e.target.value as ModelId;
              setModel(next); setEffort(savedEffort(next)); remember('studio.model', next);
            }}>
              {['Claude', 'Codex'].map(provider => <optgroup label={provider} key={provider}>
                {MODELS.filter(m => m.provider === provider).map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
              </optgroup>)}
            </select>
            <IconChevron size={13}/>
          </label>
          {claude && <label className="model-picker effort-picker" title="Claude effort. Higher can take longer and use more tokens. Default lets Claude Code decide.">
            <select aria-label="Claude effort" value={effort ?? ''} disabled={disabled} onChange={e => {
              setEffort(asEffort(e.target.value)); remember('studio.effort.' + model, e.target.value);
            }}>
              <optgroup label="Effort">
                <option value="">Default</option>
                {EFFORTS.map(({id, label}) => <option key={id} value={id}>{label}</option>)}
              </optgroup>
            </select>
            <IconChevron size={13}/>
          </label>}
          <div className="spacer"/>
          {view === 'edit' && <label className="policy-picker" title={policies[team ? 'Ask' : policy]}>
            <select aria-label="Edit approval" value={team ? 'Ask' : policy} disabled={disabled || team}
              onChange={e => {setPolicy(e.target.value as EditPolicy); remember(scope + '.policy', e.target.value);}}>
              {Object.keys(policies).map(name => <option key={name}>{name}</option>)}
            </select>
            <IconChevron size={13}/>
          </label>}
          <button type="submit" className="chat-send" disabled={disabled || !input.trim()} title="Send (Enter)" aria-label="Send">
            <IconSend size={15}/>
          </button>
        </div>
      </form>
      {preview && <ProposalPreview plan={preview} onClose={() => setPreview(null)} onApply={() => accept(preview)}/>}
    </aside>
  );
});
