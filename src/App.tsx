import React, {useCallback, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {api, onEvent, type ProjectSummary} from './api.ts';
import {ChatPanel, type ChatHandle} from './components/ChatPanel.tsx';
import {EditView, type EditorHandle} from './components/EditView.tsx';
import {EditorBoundary} from './components/EditorBoundary.tsx';
import {IdeasView} from './components/IdeasView.tsx';
import {ProjectPicker} from './components/ProjectPicker.tsx';
import {IconEdit, IconIdeas, IconSparkle, Logo} from './components/icons.tsx';
import {NoticeSlot, TopbarSlot} from './components/slots.ts';
import {ChatResizer, LayoutSwitch} from './components/WorkspaceChrome.tsx';
import {releaseFocusAfterMouse} from './focusRelease.ts';
import {readDraft, sameIdeas} from './ideaRecovery.ts';
import {recoverable, stillUnsaved} from './reloadRecovery.ts';
import {WorkspaceContext, useChatSlotFallback, useWorkspaceState, workspaceClasses} from './workspace.ts';

type Tab = 'ideas' | 'edit';
const IDEAS = '@ideas'; // the Ideas board in the unsaved notice (no project folder can be named this)

const load = (k: string, d: string) => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};
const store = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {}
};

export const App: React.FC = () => {
  const [tab, setTab] = useState<Tab>(() => (load('studio.tab', 'edit') as Tab));
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [projectError, setProjectError] = useState('');
  const startNew = useRef<(() => void) | null>(null);
  const [project, setProject] = useState<string>(''); // none until the library lists it, or the creator opens one
  // The project to start on: the last one open, which may be gone from the library by now.
  const startWith = useRef<string>(load('studio.project', ''));
  // The layout (Conversation or Timeline), Chat open or closed, and the panels around them (workspace.ts).
  const ws = useWorkspaceState();
  const {chatOpen, setChatOpen} = ws;
  const hasContext = tab === 'ideas' || !!project;
  const [appEl, setAppEl] = useState<HTMLDivElement | null>(null);
  useChatSlotFallback(appEl);
  const chat = useRef<ChatHandle>(null);
  // The top bar's right end, where the open editor puts its Export button.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // The open editor (Edit tab), for the chat's save-before-send and "Undo this turn".
  const editor = useRef<EditorHandle | null>(null);
  const register = useCallback((h: EditorHandle | null) => {
    editor.current = h;
  }, []);
  // While the editor can't show the project (EditorBoundary): a stand-in, so a chat turn on it can
  // still be tracked and undone.
  const standInRef = useRef<EditorHandle | null>(null);
  const standIn = useCallback((h: EditorHandle | null) => {
    standInRef.current = h;
  }, []);
  const [assistantBusy, setAssistantBusy] = useState(false);
  // Changes that couldn't be saved as their editor (a project's name) or the Ideas board (IDEAS) closed, or as
  // the page was last left: they come back when it opens again, and then its name leaves the notice.
  const [unsaved, setUnsaved] = useState<string[]>([]);
  const onUnsaved = useCallback((p: string) => setUnsaved((u) => (u.includes(p) ? u : [...u, p])), []);
  const onRestored = useCallback((p: string) => setUnsaved((u) => (u.includes(p) ? u.filter((x) => x !== p) : u)), []);
  // What was kept in this tab, once the disk is known not to have it (the save sent on leaving may have got through).
  // A project that can't be read, as when its folder was renamed, is named too. The one open asks by itself.
  const openNow = useRef('');
  openNow.current = tab === 'ideas' ? IDEAS : project;
  useEffect(() => {
    if (loading) return; // until then no project is open
    const name = async (what: string, unsavedStill: () => Promise<boolean>): Promise<void> => {
      if (what !== openNow.current && await unsavedStill() && what !== openNow.current) onUnsaved(what);
    };
    for (const p of recoverable()) {
      void name(p, () => api.project(p).then((d) => stillUnsaved(p, d.edit), () => recoverable().includes(p)));
    }
    const ideas = readDraft();
    if (ideas) void name(IDEAS, () => api.ideas().then(({doc}) => !sameIdeas(ideas.doc, doc), () => true));
  }, [loading, onUnsaved]);
  const [noticeSlot, setNoticeSlot] = useState<HTMLElement | null>(null); // the open editor's (NoticeSlot)
  // What the creator is looking at, sent with every chat message.
  const context = useRef<string>('');
  const setContext = useCallback((c: string) => {
    context.current = c;
  }, []);

  // Only the newest request fills the list: an older answer may still hold a cover that a save has masked.
  const listRequest = useRef(0);
  const loadProjects = useCallback(async (): Promise<ProjectSummary[]> => {
    const request = ++listRequest.current;
    const list = await api.projects();
    if (request === listRequest.current) setProjects(list);
    return list;
  }, []);

  const refreshProjects = useCallback(async () => {
    try {
      const p = await loadProjects();
      setProjectError('');
      const initial = p.find(({name}) => name === startWith.current) ?? p[0];
      if (initial) setProject(current => current || initial.name);
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : 'Could not load the video library.');
      throw error;
    } finally {
      setLoading(false);
    }
  }, [loadProjects]);

  // Controls the mouse used give the keyboard back (focusRelease.ts).
  useEffect(() => releaseFocusAfterMouse(), []);

  useEffect(() => {
    refreshProjects().catch(() => {});
    // Keep the picker's covers, titles and render links current.
    return onEvent((e) => {
      if (e.type === 'resync' || (e.type === 'render' && e.stage === 'done') || (e.type === 'file' && /(^|\/)(edit|ideas)\.json$/.test(e.path))) {
        loadProjects().catch(() => {});
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const remember = (): void => store('studio.tab', tab);
    remember();
    window.addEventListener('pageshow', remember); // Back to this page (startOver.ts): it loads on what it had open
    return () => window.removeEventListener('pageshow', remember);
  }, [tab]);
  useEffect(() => {
    if (project) store('studio.project', project); // with none open, the last one stays remembered
  }, [project]);

  // The editor may hold a choice the creator hasn't made yet (the "changed on disk" banner).
  const leave = () => editor.current?.canLeave() ?? true;
  const pickTab = (t: Tab) => {
    if (t !== tab && tab === 'edit' && !leave()) return;
    setTab(t);
  };
  const pickProject = (name: string) => {
    if (name !== project && tab === 'edit' && !leave()) return;
    setProject(name);
  };

  const openProject = async (name: string) => {
    startWith.current = name; // if this list fails with nothing open yet, Try again opens it
    await refreshProjects();
    setProject(name);
    setTab('edit');
  };

  const newProject = async (name: string) => {
    const r = await api.createProject(name);
    await openProject(r.name);
  };

  // The notice heads the open editor's column of notices; with no editor open, it sits in the top bar (it
  // never floats over the board or a panel).
  // In the top bar it is kept short, so the instruction stays in view next to the board's notes: two or more are
  // counted, and the sentence ends at "open it again." (the names and the rest are in the tooltip).
  const gone = (p: string): boolean => p !== IDEAS && !loading && !projectError && !projects.some(({name}) => name === p);
  const names = unsaved.map((u) => (u === IDEAS ? 'the Ideas board' : gone(u) ? `${u} (not in the library now)` : u));
  const say = (what: string, whole = true) => `Changes not saved in ${what}: open ${names.length < 2 ? 'it' : 'them'} again${whole ? ' to get them back' : ''}.`;
  const noticeText = names.length ? say(names.length < 2 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`) : '';
  const videos = unsaved.filter((u) => u !== IDEAS).length;
  const counted = `${videos} video${videos === 1 ? '' : 's'}`;
  const shown = noticeSlot ? noticeText : say(names.length < 2 ? names[0] : unsaved.includes(IDEAS) ? `${counted} and the Ideas board` : counted, false);
  const notice = names.length ? (
    <div className="app-notice" data-unsaved-notice title={`${noticeText} Reopen unsaved work before closing or reloading this tab. It stays only in this tab and can be lost.`}>
      <span>{shown}</span>
      <button onClick={() => setUnsaved([])}>OK</button>
    </div>
  ) : null;

  const ask = (message: string) => {
    ws.showChat(); // open, and in front of the properties where they share a column
    chat.current?.send(message);
  };

  return (
    <WorkspaceContext.Provider value={ws}>
    <div className={`app ${workspaceClasses(hasContext ? ws : {...ws, chatOpen: false})}`} ref={setAppEl}>
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <Logo />
            <span>Studio</span>
          </div>
          <nav className="tabs">
            <button className={tab === 'ideas' ? 'on' : ''} onClick={() => pickTab('ideas')}><IconIdeas />Ideas</button>
            <button className={tab === 'edit' ? 'on' : ''} onClick={() => pickTab('edit')}><IconEdit />Edit</button>
          </nav>
        </div>
        <div className="topbar-center">
          {tab === 'edit' ? (
            <ProjectPicker
              startNew={startNew}
              projects={projects}
              current={project}
              onPick={pickProject}
              onNew={async (name) => {
                if (leave()) await newProject(name);
              }}
              onOpen={() => refreshProjects().catch(() => {})}
            />
          ) : (
            <span className="topbar-title">Ideas board</span>
          )}
        </div>
        <div className="topbar-right">
          {notice && !noticeSlot ? notice : null}
          {tab === 'edit' && project ? <LayoutSwitch ws={ws} /> : null}
          {hasContext && <button className={`claude-toggle ${chatOpen ? 'on' : ''}`} onClick={() => setChatOpen(!chatOpen)} title={chatOpen ? 'Hide chat' : 'Show chat'} aria-pressed={chatOpen}>
            <IconSparkle />
            <span className="claude-toggle-word">Chat</span>
          </button>}
          <div className="topbar-slot" ref={setSlot} />
        </div>
      </header>
      <TopbarSlot.Provider value={slot}>
      <NoticeSlot.Provider value={setNoticeSlot}>
      <main className="main">
        {notice && noticeSlot ? createPortal(notice, noticeSlot) : null}
        {tab === 'edit' ? (
          project ? (
            <EditorBoundary key={project} project={project} setContext={setContext} standIn={standIn}>
              <EditView project={project} setContext={setContext} ask={ask} assistantBusy={assistantBusy} register={register} onUnsaved={onUnsaved} onRestored={onRestored} />
            </EditorBoundary>
          ) : (
            <div className="library-start">
              {loading ? <p role="status">Opening your library…</p> : projectError ? <>
                <p role="alert">{projectError}</p>
                <button onClick={() => void refreshProjects().catch(() => {})}>Try again</button>
              </> : <>
                <Logo />
                <h1>Start your first video</h1>
                <p>Name your project, bring in a few recordings and shape the cut by hand or in chat.</p>
                <div className="row">
                  <button className="primary" onClick={() => startNew.current?.()}>+ New video</button>
                  <button onClick={() => pickTab('ideas')}>Plan an idea</button>
                </div>
              </>}
            </div>
          )
        ) : (
          <IdeasView setContext={setContext} ask={ask} openProject={openProject} onUnsaved={() => onUnsaved(IDEAS)} onRestored={() => onRestored(IDEAS)} />
        )}
      </main>
      </NoticeSlot.Provider>
      </TopbarSlot.Provider>
      {/* Always mounted, beside the editor: styles.css places it over the editor's chat slot (or in the
          board's right column), so changing layout never remounts it. */}
      <ChatPanel
        ref={chat}
        hidden={!chatOpen || !hasContext}
        view={tab}
        project={tab === 'edit' ? project : undefined}
        getContext={() => context.current}
        getEditor={() => (tab === 'edit' ? editor.current ?? standInRef.current : null)}
        onBusy={setAssistantBusy}
      />
      {chatOpen && hasContext ? <ChatResizer /> : null}
    </div>
    </WorkspaceContext.Provider>
  );
};
