import React, {useCallback, useContext, useEffect, useReducer, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {Idea, IdeaStatus, IdeasDoc} from '../../shared/types.ts';
import {api, HttpError, onEvent} from '../api.ts';
import {draftShown, draftTaken, forgetDraft, keepDraft, keptElsewhere, readDraft, sameIdeas, type IdeasDraft} from '../ideaRecovery.ts';
import {onReturn} from '../reloadRecovery.ts';
import type {IdeaSuggestion} from '../../shared/assistant.ts';
import {newId} from '../util.ts';
import {ShotList} from './ShotList.tsx';
import {TopbarSlot} from './slots.ts';

const COLUMNS: {key: IdeaStatus; label: string}[] = [
  {key: 'idea', label: 'Ideas'},
  {key: 'scripted', label: 'Scripted'},
  {key: 'shooting', label: 'To film'},
  {key: 'editing', label: 'Editing'},
  {key: 'posted', label: 'Posted'},
];

// Trimmed after the cut, so it is the name the server keeps (it strips edge hyphens too).
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '') || 'video';

type Props = {
  setContext: (c: string) => void;
  ask: (m: string) => void;
  openProject: (name: string) => void;
  onUnsaved?: () => void; // the board closed with a change it couldn't save (kept in `leftover`)
  onRestored?: () => void; // that change is back on screen
};

// The choice the board waits for, saving nothing meanwhile: ideas.json changed on disk, or a change from before a
// reload was recovered.
type Conflict = 'disk' | 'recovered';

// A change the board couldn't save as it closed (its last try failed): it comes back when the board next opens,
// and is saved as usual (a recovered one asks again).
let leftover: IdeasDraft | null = null;
// The closed board's last save (see the unmount below): a write made after the board closed waits for it.
let closing: Promise<unknown> = Promise.resolve();
let closingDraft: (() => IdeasDraft | null) | null = null; // what that save hasn't written yet
// The open board, for a Start that finishes after the board it was clicked on closed: its ideas (null while they
// load), and a change made through it (false while they load). For leaving the page: its unsaved change, `pause` and
// `resume` for its autosave, and `ask`, for a change to choose about before it is saved.
let openBoard: {
  doc: () => IdeasDoc | null; flush: () => Promise<string>; change: (fn: (d: IdeasDoc) => IdeasDoc) => boolean;
  draft: () => IdeasDraft | null; pause: () => void; resume: () => void; ask: (kept: IdeasDraft) => void;
} | null = null;

// Reloading or closing the page with a change not on disk: the browser asks first, and this tab keeps a copy
// (ideaRecovery.ts). A page back from the back/forward cache still has its change and carries on, unless a later page
// in this tab dealt with the copy in between, or kept one of its own: then it asks.
const unsavedDraft = (): IdeasDraft | null => openBoard?.draft() ?? leftover ?? closingDraft?.() ?? null;
window.addEventListener('beforeunload', (ev) => {
  if (unsavedDraft()) ev.preventDefault();
});
window.addEventListener('pagehide', () => {
  const draft = unsavedDraft();
  if (draft) keepDraft(draft);
  openBoard?.pause(); // a page back from the cache first finds out what became of the copy
});
onReturn(() => {
  const later = keptElsewhere();
  if (!later && !draftTaken()) return openBoard?.resume();
  const kept = openBoard && later ? readDraft() : openBoard?.draft();
  if (kept) openBoard?.ask(kept);
  if (leftover) leftover = later ? null : {...leftover, recovered: true};
});
// Start video project, per idea and outside any one board (a board can close, and open again, while a folder is
// being made): busy while its create is in flight, else its refusal until `until`. Every open board shows it.
type StartState = {busy: true} | {busy: false; why: string; until: number};
const starts = new Map<string, StartState>();
const startWatchers = new Set<() => void>();
const setStart = (id: string, st: StartState | null) => {
  if (st) starts.set(id, st);
  else starts.delete(id);
  startWatchers.forEach((f) => f());
};

export async function flushIdeas(): Promise<string> {
  if (!openBoard) throw new Error('Wait for the Ideas board to open.');
  return openBoard.flush();
}

// Keep the project's link and existing checklist. Don't apply an old script
// over a change the creator has made since the suggestion was requested.
export function acceptIdea(idea: IdeaSuggestion): boolean {
  const board = openBoard;
  if (!board?.doc()) return false;
  if (idea.id) {
    const current = board.doc()?.ideas.find(i => i.id === idea.id);
    if (!current || !idea.original || (['title', 'script', 'hook', 'pillar'] as const).some(key => current[key] !== idea.original![key])) return false;
  }
  const id = idea.id ?? newId('i');
  return board.change(doc => {
    if (!idea.id) {
      const {title, hook, pillar, script, shots} = idea;
      const card: Idea = {title, hook, pillar, script, shots, id, template: '', created: new Date().toISOString().slice(0, 10), project: null, status: idea.script ? 'scripted' : 'idea'};
      return {...doc, ideas: [card, ...doc.ideas]};
    }
    return {...doc, ideas: doc.ideas.map(i => {
      if (i.id !== idea.id) return i;
      const extras = idea.shots.filter(s => !i.shots.some(existing => existing.text === s.text));
      return {...i, title: idea.title || i.title, hook: idea.hook || i.hook, pillar: idea.pillar || i.pillar, script: idea.script || i.script, shots: [...i.shots, ...extras], status: i.status === 'idea' && idea.script ? 'scripted' : i.status};
    })};
  });
}

export const IdeasView: React.FC<Props> = ({setContext, ask, openProject, onUnsaved, onRestored}) => {
  const [doc, setDoc] = useState<IdeasDoc | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  // A short note in the top bar; `full` is its tooltip. A timer clears only its own note, not a later one.
  const [toast, setToast] = useState<{msg: string; full?: string} | null>(null);
  const toastSeq = useRef(0);
  const flash = (msg: string, ms: number, full?: string) => {
    const seq = ++toastSeq.current;
    setToast({msg, full});
    setTimeout(() => {
      if (toastSeq.current === seq) setToast(null);
    }, ms);
  };
  const [sure, setSure] = useState(false); // Delete was clicked once: it asks before deleting
  const [, startsChanged] = useReducer((n: number) => n + 1, 0); // `starts` changed: show it
  useEffect(() => {
    startWatchers.add(startsChanged);
    return () => {
      startWatchers.delete(startsChanged);
    };
  }, []);
  useEffect(() => setSure(false), [sel]);
  // Esc: a Delete that asks is kept, else the drawer closes; in one of its fields, Esc first leaves the field.
  useEffect(() => {
    if (!sel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
      const t = e.target instanceof Element ? e.target : null;
      if (t && t !== document.body && !t.closest('.ideas')) return; // the assistant panel's keys are its own
      if (t?.closest('input, textarea, select')) (t as HTMLElement).blur();
      else if (sure) setSure(false);
      else setSel(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sel, sure]);
  const savedHash = useRef('');
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const docRef = useRef<IdeasDoc | null>(null);
  const tell = useRef({onUnsaved, onRestored});
  tell.current = {onUnsaved, onRestored};
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const blocked = useRef<Conflict | null>(null);
  const topbar = useContext(TopbarSlot);
  const alive = useRef(true);
  const revision = useRef(0);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));

  const showConflict = useCallback((value: Conflict | null) => {
    blocked.current = value;
    setConflict(value);
    setSaveError(null);
    setToast(null);
  }, []);

  // The change not on disk yet, if any, with the version it started from.
  const draft = useCallback((): IdeasDraft | null => dirty.current && docRef.current
    ? {doc: docRef.current, base: savedHash.current, recovered: blocked.current === 'recovered'} : null, []);

  // Only the most recent document can clear the dirty flag. A second save
  // waits for the hash returned by the first, even as the board is closing.
  // While the board asks, only a choice saves. Just "Keep mine" overwrites a
  // changed file: recovered work goes out on its base, and may be refused.
  const save = useCallback((choice?: 'recovered' | 'mine'): Promise<boolean> => {
    clearTimeout(timer.current);
    const send = async () => {
      const current = docRef.current;
      if (!current || !dirty.current) return true;
      if (blocked.current && !choice) return false;
      try {
        const result = await api.saveIdeas(current, choice === 'mine' ? undefined : savedHash.current);
        savedHash.current = result.hash;
        forgetDraft();
        if (docRef.current === current) dirty.current = false;
        else if (choice && alive.current) timer.current = setTimeout(() => void save(), 500); // typed meanwhile
        blocked.current = null;
        if (alive.current) showConflict(null);
        return true;
      } catch (error) {
        if (!alive.current) return false;
        if (error instanceof HttpError && error.status === 409) {
          showConflict('disk');
        } else {
          setToast(null);
          setSaveError(error instanceof Error ? error.message : String(error));
          if (!blocked.current) timer.current = setTimeout(() => void save(), 3000);
        }
        return false;
      }
    };
    chain.current = chain.current.then(send, send);
    return chain.current;
  }, [showConflict]);

  const schedule = useCallback(() => {
    if (!alive.current || blocked.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 500);
  }, [save]);
  const withTopbar = (el: React.ReactElement) => (topbar ? createPortal(el, topbar) : el);

  // asked: a change to choose about, already waiting (it is compared with the disk first).
  const load = useCallback(async (quiet = false, discard = false, asked?: IdeasDraft) => {
    const token = ++revision.current;
    try {
      await closing;
      if (discard) await chain.current; // a choice still being saved lands first
      const latest = await api.ideas();
      if (!alive.current || revision.current !== token || (!discard && !asked && dirty.current)) return;
      setLoadError(null);
      const kept = asked ?? (!quiet && !discard ? leftover ?? readDraft() : null);
      if (kept) draftShown();
      // Recovered, but its save did land: nothing to choose.
      const left = kept?.recovered && sameIdeas(kept.doc, latest.doc) ? null : kept;
      const next = left?.doc ?? latest.doc;
      savedHash.current = left?.base ?? latest.hash;
      docRef.current = next;
      setDoc(next);
      dirty.current = !!left;
      showConflict(left?.recovered ? 'recovered' : left && left.base !== latest.hash ? 'disk' : null);
      if (discard || (kept && !left)) forgetDraft();
      if (kept) {
        leftover = null;
        tell.current.onRestored?.();
        if (left && !blocked.current) {
          schedule();
          flash('Your changes are back.', 6000);
        }
      } else if (quiet || discard) {
        flash('Ideas updated', 2500);
      }
    } catch (error) {
      if (alive.current && revision.current === token) setLoadError(error instanceof Error ? error.message : String(error));
    }
  }, [schedule, showConflict]);

  useEffect(() => {
    alive.current = true;
    void load();
    const stop = onEvent(ev => {
      if (!docRef.current || dirty.current) return;
      if (ev.type === 'resync' || (ev.type === 'file' && ev.path === 'ideas.json' && ev.hash !== savedHash.current)) void load(true);
    });
    return () => {
      stop();
      alive.current = false;
      revision.current++;
      clearTimeout(timer.current);
      if (!dirty.current || !docRef.current) return;
      closingDraft = draft;
      closing = save().then(ok => {
        closingDraft = null;
        if (ok) return;
        leftover = draft();
        tell.current.onUnsaved?.();
      });
    };
  }, [save, load, draft]);

  const update = useCallback((fn: (d: IdeasDoc) => IdeasDoc) => {
    if (!docRef.current) return;
    revision.current++;
    docRef.current = fn(docRef.current);
    setDoc(docRef.current);
    dirty.current = true;
    schedule();
  }, [schedule]);


  const setIdea = (id: string, patch: Partial<Idea>) =>
    update((d) => ({...d, ideas: d.ideas.map((i) => (i.id === id ? {...i, ...patch} : i))}));
  const updateRef = useRef(update);
  updateRef.current = update;
  useEffect(() => {
    const me = {
      doc: () => docRef.current,
      flush: async () => {
        if (!docRef.current || !(await save()) || dirty.current) throw new Error('Save the board or resolve its conflict before sending.');
        return savedHash.current;
      },
      change: (fn: (d: IdeasDoc) => IdeasDoc) => {
        if (!docRef.current) return false;
        updateRef.current(fn);
        return true;
      },
      draft,
      pause: () => clearTimeout(timer.current),
      resume: () => {
        if (dirty.current) schedule();
      },
      ask: (kept: IdeasDraft) => {
        clearTimeout(timer.current);
        if (dirty.current) showConflict('recovered'); // nothing is saved meanwhile
        void load(false, false, {...kept, recovered: true});
      },
    };
    openBoard = me;
    return () => {
      if (openBoard === me) openBoard = null;
    };
  }, [save, load, draft, schedule, showConflict]);

  const idea = doc?.ideas.find((i) => i.id === sel) || null;
  const startState = idea ? starts.get(idea.id) : undefined; // Start video project: starting, or refused

  useEffect(() => {
    setContext(
      `view=ideas file=videos/ideas.json ideas=${doc?.ideas.length ?? 0}` +
        (idea ? ` | selected idea=${idea.id} "${idea.title}" status=${idea.status} template="${idea.template}"` : ' | selected idea=none'),
    );
  }, [doc, idea, setContext]);

  if (!doc && loadError) return <div className="empty">{loadError} <button onClick={() => void load()}>Try again</button></div>;
  if (!doc) return <div className="empty">loading ideas…</div>;

  const addIdea = () => {
    const i: Idea = {
      id: `i${Date.now().toString(36)}`,
      title: 'new idea',
      pillar: 'intern series',
      template: 'A: intern ep. N (music clock)',
      hook: '',
      status: 'idea',
      script: '',
      shots: [],
      project: null,
      created: new Date().toISOString().slice(0, 10),
    };
    update((d) => ({...d, ideas: [i, ...d.ideas]}));
    setSel(i.id);
  };

  // The link a Start makes (a change to the ideas as they are by then). If the board closed while the folder was
  // being made (its tab was left), it goes to the board open now, else straight to disk after the board's last save,
  // on top of a change that save kept. That doc is kept first, so a board opening meanwhile restores it linked.
  // Recovered work not chosen yet only gets the link: it still waits for the choice.
  const linkIdea = async (linked: (d: IdeasDoc) => IdeasDoc) => {
    if (alive.current) return update(linked);
    await closing;
    if (openBoard?.change(linked)) return;
    const kept = leftover;
    if (kept?.recovered) {
      leftover = {...kept, doc: linked(kept.doc)};
      return;
    }
    let next: IdeasDoc | null = null;
    try {
      const source = kept ?? await api.ideas().then<{doc: IdeasDoc; base: string}>(r => ({doc: r.doc, base: r.hash}));
      if (openBoard?.change(linked)) return;
      next = linked(source.doc);
      leftover = {doc: next, base: source.base};
      await api.saveIdeas(next, source.base);
      if (leftover?.doc === next) {
        leftover = null;
        forgetDraft();
        if (kept) tell.current.onRestored?.();
      }
    } catch {
      if (next && leftover?.doc !== next) return;
      const d = leftover?.doc ?? docRef.current;
      if (!d) return;
      if (d !== next) leftover = {doc: linked(d), base: leftover?.base ?? savedHash.current};
      tell.current.onUnsaved?.();
    }
  };

  // A folder of its own: one another idea already uses gets -2, -3… (a folder no idea uses is opened, as the
  // picker's Create does). The button reads "Starting…" until the server answers, at least 0.3 s, so a click
  // always shows (a retry refused again too); a click meanwhile does nothing, on any board.
  const startProject = async (i: Idea) => {
    if (starts.get(i.id)?.busy) return;
    setStart(i.id, {busy: true});
    const t0 = performance.now();
    const base = slug(i.title);
    const taken = new Set(doc.ideas.filter((x) => x.id !== i.id && x.project).map((x) => x.project!.replace(/^videos\//, '')));
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    let r: {name: string};
    try {
      r = await api.createProject(name);
    } catch (e) {
      await new Promise((ok) => setTimeout(ok, Math.max(0, 300 - (performance.now() - t0))));
      // Said on the button itself, where it was clicked (in the top bar it crowded the notes, and the save error
      // hid it): amber for 8 s, also on a board opened again meanwhile, the reason in its tooltip, and a click
      // tries again.
      const until = Date.now() + 8000;
      setStart(i.id, {busy: false, why: `videos/${name}: ${(e instanceof Error ? e.message : String(e)).replace(/\.+$/, '')}`, until});
      setTimeout(() => {
        const st = starts.get(i.id);
        if (st && !st.busy && st.until === until) setStart(i.id, null);
      }, 8000);
      return;
    }
    setStart(i.id, null);
    // The idea as it is now: deleted meanwhile, the folder stays but nothing is linked or opened; a status changed
    // meanwhile counts.
    const now = alive.current ? docRef.current : (openBoard?.doc() ?? leftover?.doc ?? docRef.current);
    if (now && !now.ideas.some((x) => x.id === i.id)) return;
    const link = (x: Idea): Idea => ({...x, project: `videos/${r.name}`, status: x.status === 'idea' || x.status === 'scripted' ? 'shooting' : x.status});
    void linkIdea((d) => ({...d, ideas: d.ideas.map((x) => (x.id === i.id ? link(x) : x))}));
    openProject(r.name);
  };

  // One answer per press: the second click of a double-click could land on the next question's button.
  const choose = (act: () => void) => (e: React.MouseEvent): void => {
    if (e.detail < 2) act();
  };

  return (
    <div className="ideas">
      {/* In the top bar, like the save error: on the board it would cover the open drawer's title row. Both keep
          their one line, and a failing save outranks the note (it says the changes are there, not yet saved). */}
      {toast && !saveError ? withTopbar(<div className="toast" data-ideas-toast title={toast.full}>{toast.msg}</div>) : null}
      {saveError ? withTopbar(<span className="save-error" data-ideas-error title={`Couldn't save the ideas (${saveError}). ${conflict ? 'Choose again on the board.' : 'Trying again every 3 s.'}`}>Ideas not saved: {conflict ? 'choose again' : 'retrying…'}</span>) : null}
      {/* Keyed: a second question is a new alert with new buttons, so a held Enter can't answer it too. */}
      {conflict && <div key={conflict} role="alert" className="ideas-conflict">
        <span>{conflict === 'recovered'
          ? 'Recovered unsaved changes are shown here. Your saved board stays as it is until you choose.'
          : 'Ideas changed in another window. Your version is still here.'}</span>
        <button onClick={choose(() => void load(false, true))}>Load disk version</button>
        {conflict === 'recovered'
          ? <button onClick={choose(() => void save('recovered'))}>Keep recovered work</button>
          : <button onClick={choose(() => void save('mine'))}>Keep mine</button>}
      </div>}
      {loadError && <div role="alert" className="ideas-conflict">{loadError}<button onClick={() => void load(true)}>Try again</button></div>}
      <div className="ideas-bar">
        <button className="primary" onClick={addIdea}>+ New idea</button>
        <button onClick={() => ask('Suggest 5 new video ideas with a hook and pillar for each. Avoid company material on camera.')}>
          Brainstorm 5 with the assistant
        </button>
        <span className="muted small">Ideas live in <code>videos/ideas.json</code>. Review suggestions before adding them.</span>
      </div>
      <div className="board">
        {COLUMNS.map((col) => (
          <div key={col.key} className="column">
            <h4>{col.label} <span className="muted">{doc.ideas.filter((i) => i.status === col.key).length}</span></h4>
            {doc.ideas.filter((i) => i.status === col.key).map((i) => (
              <button key={i.id} className={`card ${sel === i.id ? 'sel' : ''}`} onClick={() => setSel(i.id)}>
                <div className="card-title">{i.title}</div>
                <div className="muted small">{i.pillar} · {i.template.split(':')[0]}</div>
                {i.shots.length ? <div className="muted small">shots {i.shots.filter((s) => s.done).length}/{i.shots.length}</div> : null}
              </button>
            ))}
            {!doc.ideas.some((i) => i.status === col.key) ? <div className="column-empty">Nothing here yet</div> : null}
          </div>
        ))}
      </div>

      {idea ? (
        <section className="idea-detail">
          <div className="row">
            <input className="title-input" value={idea.title} onChange={(e) => setIdea(idea.id, {title: e.target.value})} />
            <select value={idea.status} onChange={(e) => setIdea(idea.id, {status: e.target.value as IdeaStatus})}>
              {COLUMNS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
            <button onClick={() => setSel(null)}>Close</button>
          </div>
          <div className="row">
            <label className="field col grow"><span>Pillar</span>
              <input value={idea.pillar} onChange={(e) => setIdea(idea.id, {pillar: e.target.value})} /></label>
            <label className="field col grow"><span>Template</span>
              <input value={idea.template} onChange={(e) => setIdea(idea.id, {template: e.target.value})} /></label>
          </div>
          <label className="field col"><span>Hook (first 2 seconds)</span>
            <input value={idea.hook} onChange={(e) => setIdea(idea.id, {hook: e.target.value})} /></label>
          <div className="detail-cols">
            <label className="field col grow"><span>Script / beats</span>
              <textarea rows={14} value={idea.script} onChange={(e) => setIdea(idea.id, {script: e.target.value})} /></label>
            <ShotList key={idea.id} idea={idea} onChange={(shots) => setIdea(idea.id, {shots})} />
          </div>
          {sure ? (
            // Delete asks once more, in place of the row (one line, or two in a narrow drawer: ideas.css).
            <div key="sure" className="row idea-actions idea-sure">
              <span>Delete this idea? This can't be undone.</span>
              <div className="spacer" />
              <button autoFocus onClick={() => setSure(false)}>Keep it</button>
              <button className="danger" onClick={() => { update((d) => ({...d, ideas: d.ideas.filter((x) => x.id !== idea.id)})); setSel(null); }}>Delete</button>
            </div>
          ) : (
            <div key="actions" className="row wrap idea-actions">
              <button onClick={() => ask(`Write the script/beats and a shot list for idea ${idea.id} ("${idea.title}") using its template. Suggest a script and shot list for review. No company material on camera.`)}>
                Write script with the assistant
              </button>
              <button onClick={() => ask(`Give me 5 stronger hooks for idea ${idea.id} ("${idea.title}"). Don't edit the file; list them here.`)}>
                Better hooks
              </button>
              {idea.project ? (
                <button className="primary" title={`Open ${idea.project} in Edit`} onClick={() => openProject(idea.project!.replace(/^videos\//, ''))}>Open project</button>
              ) : startState?.busy ? (
                // aria-disabled, not disabled: the button keeps focus, and startProject ignores the click.
                <button className="primary" aria-busy="true" aria-disabled="true" title="Making the project folder…" onClick={() => void startProject(idea)}>Starting…</button>
              ) : startState ? (
                <button className="primary refused" title={`Couldn't start the project ${startState.why}. Click to try again.`} onClick={() => void startProject(idea)}>Start failed: retry</button>
              ) : (
                <button className="primary" onClick={() => void startProject(idea)}>Start video project</button>
              )}
              <div className="spacer" />
              <button className="danger" onClick={() => setSure(true)} title="Asks once more before it deletes">Delete</button>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
};
