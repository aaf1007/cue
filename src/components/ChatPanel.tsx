import React, {forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState} from 'react';
import type {EditDoc} from '../../shared/types.ts';
import type {SourceRule} from '../../shared/sourcePrivacy.ts';
import {EFFORTS, FRAMES, MODELS, ROLES, type AgentReply, type AgentRole, type AgentTarget, type ChatOptions, type EditPolicy, type Effort, type ModelId, type Suggestion} from '../../shared/assistant.ts';
import {api, chatStream} from '../api.ts';
import {firstCutRequest} from '../newProject.ts';
import {canon, editChanges, newId} from '../util.ts';
import {savesOf, type EditorHandle} from './EditView.tsx';
import {
  IconCheck, IconChevron, IconClip, IconClose, IconCompose, IconCursor, IconFindText, IconImport, IconNotes, IconPlus, IconScissors, IconSend, IconSounds, IconSpeaker, IconSpeed, IconStop, IconStyle,
  IconText, IconTiming, IconWords,
} from './icons.tsx';
import {useActivity} from './AgentActivity.tsx';
import {Dictate} from './Dictate.tsx';
import {Menu} from './Menu.tsx';
import {ProposalCard, ProposalPreview} from './ProposalPreview.tsx';
import {sendsFrames} from './SendFrames.tsx';
import {SourcePoster} from './TimelineMedia.tsx';
import {startingOver} from '../startOver.ts';
import '../voice.css';

type Msg = {
  role: 'user' | 'assistant' | 'error' | 'info' | 'turn';
  text: string;
  model?: string;
  effort?: string;
  agent?: AgentRole;
  target?: AgentTarget;
  suggestion?: Suggestion;
  project?: string;
  turn?: string;
  undone?: boolean;
  mine?: boolean;
};
type SavedChat = {date: number; messages: Msg[]; draft: string};

// frames: send stills of the cut along. firstCut: Home's "Edit my video" asked for the edit itself.
type SendOptions = {frames?: boolean; firstCut?: boolean};
export type ChatHandle = {send: (message: string, options?: SendOptions) => void};
export type AssistantEditor = {
  selection: () => AgentTarget | null;
  deselect: () => void;
  importVideos: () => void;
  apply: (before: EditDoc, after: EditDoc, expected?: AgentTarget | null, signal?: AbortSignal) => Promise<void>;
  sourceRules: () => readonly SourceRule[];
  focus: (target: AgentTarget) => void;
  pause: () => void;
};

type Props = {
  hidden: boolean;
  project: string;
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

function previousChats(scope: string, project: string): SavedChat[] {
  const recent = read(scope + '.recent');
  if (recent) {
    try {
      const saved = JSON.parse(recent);
      return Array.isArray(saved) ? saved.filter(chat => Array.isArray(chat?.messages) && typeof chat.draft === 'string') : [];
    } catch {return [];}
  }
  // Before project conversations, only turn records carried their project.
  // Keep those restore points available without attaching unrelated prompts.
  const turns = loadMessages('studio.chat.messages').filter(message => message.role === 'turn' && message.project === project);
  return turns?.length ? [{date: 0, messages: turns, draft: ''}] : [];
}

function loadMessages(key: string): Msg[] {
  try {
    const saved = JSON.parse(read(key));
    return Array.isArray(saved) ? saved : [];
  } catch {return [];}
}

const policies: Record<EditPolicy, [name: string, does: string]> = {
  Hybrid: ['Apply small edits', 'Small changes to the selection go straight in. The rest is shown first.'],
  Review: ['Ask first', 'Every edit is shown first.'],
  Ask: ['Advice only', 'Nothing in the cut changes.'],
};

// An empty conversation: a question on two lines, and three ways to start. The words go in the message box, unless
// there is something to do first.
type Starter = [icon: React.ReactNode, words: string, act?: () => void];
type Opening = {ask: [string, string]; starters: Starter[]};
const OPENINGS = {
  footage: {ask: ['Ready for', 'a first cut?'], starters: [[<IconScissors/>, 'Suggest a first cut'], [<IconNotes/>, 'Plan a 20-second reel'], [<IconText/>, 'Help me choose a hook']]},
  advice: {ask: ['What should', 'I look at?'], starters: [[<IconClip/>, 'How strong is the hook?'], [<IconTiming/>, 'Check the text timing'], [<IconSpeed/>, 'Where could I cut faster?']]},
  text: {ask: ['How should', 'this text change?'], starters: [[<IconStyle/>, 'Make this 15% bigger'], [<IconWords/>, 'Shorten the wording'], [<IconFindText/>, 'Check readability']]},
  clip: {ask: ['How should', 'this clip change?'], starters: [[<IconScissors/>, 'Trim 0.2 s off the end'], [<IconText/>, 'Add a time label'], [<IconSounds/>, 'Fade the sound out']]},
  sound: {ask: ['How should', 'this sound change?'], starters: [[<IconSpeaker/>, 'Make it quieter'], [<IconTiming/>, 'Move it onto the cut'], [<IconSounds/>, 'Try another sound here']]},
  cut: {ask: ['How should', 'this cut change?'], starters: [[<IconScissors/>, 'Tighten the opening'], [<IconText/>, 'Suggest a title'], [<IconSpeed/>, 'Review the pacing']]},
} satisfies Record<string, Opening>;

// A session survives everything that changes around the video, and Home. Leaving the project cancels the stream,
// including any pending automatic apply, and restores that project's own draft on return.
export const ChatPanel = forwardRef<ChatHandle, Props>((props, ref) =>
  <Conversation key={props.project} ref={ref} {...props}/>
);

const Conversation = forwardRef<ChatHandle, Props>(({hidden, project, getContext, getEditor, onBusy}, ref) => {
  const scope = 'studio.conversation.' + project.replaceAll('.', '%2E');
  const [msgs, setMsgs] = useState<Msg[]>(() => loadMessages(scope));
  const [input, setInput] = useState(() => read(scope + '.draft'));
  const [recent, setRecent] = useState<SavedChat[]>(() => previousChats(scope, project));
  const [storageError, setStorageError] = useState(false);
  const [model, setModel] = useState<ModelId>(() => MODELS.find(m => m.id === read('studio.model'))?.id ?? MODELS[0].id);
  const [effort, setEffort] = useState<Effort | undefined>(() => savedEffort(model));
  const [role, setRole] = useState<AgentRole>('Director');
  const [policy, setPolicy] = useState<EditPolicy>(() => read(scope + '.policy') === 'Ask' ? 'Ask' : read(scope + '.policy') === 'Review' ? 'Review' : 'Hybrid');
  const [frames, setFrames] = useState(false);
  const [sentFrames, setSentFrames] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [listening, setListening] = useState(false);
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
  const currentItem = project === state.selection?.project ? state.selection : undefined;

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
  // The words sit between the buttons while they fit on one line, and over them after that.
  const fitInput = useCallback(() => {
    const box = inputBox.current!;
    box.form!.classList.remove('tall');
    box.form!.classList.toggle('tall', box.scrollHeight > 46);
  }, []);
  useLayoutEffect(fitInput, [fitInput, input]);
  useEffect(() => {
    const panel = new ResizeObserver(fitInput); // resized, or in view again
    panel.observe(inputBox.current!.closest('.chat')!);
    return () => panel.disconnect();
  }, [fitInput]);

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

  const receive = async (reply: AgentReply, selection: AgentTarget | null, firstCut: boolean, signal: AbortSignal) => {
    if (signal.aborted || !alive.current) return;
    const {role: agent, target, suggestion} = reply;
    setState(prev => ({...prev, project, pointers: [
      ...prev.pointers.filter(p => p.role !== agent), ...(target ? [{role: agent, target, pending: false}] : []),
    ]}));
    push({role: 'assistant', text: reply.text, model: modelLabel, effort: effortLabel, agent, target});
    if (!suggestion) return;
    // A first cut asked for on Home goes straight in, as long as the cut open here still has no clips.
    const editor = firstCut ? getEditor() : null;
    const wanted = editor?.project === suggestion.project && editor.current()?.edit.clips.length === 0;
    const expected = suggestion.automatic ? selection : null;
    if ((wanted || expected) && !signal.aborted) {
      try {
        await apply(suggestion, expected ?? undefined, signal);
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

  const send = async (text: string, {frames: withFrames = frames, firstCut = false}: SendOptions = {}) => {
    const message = text.trim() || (firstCut ? 'Make a first cut' : '');
    if (!message || abort.current || saving) return;
    const ed = getEditor();
    if (ed?.project !== project) {
      push({role: 'error', text: `Open ${project} before asking about its cut.`});
      return;
    }
    const selection = ed.assistant?.selection() ?? null;
    const context = getContext();
    const turn = {project, turn: newId('turn-')};
    const sendFrames = withFrames && !team;
    // How it edits was not chosen for a cut that doesn't exist yet.
    const approval = team ? 'Ask' : firstCut && policy === 'Ask' ? 'Review' : policy;
    const controller = new AbortController();
    abort.current = controller;
    let initialSaves = 0;
    let external = false;
    push({role: 'user', text: message});
    setBusy(true);
    setSentFrames(sendFrames ? 0 : null);
    setConfirm(null);
    setFrames(false);
    setState(prev => ({...prev, project, pointers: []}));
    try {
      await ed.flush();
      if (!alive.current || controller.signal.aborted) return;
      initialSaves = savesOf(project);
      const history: ChatOptions['history'] = msgs.flatMap<ChatOptions['history'][number]>(m =>
        m.role === 'user' || m.role === 'assistant' ? [{role: m.role, text: m.text.slice(0, 3000)}] : []);
      const options: ChatOptions = {
        model, effort: claude ? effort : undefined, role, policy: approval, selection, base: ed.current()?.base,
        frames: sendFrames, history: history.slice(-14),
      };
      for await (const ev of chatStream(firstCut ? firstCutRequest(text) : message, context, controller.signal, options, turn)) {
        if (controller.signal.aborted || !alive.current) break;
        if (ev.type === 'studio_start') {
          setSentFrames(ev.frames || null);
          if (selection) setState(prev => ({...prev, project, pointers: [...prev.pointers, {role: ev.role, target: selection, pending: true}]}));
        } else if (ev.type === 'studio_reply') {
          await receive(ev, selection, firstCut, controller.signal);
        } else if (ev.type === 'studio_error' || ev.type === 'studio_info') {
          push({role: ev.type === 'studio_error' ? 'error' : 'info', text: ev.message ?? ev.text});
        } else if (ev.type === 'system' && ev.session_id === 'stub') {
          external = true;
        } else if (ev.type === 'assistant') {
          for (const block of ev.message?.content ?? []) if (block.type === 'text') push({role: 'assistant', text: block.text});
        }
      }
    } catch (e) {
      if (controller.signal.aborted) push({role: 'info', text: 'Stopped'});
      else push({role: 'error', text: errorText(e)});
    } finally {
      if (external) await externalTurn(turn.project, turn.turn, initialSaves);
      if (alive.current) {
        setState(prev => ({...prev, pointers: prev.pointers.filter(p => !p.pending)}));
        setBusy(false);
      }
      abort.current = null;
    }
  };

  useImperativeHandle(ref, () => ({send: (message, options) => void send(message, options)}));

  const markUndone = (turn: string) => setMsgs((xs) => xs.map((m) => (m.turn === turn ? {...m, undone: true} : m)));

  // Put the edit back as it was before the turn. If it changed since the turn ended (your edits or a
  // later turn), list what would be lost and ask first; also when you saved changes while it ran, which
  // the undo takes back with the assistant's.
  const undoTurn = async (m: Msg) => {
    if (saving || busy) return;
    const ed = getEditor();
    if (!m.project || !m.turn) return;
    if (!ed || ed.project !== m.project) {
      push({role: 'info', text: `Open ${m.project} to undo that turn.`});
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
      push({role: 'info', text: `Open ${c.project} to undo that turn.`});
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
    setMsgs(next?.messages ?? []);
    setInput(next?.draft ?? '');
    setFrames(false);
    setConfirm(null);
    setState(prev => ({...prev, pointers: []}));
    requestAnimationFrame(() => inputBox.current?.focus());
  };
  const disabled = busy || saving;
  const title = msgs.find(m => m.role === 'user')?.text ?? 'New chat';
  const empty = state.cut?.project === project && state.cut.clips === 0;
  const opening: Opening = !empty ? OPENINGS[team || policy === 'Ask' ? 'advice' : currentItem?.target.kind ?? 'cut']
    : state.cut?.sources ? OPENINGS.footage
      : {ask: ['Start with', 'your footage'], starters: [[<IconImport/>, 'Import videos', () => getEditor()?.assistant?.importVideos()], [<IconText/>, 'Write the title'], [<IconSpeed/>, 'How long should it be?']]};
  return (
    <aside className="chat studio-chat" hidden={hidden}>
      <div className="chat-head">
        <Menu label="Recent chats" name={title} title={title} className="chat-recent" card="chat-history" disabled={disabled} button={<><span>{title}</span><IconChevron/></>}>
          {(close) => <div className="chat-history-list">
            {recent.map((chat, i) => <button key={i} type="button" onClick={() => {switchConversation(chat); close();}}>
              <span>{chat.messages.find(m => m.role === 'user')?.text || chat.draft || 'Previous Studio edits'}</span>
              <small>{chat.date ? new Date(chat.date).toLocaleString() : 'Earlier restore points'} · {chat.messages.length} messages</small>
            </button>)}
            <p>{recent.length ? 'The last ten chats are kept in this browser.' : 'No other chats in this project yet.'}</p>
          </div>}
        </Menu>
        <div className="spacer"/>
        {state.pointers.length > 0 && <button className="icon-btn pointer-toggle" aria-pressed={!state.hidden} aria-label="Timeline pointers"
          title={state.hidden ? 'Show timeline pointers' : 'Hide timeline pointers'}
          onClick={() => setState(prev => ({...prev, hidden: !prev.hidden}))}><IconCursor/></button>}
        <button className="icon-btn chat-new" onClick={() => switchConversation()} disabled={disabled} title="New chat" aria-label="New chat">
          <IconCompose size={18}/>
        </button>
      </div>
      {storageError && <p className="chat-storage-warning" role="alert">Browser storage is full or unavailable. Chats may be lost when you leave.</p>}
      <div className="chat-list" ref={list} role="log" aria-label="Project conversation">
        {!msgs.length && <div className="chat-hint">
          <h2>{opening.ask[0]} <br/>{opening.ask[1]}</h2>
          <div className="chat-chips">
            {opening.starters.map(([icon, words, act]) => <button key={words} type="button" onClick={act ?? (() => {
              setInput(words);
              if (opening === OPENINGS.footage) setFrames(sendsFrames());
              inputBox.current?.focus();
            })}>{icon}<span>{words}</span></button>)}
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
            {m.undone ? <span className="muted">Turn undone</span> : <div className="turn-row">
              <IconCheck/>
              <span>{m.text || 'Cut changed'}</span>
              <button disabled={disabled} onClick={() => void undoTurn(m)} title="Restore the cut from before this turn">Undo this turn</button>
            </div>}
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
            {m.model && <div className="answer-by">{m.agent} · {m.model}{m.effort && ' · ' + m.effort + ' effort'}</div>}
            {m.text}
            {m.target && <button className="agent-jump" title="Select this item in the timeline" onClick={() => follow(m.target!)}><IconCursor size={14}/>Show {m.target.kind}</button>}
          </div>
        ))}
        {busy && <div className="agent-working" role="status">
          {team ? 'Pacing and Type are reviewing…' : sentFrames === 0 ? 'Preparing frames…' :
            modelLabel + (sentFrames ? ' is reviewing ' + sentFrames + (sentFrames === 1 ? ' frame…' : ' frames…') : ' is working…')}
        </div>}
      </div>
      <form className="chat-input" onSubmit={e => {e.preventDefault(); submit();}}>
        {(currentItem || frames || team) && <div className="chat-context">
          {currentItem && <div className="chat-item">
            <button type="button" className="chat-target" title={'Jump to ' + currentItem.name} onClick={() => follow(currentItem.target)}>
              {currentItem.poster ? <SourcePoster project={project} {...currentItem.poster}/> : <i>{currentItem.target.kind === 'sound' ? <IconSounds/> : <IconText/>}</i>}
              <span><b>{currentItem.name}</b><small>Selected{currentItem.when && ' · ' + currentItem.when}</small></span>
            </button>
            <button type="button" className="chat-drop" aria-label="Deselect" title="Deselect" onClick={() => getEditor()?.assistant?.deselect()}><IconClose size={14}/></button>
          </div>}
          {frames && !team && <button type="button" className="chat-frames" title="Don't send frames" onClick={() => setFrames(false)}>
            {empty ? 'Frames of your clips' : 'Frames of the cut'}<IconClose size={14}/></button>}
          {team && <span className="team-note">2 calls, advice only</span>}
        </div>}
        <label className={'chat-add' + (frames ? ' on' : '')} title={team ? 'A team review reads no frames' : `Send frames: up to ${empty ? FRAMES.clips : FRAMES.cut} small stills with your next message. Clips with blur boxes are left out.`}>
          <input type="checkbox" aria-label="Send frames" checked={frames && !team} onChange={e => setFrames(e.target.checked)} disabled={disabled || team}/>
          <IconPlus/>
        </label>
        <textarea ref={inputBox} value={input} rows={1} maxLength={16000} aria-label="Message the assistant"
          placeholder={listening ? 'Listening…' : busy ? 'Draft your next request…' : currentItem ? 'Ask about this ' + currentItem.target.kind + '…' : 'Ask about this cut…'}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {e.preventDefault(); submit();}
            e.stopPropagation();
          }}/>
        <Dictate disabled={saving} onListening={setListening} onError={text => push({role: 'error', text})}
          onWords={words => {setInput(before => (before && !/\s$/.test(before) ? before + ' ' : before) + words); inputBox.current?.focus();}}/>
        {busy ? <button type="button" className="chat-send chat-stop" title="Stop" aria-label="Stop" onClick={() => abort.current?.abort()}><IconStop/></button>
          : <button type="submit" className="chat-send" disabled={disabled || !input.trim()} title="Send (Enter)" aria-label="Send"><IconSend/></button>}
      </form>
      <div className="composer-controls">
        <select className="policy-picker" aria-label="Edit approval" title={policies[team ? 'Ask' : policy][1]}
          value={team ? 'Ask' : policy} disabled={disabled || team} onChange={e => {setPolicy(e.target.value as EditPolicy); remember(scope + '.policy', e.target.value);}}>
          {Object.entries(policies).map(([id, [name]]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <div className="spacer"/>
        <Menu label="Who answers" name={[modelLabel, effortLabel, role === 'Director' ? '' : role].filter(Boolean).join(', ')} className="chat-model" align="end" disabled={disabled}
          button={<><span>{modelLabel}{effortLabel && <small> · {effortLabel}</small>}{role !== 'Director' && <small> · {role}</small>}</span><IconChevron size={14}/></>}>
          {() => <>
            <label className="card-field"><span>Model</span>
              <select aria-label="Model" value={model} onChange={e => {
                const next = e.target.value as ModelId;
                setModel(next); setEffort(savedEffort(next)); remember('studio.model', next);
              }}>
                {['Claude', 'Codex'].map(provider => <optgroup label={provider} key={provider}>
                  {MODELS.filter(m => m.provider === provider).map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                </optgroup>)}
              </select>
            </label>
            {claude && <label className="card-field"><span>Effort</span>
              <select aria-label="Claude effort" title="Higher can take longer and use more tokens. Default lets Claude Code decide."
                value={effort ?? ''} onChange={e => {setEffort(asEffort(e.target.value)); remember('studio.effort.' + model, e.target.value);}}>
                <option value="">Default</option>
                {EFFORTS.map(({id, label}) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>}
            <label className="card-field"><span>Answers as</span>
              <select aria-label="Agent role" value={role} onChange={e => {setRole(e.target.value as AgentRole); setFrames(false);}}>
                {ROLES.map(r => <option key={r}>{r}</option>)}
              </select>
            </label>
          </>}
        </Menu>
      </div>
      {preview && <ProposalPreview plan={preview} onClose={() => setPreview(null)} onApply={() => accept(preview)}/>}
    </aside>
  );
});
