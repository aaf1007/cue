import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {api, onEvent, type ProjectSummary} from './api.ts';
import {ChatPanel, type ChatHandle} from './components/ChatPanel.tsx';
import {EditView, type EditorHandle} from './components/EditView.tsx';
import {EditorBoundary} from './components/EditorBoundary.tsx';
import {HomeView, type HomeProps} from './components/HomeView.tsx';
import {IconHome} from './components/homeIcons.tsx';
import {IconChat, Logo} from './components/icons.tsx';
import {KeyboardGuide} from './components/KeyboardGuide.tsx';
import {ProjectPicker} from './components/ProjectPicker.tsx';
import {SettingsMenu} from './components/SettingsMenu.tsx';
import {NoticeSlot, TopbarSlots} from './components/slots.ts';
import {SideResizer} from './components/WorkspaceChrome.tsx';
import {releaseFocusAfterMouse} from './focusRelease.ts';
import {recoverable, stillUnsaved} from './reloadRecovery.ts';
import {read, useChatSlotFallback, useWorkspaceState, workspaceClasses, WorkspaceContext, write} from './workspace.ts';

type View = 'home' | 'edit';

export const App: React.FC = () => {
  // A reload with a project open comes back to it, once the library lists it. Anything else starts on Home.
  const [startWith, setStartWith] = useState(() => (read('studio.tab') === 'edit' && read('studio.project')) || '');
  const [view, setView] = useState<View>(startWith ? 'edit' : 'home');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [projectError, setProjectError] = useState('');
  // The project in the editor. On Home it stays the last one open, and Chat with it: an answer on its way arrives.
  const [project, setProject] = useState('');
  const editing = view === 'edit' && !!project;
  const ws = useWorkspaceState(); // what the editor shows around the video (workspace.ts)
  const [appEl, setAppEl] = useState<HTMLDivElement | null>(null);
  useChatSlotFallback(appEl);
  const chat = useRef<ChatHandle>(null);
  const [guide, setGuide] = useState(false); // the keyboard guide
  // The top bar's places for the open editor's own controls (slots.ts).
  const [status, setStatus] = useState<HTMLElement | null>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const places = useMemo(() => ({status, tools, actions}), [status, tools, actions]);
  const [noticeSlot, setNoticeSlot] = useState<HTMLElement | null>(null); // the open editor's (NoticeSlot)
  // The open editor, for the chat's save-before-send and "Undo this turn".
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
  // Changes that couldn't be saved as their editor closed, or as the page was last left, by project: they come
  // back when it opens again, and then its name leaves the notice.
  const [unsaved, setUnsaved] = useState<string[]>([]);
  const onUnsaved = useCallback((p: string) => setUnsaved((u) => (u.includes(p) ? u : [...u, p])), []);
  // A project just made on Home, until its editor has loaded it.
  const opening = useRef<{project: string; opened: () => void; left: () => void} | null>(null);
  const onRestored = useCallback((p: string) => {
    setUnsaved((u) => (u.includes(p) ? u.filter((x) => x !== p) : u));
    if (opening.current?.project === p) opening.current.opened();
  }, []);
  // What was kept in this tab, once the disk is known not to have it (the save sent on leaving may have got through).
  // A project that can't be read, as when its folder was renamed, is named too. The one open asks by itself.
  const openNow = useRef('');
  openNow.current = view === 'edit' ? project : '';
  useEffect(() => {
    if (loading) return; // until then no project is open
    for (const p of recoverable()) {
      const unsavedStill = () => api.project(p).then((d) => stillUnsaved(p, d.edit), () => recoverable().includes(p));
      if (p !== openNow.current) void unsavedStill().then((still) => {if (still && p !== openNow.current) onUnsaved(p);});
    }
  }, [loading, onUnsaved]);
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
      const list = await loadProjects();
      setProjectError('');
      if (!startWith) return;
      if (list.some(({name}) => name === startWith)) setProject(startWith);
      else setView('home'); // gone since
      setStartWith('');
    } catch (error) {
      setProjectError(error instanceof Error ? error.message : 'Could not load the video library.');
      throw error;
    } finally {
      setLoading(false);
    }
  }, [loadProjects, startWith]);

  // Controls the mouse used give the keyboard back (focusRelease.ts).
  useEffect(() => releaseFocusAfterMouse(), []);

  useEffect(() => {
    refreshProjects().catch(() => {});
    // Keep the covers, lengths and render links current.
    return onEvent((e) => {
      if (e.type === 'resync' || (e.type === 'render' && e.stage === 'done') || (e.type === 'file' && /(^|\/)edit\.json$/.test(e.path))) {
        loadProjects().catch(() => {});
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const remember = (): void => {
      write('studio.tab', view);
      if (project) write('studio.project', project); // with none open, the last one stays remembered
    };
    remember();
    window.addEventListener('pageshow', remember); // Back to this page (startOver.ts): it loads on what it had open
    return () => window.removeEventListener('pageshow', remember);
  }, [view, project]);

  // The editor may hold a choice the creator hasn't made yet (the "changed on disk" banner).
  const leave = () => editor.current?.canLeave() ?? true;
  const goTo = (next: View, name = project): void => {
    if (opening.current?.project !== name || next === 'home') opening.current?.left();
    setProject(name);
    setView(next);
  };
  const goHome = () => {
    if (!leave()) return;
    goTo('home');
    loadProjects().catch(() => {});
  };

  const newProject = async (name: string) => {
    const made = await api.createProject(name);
    await loadProjects();
    goTo('edit', made.name);
  };

  const ask: (...message: Parameters<ChatHandle['send']>) => void = (...message) => {
    ws.showChat();
    chat.current?.send(...message);
  };

  // Home hands over a project whose footage is in its folder. It opens, and once its editor has loaded, Chat gets the
  // request. Refused while Home is still up when the project can't be read, and later if the creator leaves first.
  const start: HomeProps['onStart'] = async (name, words, {frames}) => {
    await api.project(name);
    await loadProjects();
    const loaded = new Promise<void>((resolve, reject) => {
      goTo('edit', name);
      const settle = (done: () => void) => () => {
        opening.current = null;
        done();
      };
      opening.current = {project: name, opened: settle(resolve), left: settle(() => reject(new Error('You left before it opened.')))};
    });
    await loaded;
    await new Promise((drawn) => setTimeout(drawn)); // the editor says what it shows as it draws it
    if (words !== null) ask(words, {frames, firstCut: true});
  };

  // It heads the open editor's column of notices, or Home's page. An editor that failed has neither, so there it sits
  // in the top bar, kept short: two or more are counted, and the sentence ends at "open it again." (its tooltip has
  // the rest).
  const gone = (p: string): boolean => !loading && !projectError && !projects.some(({name}) => name === p);
  const names = unsaved.map((p) => (gone(p) ? `${p} (not in the library now)` : p));
  const them = names.length < 2 ? 'it' : 'them';
  const noticeText = `Changes not saved in ${names.length < 2 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`}: open ${them} again to get them back.`;
  const inBar = view === 'edit' && !noticeSlot;
  const notice = names.length ? (
    <div className="app-notice" data-unsaved-notice title={`${noticeText} Reopen unsaved work before closing or reloading this tab. It stays only in this tab and can be lost.`}>
      <span>{inBar ? `Changes not saved in ${names.length < 2 ? names[0] : `${names.length} projects`}: open ${them} again.` : noticeText}</span>
      <button onClick={() => setUnsaved([])}>OK</button>
    </div>
  ) : null;
  const settings = <SettingsMenu onKeys={() => setGuide(true)}/>;

  return (
    <WorkspaceContext.Provider value={ws}>
    <div className={`app on-${view} ${editing ? workspaceClasses(ws) : ''}`} ref={setAppEl}>
      {view === 'home' ? (
        <HomeView projects={projects} loading={loading} error={projectError} onRetry={() => void refreshProjects().catch(() => {})}
          onOpen={(name) => goTo('edit', name)} onStart={start} settings={settings} notice={notice}/>
      ) : (
        <>
          <header className="topbar">
            <div className="topbar-left">
              <button className="tb-logo" aria-label="Studio home" title="Home" onClick={goHome}><Logo size={24}/></button>
              <button className="tb-home" aria-label="Home" title="All your projects" onClick={goHome}><IconHome/><span>Home</span></button>
              {project ? (
                <ProjectPicker
                  projects={projects}
                  current={project}
                  onPick={(name) => {
                    if (name !== project && leave()) goTo('edit', name);
                  }}
                  onNew={async (name) => {
                    if (leave()) await newProject(name);
                  }}
                  onOpen={() => loadProjects().catch(() => {})}
                />
              ) : null}
              <div className="topbar-status" ref={setStatus}/>
            </div>
            <div className="topbar-tools" ref={setTools}/>
            <div className="topbar-right">
              {inBar ? notice : null}
              {editing && !noticeSlot ? ( // an editor that failed has no strip of buttons
                <button className={`icon-btn claude-toggle ${ws.sideOpen ? 'on' : ''} ${assistantBusy ? 'busy' : ''}`} onClick={() => ws.setSideOpen(!ws.sideOpen)} title={ws.sideOpen ? 'Hide chat' : 'Show chat'} aria-label="Chat" aria-pressed={ws.sideOpen}>
                  <IconChat/>
                </button>
              ) : null}
              <div className="topbar-slot" ref={setActions}/>
              {settings}
            </div>
          </header>
          <TopbarSlots.Provider value={places}>
          <NoticeSlot.Provider value={setNoticeSlot}>
          <main className="main">
            {notice && noticeSlot ? createPortal(notice, noticeSlot) : null}
            {project ? (
              <EditorBoundary key={project} project={project} setContext={setContext} standIn={standIn}>
                <EditView project={project} setContext={setContext} ask={ask} assistantBusy={assistantBusy} register={register} onUnsaved={onUnsaved} onRestored={onRestored} onKeys={() => setGuide(true)}/>
              </EditorBoundary>
            ) : (
              <div className="library-start">
                {projectError ? <>
                  <p role="alert">{projectError}</p>
                  <button onClick={() => void refreshProjects().catch(() => {})}>Try again</button>
                </> : <p role="status">Opening {startWith}…</p>}
              </div>
            )}
          </main>
          </NoticeSlot.Provider>
          </TopbarSlots.Provider>
        </>
      )}
      {/* Beside the editor, never inside it: styles.css places it over the editor's chat slot, so nothing that changes
          around the video, nor going Home, remounts it. */}
      {project ? (
        <ChatPanel
          ref={chat}
          hidden={!editing}
          project={project}
          getContext={() => context.current}
          getEditor={() => editor.current ?? standInRef.current}
          onBusy={setAssistantBusy}
        />
      ) : null}
      {editing ? <SideResizer/> : null}
      {guide ? <KeyboardGuide onClose={() => setGuide(false)}/> : null}
    </div>
    </WorkspaceContext.Provider>
  );
};
