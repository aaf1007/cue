import {DirectionBook} from './directionBook.ts';
import {useTeams} from './useTeams.ts';
import {HelpTips} from './HelpTips.tsx';
import {EditingProvider} from './EditingContext.tsx';
import {type MatchSetup} from '../../shared/referenceMatch.ts';
import React, {lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {DesktopLibrary, DesktopMedia, DesktopProject, DesktopVideo} from '../../shared/desktopLibrary.ts';
import {STARTER_STYLES, type DesktopStyle} from '../../shared/desktopStyle.ts';
import {api, onEvent, type ProjectSummary} from '../api.ts';
import type {EditorHandle} from '../components/EditView.tsx';
import {IconClose} from '../components/icons.tsx';
import {releaseFocusAfterMouse} from '../focusRelease.ts';
import {draftUsesRecording} from '../reloadRecovery.ts';
import {retainedHistoryOwner} from '../undoMemory.ts';
import {useTheme} from '../theme.ts';
import {read, write} from '../workspace.ts';
import {desktopApi} from './api.ts';
import {Navigation} from './Navigation.tsx';
import {navigationItems, stylePosters} from './navigation.ts';
import {NewVideo, type NewVideoEntry} from './NewVideo.tsx';
import {readPreferences, writePreferences, type Preferences} from './preferences.ts';
import {ProjectDialog, type NameTarget} from './ProjectDialog.tsx';
import {initialScreen, refreshLocation, usableLibrary, type Location, type Screen} from './session.ts';
import {loadStyles, saveStyle} from './styleBook.ts';
import type {StyleNavigation} from './Styles.tsx';
import type {EditorSnapshot} from './VideoWorkspace.tsx';
import type {WelcomeResult} from './Welcome.tsx';
import {completeWelcome, needsWelcome, welcomeChange} from './welcomeState.ts';
import {ExportTray} from './ExportTray.tsx';
import './settings.css';
import './desktop.css';

const Library = lazy(async () => ({default: (await import('./Library.tsx')).Library}));
const CreatorInsights = lazy(async () => ({default: (await import('./CreatorInsights.tsx')).CreatorInsights}));
const Teams = lazy(async () => ({default: (await import('./Teams.tsx')).Teams}));
const Settings = lazy(async () => ({default: (await import('./Settings.tsx')).Settings}));
const Styles = lazy(async () => ({default: (await import('./Styles.tsx')).Styles}));
const ImportProject = lazy(async () => ({default: (await import('./ImportProject.tsx')).ImportProject}));
const Recovery = lazy(async () => ({default: (await import('./Recovery.tsx')).Recovery}));
const RecordingRemoval = lazy(async () => ({default: (await import('./RecordingRemoval.tsx')).RecordingRemoval}));
const VideoWorkspace = lazy(async () => ({default: (await import('./VideoWorkspace.tsx')).VideoWorkspace}));
const Welcome = lazy(async () => ({default: (await import('./Welcome.tsx')).Welcome}));

type LibraryState = {library: DesktopLibrary; summaries: ProjectSummary[]};
const editing = (view: Screen): boolean => view === 'agent' || view === 'timeline';
const explain = (error: unknown): string => error instanceof Error ? error.message : 'Couldn’t load the library. Try again.';

function readStyles(): {styles: DesktopStyle[]; issue?: string} {
  try {
    return {styles: loadStyles()};
  } catch (error) {
    return {styles: STARTER_STYLES, issue: explain(error)};
  }
}

function initialLocation(library: DesktopLibrary): Location {
  let reloadView: string | undefined;
  try { reloadView = sessionStorage.getItem('cue.editor.view') ?? undefined; } catch { /* Cold opens use preferences. */ }
  const lastId = read('cue.last') ?? '';
  const usable = usableLibrary(library);
  const prefs = readPreferences();
  if ((prefs.startup === 'last' || reloadView) && library.videos.some(video => video.id === lastId)
    && !usable.videos.some(video => video.id === lastId)) return {view:'library', videoId:''};
  return initialScreen({prefs, videos: usable.videos, lastId, reloadView});
}

export function DesktopApp(): React.ReactElement {
  const [theme, changeTheme] = useTheme();
  const [prefs, setPrefs] = useState(readPreferences);
  const [sharingRevision, syncSharing] = React.useReducer((revision: number) => revision + 1, 0);
  const [sharingFailed, setSharingFailed] = useState(false);
  const [pendingMatch,setPendingMatch] = useState<{video:string; setup:MatchSetup}>();
  const [briefVideo, setBriefVideo] = useState<{id:string; model:Preferences['model']}>();
  const [book, setBook] = useState(readStyles);
  const [direction] = useState(()=>new DirectionBook());
  const [issue, setIssue] = useState(book.issue ?? '');
  const [data, setData] = useState<LibraryState>();
  const [tour, setTour] = useState<'initial' | 'replay' | 'closed'>();
  const available = useMemo(() => data && usableLibrary(data.library), [data?.library]);
  const [recovery, setRecovery] = useState<DesktopProject>();
  const [management, setManagement] = useState<{project: DesktopProject; recording?: DesktopMedia}>();
  const [location, setLocation] = useState<Location>();
  const references = useMemo(() => {
    if (!available || !data || !location?.videoId) return [];
    const saved = new Set(data.summaries.filter(item => item.clips > 0).map(item => item.name));
    return navigationItems(available, data.summaries, location.videoId).videos
      .filter(link => link.id !== location.videoId && saved.has(link.id))
      .map(link => ({id:link.id, title:link.projectTitle + ' / ' + link.title + ' · ' + link.duration}));
  }, [available, data, location?.videoId]);
  const [collapsed, setCollapsed] = useState(() => read('cue.collapsed') === 'true');
  const [nameTarget, setNameTarget] = useState<NameTarget>();
  const [importing, setImporting] = useState(false);
  const [libraryFilter, setLibraryFilter] = useState<string>();
  const [draft, setDraft] = useState<NewVideoEntry>();
  const [draftVersion, nextDraft] = useState(0);
  const [createdInBackground, setCreatedInBackground] = useState<DesktopVideo>();
  const [revision, bump] = useState(0);
  const [previewRevision, refreshPosters] = useState(0);
  const [preview, setPreview] = useState<EditorSnapshot>();
  const [back, setBack] = useState<Screen>('new');
  const [lastEdit, setLastEdit] = useState<'agent'|'timeline'>(prefs.view);
  const editor = useRef<EditorHandle | null>(null);
  const styleNavigation = useRef<StyleNavigation>(null);
  const motionNavigation = useRef<(go:()=>void)=>void>(null);
  const currentScreen = useRef({draft, location, mode:prefs.view});
  const request = useRef(0);

  useLayoutEffect(() => {
    currentScreen.current = {draft, location, mode:prefs.view};
  }, [draft, location, prefs.view]);

  useLayoutEffect(() => {
    let current = true;
    void desktopApi.setSharing({allowFrames: prefs.allowFrames, allowTranscript: prefs.allowTranscript}).then(
      () => { if (current) setSharingFailed(false); },
      () => { if (current) setSharingFailed(true); },
    );
    return () => { current = false; };
  }, [prefs.allowFrames, prefs.allowTranscript, sharingRevision]);

  const refresh = useCallback(async (): Promise<void> => {
    const current = ++request.current;
    try {
      const [library, summaries] = await Promise.all([desktopApi.library(), api.projects()]);
      if (request.current !== current) return;
      setTour(previous => previous ?? (needsWelcome({library, projectCount:summaries.length}) ? 'initial' : 'closed'));
      setData({library, summaries});
      setLocation(previous => previous ? refreshLocation(library, previous) : initialLocation(library));
    } catch (error) {
      if (request.current === current) setIssue(explain(error));
      throw error;
    }
  }, []);
  const reload = useCallback((): void => { void refresh().catch(() => {}); }, [refresh]);
  const teams = useTeams(tour==='closed',refresh,setIssue);

  useEffect(() => releaseFocusAfterMouse(), []);
  useEffect(() => {
    reload();
    let timer: ReturnType<typeof setTimeout>;
    const off = onEvent(event => {
      if (event.type === 'resync') syncSharing();
      if (event.type === 'protection' || event.type === 'resync') {
        ++request.current;
        setData(previous => previous && {...previous, summaries: []});
        setPreview(previous => previous && {...previous, media: []});
        bump(count => count + 1);
      } else if (event.type === 'proxy' && event.done === event.total) {
        refreshPosters(count => count + 1);
      } else if (event.type !== 'file' && !(event.type === 'render' && event.stage === 'done')) return;
      clearTimeout(timer);
      timer = setTimeout(reload, 150);
    });
    return () => {off(); clearTimeout(timer); ++request.current;};
  }, [reload]);
  useEffect(() => {
    if (!location) return;
    const {videoId, view} = location;
    if (editing(view)) setCreatedInBackground(item => item?.id === videoId ? undefined : item);
    if (videoId) write('cue.last', videoId);
    if (view === 'new') setDraft(entry => entry ?? {});
    if (view === 'agent' || view === 'timeline') setLastEdit(view);
    try {
      if (editing(view)) sessionStorage.setItem('cue.editor.view', view);
      else sessionStorage.removeItem('cue.editor.view');
    } catch { /* Local editing still works if session storage is unavailable. */ }
  }, [location]);

  function configure(change: Partial<Preferences>): boolean {
    const next = {...prefs, ...change};
    try {
      writePreferences(next);
      setPrefs(next);
      return true;
    } catch (error) {
      // A full preferences store must never undo a revocation for this session.
      if (change.allowFrames === false || change.allowTranscript === false) {
        setPrefs(previous => ({...previous, allowFrames: previous.allowFrames && next.allowFrames,
          allowTranscript: previous.allowTranscript && next.allowTranscript}));
      }
      setIssue(explain(error));
      return false;
    }
  }

  if (!data || !available || !location) return <div className="cue-desktop cue-loading">
    {issue ? <><p role="alert">{issue}</p><button className="cue-pill" onClick={reload}>Retry</button></> :
      <p role="status">Opening Cue…</p>}
  </div>;

  const {view, videoId} = location;
  const {library, summaries} = data;
  const {styles} = book;
  const video = available.videos.find(item => item.id === videoId);
  const project = library.projects.find(item => item.id === video?.projectId);
  const sourceTeam = location.fromTeam ? teams.teams.find(team=>team.id===location.fromTeam) : undefined;
  const active = editing(view);
  const snapshot = preview?.project === videoId ? preview : undefined;

  function finishWelcome(result: WelcomeResult): void {
    const change = welcomeChange(result, prefs);
    if (change && !configure(change)) setPrefs(previous => ({...previous, ...change}));
    completeWelcome();
    setTour('closed');
    if (tour === 'replay' && change) navigate(back);
  }

  const welcome = tour !== 'closed' && <Suspense fallback={<p role="status">Opening Cue…</p>}>
    <Welcome opening={tour === 'initial' ? 'practice' : 'connect'} reduced={prefs.reduceMotion} onFinish={finishWelcome}/>
  </Suspense>;
  if (tour === 'initial') return <div className="cue-desktop" data-view="welcome" data-reduce-motion={prefs.reduceMotion}>
    {welcome}
  </div>;

  function navigate(next: Screen, id = videoId, prepare?: () => void): void {
    function go(): void {
      if (editor.current && id !== videoId && !editor.current.canLeave()) return;
      setBriefVideo(undefined);
      editor.current?.assistant?.pause();
      if (next === 'settings' && view !== 'settings') setBack(view);
      if (next !== 'styles' && next !== 'settings') setPreview(undefined);
      prepare?.();
      const fromTeam=view==='teams' && next==='timeline'
        ? teams.teams.find(team=>team.rounds.some(round=>'v-'+round.id===id))?.id
        : undefined;
      setLocation({view: !id && editing(next) ? 'library' : next, videoId:id, fromTeam});
    }
    if (motionNavigation.current && (next!==view || id!==videoId)) motionNavigation.current(go);
    else if (styleNavigation.current) styleNavigation.current.leave(go);
    else go();
  }

  function newVideo(projectId?: string, media?: DesktopMedia[], styleId?: string): void {
    navigate('new', videoId, () => {
      if (projectId || media || styleId) setDraft({projectId, media, styleId});
      else setDraft(previous => previous ?? {});
    });
  }
  function open(id: string, mode = prefs.view): void {
    const target = library.videos.find(row => row.id === id);
    const owner = target && library.projects.find(row => row.id === target.projectId);
    if (owner && (target?.damage || owner.damage)) {
      setRecovery(owner);
      return;
    }
    navigate(mode, id);
  }
  function created(item: DesktopVideo, manual: boolean, setup?:MatchSetup, sendTo?:Preferences['model']): void {
    if (setup) setPendingMatch({video:item.id,setup});
    setData(previous => previous && {...previous, library: {...previous.library,
      videos: [item, ...previous.library.videos.filter(row => row.id !== item.id)]}});
    // The creator can visit a sibling or request a new draft while footage is copying.
    const current = currentScreen.current;
    const sameDraft = current.draft === draft;
    const showingDraft = current.location?.view === 'new';
    if (sameDraft && showingDraft && (!editor.current || editor.current.canLeave())) {
      setDraft(undefined);
      if (sendTo && !manual && !setup && current.mode === 'agent' && item.mediaIds.length && item.brief?.trim()) {
        setBriefVideo({id:item.id,model:sendTo});
      }
      setLocation({view: manual ? 'timeline' : current.mode, videoId: item.id});
    } else {
      if (sameDraft) setDraft(showingDraft ? {} : undefined);
      nextDraft(version => version + 1);
      setCreatedInBackground(item);
    }
    reload();
  }
  function nameSaved(createdProject?: DesktopProject): void {
    setNameTarget(undefined);
    if (createdProject) {
      setData({...data!, library: {...library, projects: [createdProject, ...library.projects]}});
      newVideo(createdProject.id);
    }
    reload();
  }
  function rename(kind: 'project'|'video', id: string): void {
    if (kind === 'project') {
      const item = library.projects.find(row => row.id === id);
      if (item) setNameTarget({kind, item});
    } else {
      const item = library.videos.find(row => row.id === id);
      if (item) setNameTarget({kind, item});
    }
  }
  function toggle(): void {
    setCollapsed(!collapsed);
    write('cue.collapsed', String(!collapsed));
  }
  function showLibrary(projectId?: string): void {
    setLibraryFilter(projectId);
    navigate('library');
  }
  function showStyles(): void {
    if (view === 'styles') return;
    const handle = editor.current;
    setPreview(handle?.project === videoId ? handle.snapshot?.() : undefined);
    navigate('styles');
  }
  async function saveBeforeRemoval(): Promise<void> {
    if (!management) throw new Error('Open the recording again.');
    const handle = editor.current;
    if (handle) {
      if (!handle.canLeave()) throw new Error('Check the open video and resolve the save conflict first.');
      await handle.flush();
    }
  }
  function localRemovalBlocker(): string | null {
    if (!management?.recording) return null;
    const {project, recording} = management;
    const handle = editor.current;
    const retained = retainedHistoryOwner(recording.src);
    for (const video of library.videos) {
      if (video.projectId !== project.id) continue;
      if (draftUsesRecording(video.id, recording.src)) {
        return 'Open “' + video.title + '” and check its unsaved work before removing this recording.';
      }
      if (retained === video.id || (handle?.project === video.id && handle.historyUses?.(recording.src))) {
        return 'Undo or Redo in “' + video.title + '” needs this recording. Keep it until you’re finished with that editing session.';
      }
    }
    return null;
  }
  async function refreshRecordings(): Promise<void> {
    bump(count => count + 1);
    await Promise.all([refresh(), editor.current?.refreshMedia?.()]);
  }
  async function applyStyle(next: NonNullable<EditorSnapshot['edit']>): Promise<void> {
    const handle = editor.current;
    if (!snapshot || handle?.project !== videoId || !handle.assistant) throw new Error('Reopen the video to apply this style.');
    direction.check(videoId,snapshot.edit,next);
    await handle.assistant.apply(snapshot.edit, next);
    open(videoId, lastEdit);
  }

  return <div className="cue-desktop" data-view={view} data-collapsed={collapsed}
    data-accent={prefs.accent} data-reduce-motion={prefs.reduceMotion}>
    <HelpTips/>
    <EditingProvider direction={direction}>
    <Navigation {...{library, summaries, view, collapsed}} activeId={active ? videoId : ''} showRecents={prefs.showRecents}
      onToggle={toggle} onNew={newVideo} onOpen={open} onLibrary={showLibrary} onStyles={showStyles}
      onInsights={() => navigate('insights')}
      onTeams={() => navigate('teams')} teamActive={!!teams.activity}
      onSettings={() => navigate('settings')} onCreateProject={() => setNameTarget({kind:'project'})} onRename={rename}/>
    {draft && <div className="cue-surface" hidden={view !== 'new'}>
      <NewVideo key={draftVersion} library={available} entry={draft} styles={styles} defaultStyleId={prefs.defaultStyleId} defaultFormat={prefs.defaultFormat}
        sendBrief={prefs.view === 'agent'} model={prefs.model} onModel={model => configure({model})} onCreated={created} onRefresh={refresh}/>
    </div>}
    <Suspense fallback={<div role="status" className="cue-page cue-panel cue-loading">Opening video…</div>}>
      {video && project && <div className="cue-surface" hidden={!active}>
        <VideoWorkspace {...{video, project, editor, prefs, active, configure, references,motionNavigation}}
          sourceTeam={sourceTeam && {name:sourceTeam.settings.name,open:()=>navigate('teams',video.id,()=>teams.select(sourceTeam.id))}}
          startBrief={briefVideo?.id === video.id && briefVideo.model === prefs.model} onBriefOpened={() => setBriefVideo(undefined)}
          setup={pendingMatch?.video === video.id ? pendingMatch.setup : undefined} onSetup={() => setPendingMatch(undefined)}
          onSaveStyle={style => setBook({styles:saveStyle(style)})} agent={active ? view === 'agent' : lastEdit === 'agent'}
          onLibrary={() => showLibrary(project.id)} onRename={() => rename('video', video.id)}
          onMode={mode => open(video.id,mode)} onStyles={showStyles} onIssue={setIssue} onRefresh={refresh}/>
      </div>}
    </Suspense>
    <Suspense fallback={<div role="status" className="cue-page cue-panel cue-loading">Opening…</div>}>
      {view === 'insights' && <CreatorInsights edits={navigationItems(available, summaries, videoId).videos} onOpen={open}/>}
      {view === 'teams' && <Teams state={teams} videos={library.videos} model={prefs.model} onOpen={id=>open(id,'timeline')}/>}
      {view === 'library' && <Library key={libraryFilter ?? ''} library={library} initialProjectId={libraryFilter}
        onNew={newVideo} onRefresh={refresh} onRecover={setRecovery} revision={revision} previewRevision={previewRevision}
        onManage={(project, recording) => setManagement({project, recording})}/>}
      {view === 'settings' && <Settings {...{prefs, theme, styles, collapsed}} onTheme={changeTheme}
        onChange={configure} onBack={() => navigate(back)} onToggle={toggle} onImport={() => setImporting(true)}
        onReplay={() => setTour('replay')}/>}
      {view === 'styles' && <Styles videos={library.videos} posters={stylePosters(available, summaries)}
        ref={styleNavigation} styles={styles} video={video} edit={snapshot?.edit} media={snapshot?.media}
        onBack={() => open(videoId,lastEdit)} onSave={style => setBook({styles: saveStyle(style)})}
        onNew={style => newVideo(project?.id, undefined, style)} onApply={applyStyle}/>}
      {recovery && <Recovery projectId={recovery.id} title={recovery.title} onClose={() => setRecovery(undefined)}
        onRefresh={refresh} onOpen={id => {setRecovery(undefined); navigate(prefs.view, id);}}/>}
      {management && <RecordingRemoval {...management} onClose={() => setManagement(undefined)}
        onFlush={saveBeforeRemoval} localBlocker={localRemovalBlocker} onRefresh={refreshRecordings}/>}
      {importing && <ImportProject onClose={() => {setImporting(false); reload();}} onImported={id => {
        setImporting(false);
        open(id);
        reload();
      }}/>}
    </Suspense>
    </EditingProvider>
    {welcome}
    {nameTarget && <ProjectDialog styles={styles} target={nameTarget} onSaved={nameSaved} onClose={() => setNameTarget(undefined)}/>}
    <ExportTray videos={available.videos} activeId={active ? videoId : ''} notifications={prefs.notifications} onOpen={open} onIssue={setIssue}/>
    {!issue && sharingFailed && <div className="cue-app-notice" role="alert">
      <span>Cue couldn’t confirm your sharing settings. Agent requests are paused.</span>
      <button className="cue-pill" onClick={() => syncSharing()}>Retry</button>
    </div>}
    {!issue && !sharingFailed && createdInBackground && <div className="cue-app-notice" role="status">
      <span>Created “{createdInBackground.title}”</span>
      <button className="cue-pill" onClick={() => open(createdInBackground.id)}>Open</button>
      <button className="cue-icon" onClick={() => setCreatedInBackground(undefined)} aria-label="Dismiss"><IconClose/></button>
    </div>}
    {issue && <div className="cue-app-notice" role="alert"><span>{issue}</span>
      <button className="cue-icon" onClick={() => setIssue('')} aria-label="Dismiss"><IconClose/></button></div>}
  </div>;
}
