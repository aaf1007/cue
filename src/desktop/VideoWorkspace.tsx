import type {MotionThread} from './MotionChat.tsx';
import {type MatchSetup} from '../../shared/referenceMatch.ts';
import {type DesktopStyle} from '../../shared/desktopStyle.ts';
import {EditStudio, type StudioTab} from './EditStudio.tsx';
import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {DesktopVideo, DesktopProject, DesktopMedia} from '../../shared/desktopLibrary.ts';
import {styleGuidance, styleNewItems} from '../../shared/desktopStyle.ts';
import {timelineFrames, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {onEvent} from '../api.ts';
import type {ChatHandle} from '../components/ChatPanel.tsx';
import {EditView, type EditorHandle} from '../components/EditView.tsx';
import {EditorBoundary} from '../components/EditorBoundary.tsx';
import {IconFolder} from '../components/homeIcons.tsx';
import {IconBack, IconChevron, IconTracks} from '../components/icons.tsx';
import {KeyboardGuide} from '../components/KeyboardGuide.tsx';
import {TopbarSlots} from '../components/slots.ts';
import {SideResizer} from '../components/WorkspaceChrome.tsx';
import {useWorkspaceState, workspaceClasses, WorkspaceContext} from '../workspace.ts';
import {assetIcon} from './PixelArt.tsx';
import {useEditing} from './EditingContext.tsx';
import {ShotStrip, type Storyboard} from './ShotStrip.tsx';
import {AgentChat, type AgentChatHandle} from './AgentChat.tsx';
import {desktopApi} from './api.ts';
import type {DesktopExportDefaults} from './exportOptions.ts';
import {MomentPicker} from './MomentPicker.tsx';
import type {Preferences} from './preferences.ts';
import {scopedSelection, selectedFootage, type FrameRange, type VideoRange} from './session.ts';
import {VideoMedia} from './VideoMedia.tsx';
import './workspace.css';

export type EditorSnapshot = {project: string; edit: EditDoc; media: MediaInfo[];
  savedRules?:readonly import('../../shared/sourcePrivacy.ts').SourceRule[]};
export type DesktopControls = {
  projectId: string; active: boolean; agent: boolean; exportOptions: DesktopExportDefaults;
  range?: FrameRange; muted: boolean; rate: number;
  setRange: (value?: FrameRange) => void;
  onPreview: (change: Partial<Preferences>) => void;
  onChange: () => void; onMedia: () => void; onTimeline: () => void; onChat: () => void;
  onStage?:(host:HTMLDivElement|null)=>void;
  storyboard?:(props:Storyboard)=>React.ReactNode;
  assetIcon: typeof assetIcon;
  onMotion?: (scene?:string)=>void;
  onRefresh: () => Promise<void>;
};
type Props = {
  video: DesktopVideo; project: DesktopProject; prefs: Preferences; active: boolean; agent: boolean;
  setup?:MatchSetup; onSetup:()=>void; onSaveStyle:(style:DesktopStyle)=>void;
  startBrief: boolean; onBriefOpened: () => void;
  sourceTeam?: {name:string; open:()=>void};
  motionNavigation?:MotionThread['navigation'];
  references?: Pick<DesktopVideo, 'id' | 'title'>[];
  editor: React.RefObject<EditorHandle | null>;
  configure: (change: Partial<Preferences>) => void;
  onMode: (view: 'agent'|'timeline') => void; onRefresh: () => Promise<void>; onIssue: (text: string) => void;
  onLibrary: () => void; onRename: () => void; onStyles: () => void;
};
type MotionSelection = {conversation?:boolean; scene?:string; message?:string};
type FootageAction = {motion?:MotionSelection; kind: 'find' | 'media' | StudioTab; setup?:MatchSetup; video: DesktopVideo; edit: EditDoc; media: DesktopMedia[]};
const ignoreContext = (): void => {}; // The desktop composer builds an explicit, consented request.

export function VideoWorkspace({video, project, editor, motionNavigation, active, agent, prefs, configure, onMode, references, setup, onSetup, onSaveStyle, startBrief, onBriefOpened,
  sourceTeam, onLibrary, onRename, onStyles, onIssue, onRefresh}: Props): React.ReactElement {
  const {book:director} = useEditing();
  const ws = useWorkspaceState();
  const chat = useRef<AgentChatHandle>(null);
  const fallback = useRef<EditorHandle | null>(null);
  const register = useCallback((value: EditorHandle | null): void => {editor.current = value;}, [editor]);
  const standIn = useCallback((value: EditorHandle | null): void => {fallback.current = value;}, []);
  const getEditor = useCallback(() => editor.current ?? fallback.current, [editor]);
  const [stage,setStage] = useState<HTMLDivElement|null>(null);
  const [status, setStatus] = useState<HTMLElement | null>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const places = useMemo(() => ({status, tools, actions}), [status, tools, actions]);
  const [busy, setBusy] = useState(false);
  const [keys, setKeys] = useState(false);
  const [revision, bump] = useState(0);
  const opening = useRef<MatchSetup | undefined>(undefined);
  const [range, mark] = useState<VideoRange>();
  const [footage, setFootage] = useState<FootageAction>();
  const request = useRef(0);
  const changed = useCallback((): void => { bump(value => value + 1); }, []);
  const onUnsaved = useCallback((): void => onIssue('A video has unsaved changes. Reopen it to review your draft.'), [onIssue]);
  const closed = useCallback((): void => {++request.current; setFootage(undefined);}, []);
  useLayoutEffect(() => {
    closed();
    setKeys(false);
    if (!active) editor.current?.assistant?.pause();
    return () => {++request.current;};
  }, [active, video.id, closed, editor]);
  useLayoutEffect(() => {
    mark(undefined);
    if (agent) ws.showChat();
    else if (sourceTeam) {
      ws.showVideo();
      ws.setTimelineOpen(true);
    }
  }, [video.id, !!sourceTeam]);
  useEffect(() => onEvent(event => {
    if (event.type === 'resync' || (event.type === 'protection' && event.project === project.id)) closed();
  }), [closed, project.id]);

  async function openFootage(kind: FootageAction['kind'], initial?:MatchSetup, motion?:MotionSelection): Promise<void> {
    const handle = editor.current;
    if (!handle?.assistant || handle.project !== video.id) return;
    const token = ++request.current;
    handle.assistant.pause();
    try {
      await handle.flush();
      const [rows, library] = await Promise.all([desktopApi.media(project.id), desktopApi.library()]);
      if (request.current !== token) return;
      const latest = library.videos.find(row => row.id === video.id && row.projectId === project.id);
      const current = handle.current();
      if (!current || !latest) throw new Error('Reopen this video to check the selected footage.');
      if (initial) onSetup();
      setFootage({kind, motion, setup:initial, edit:current.edit, video:latest, media:kind === 'find' ? selectedFootage(latest,rows) : rows});
    } catch (error) {
      if (request.current === token) onIssue(error instanceof Error ? error.message : 'Couldn’t load the recordings.');
    }
  }

  function switchView(): void {
    editor.current?.assistant?.pause();
    if (agent) {
      if (editor.current?.assistant?.selection()) ws.showItem({asked:true});
      else ws.showChat();
      ws.setTimelineOpen(true);
      onMode('timeline');
    } else {
      ws.showChat();
      onMode('agent');
    }
  }
  const edit = editor.current?.project === video.id ? editor.current.current()?.edit : undefined;
  useEffect(() => {
    if (!active || !edit || !setup || opening.current === setup) return;
    opening.current = setup;
    void openFootage(setup.motion ? 'Motion':'Match',setup,setup.motion ? {conversation:true} : undefined);
  },[active,edit,setup,onSetup]);
  useLayoutEffect(() => {
    // Undo can restore the exact same object. A picker invalidated by an edit must stay closed.
    if (footage?.kind === 'find' && footage.edit !== edit) closed();
  }, [footage, edit, closed]);
  const selected = scopedSelection(range, video.id, edit ? timelineFrames(edit) : 0);
  const workspace = agent && ws.side !== 'versions' && ws.side !== 'comments' ? 'side-chat' : workspaceClasses(ws);
  const showMedia = (): void => {void openFootage('media');};
  const find = (): void => {void openFootage('find');};
  const ask: ChatHandle['send'] = (message, options) => {
    ws.showChat();
    chat.current?.send(message, options);
  };
  const desktop: DesktopControls = {
    projectId: project.id, agent, active, rate:prefs.playbackRate, muted:prefs.muted, range:selected,
    exportOptions:{title: video.title, projectTitle: project.title, format:prefs.exportFormat, quality:prefs.quality, music:prefs.music},
    setRange:value => mark(value && {...value, videoId:video.id}), onPreview:configure, onChange:changed,
    onStage:setStage, assetIcon,
    storyboard:props=><ShotStrip {...props} project={video.id} locks={director.read(video.id).locks}
      onLock={busy || director.unreadable(video.id) ? undefined : id=>director.toggleLock(video.id,id)}/>,
    onMotion:scene => void openFootage('Motion',undefined,{scene}),
    onMedia:showMedia, onTimeline:() => onMode('timeline'), onChat:ws.showChat, onRefresh,
  };

  const inline = !!(agent && active && stage && footage?.kind==='Motion' && footage.motion?.conversation && footage.video.id===video.id);
  const studio = (thread?:MotionThread) => footage && footage.kind !== 'media' && footage.kind !== 'find' && active && footage.video.id === video.id &&
        <EditStudio thread={thread && {...thread,navigation:motionNavigation}} key={video.id} tab={footage.kind} initial={footage.setup} video={footage.video} edit={footage.edit}
          motion={footage.motion} model={prefs.model} allowFrames={prefs.allowFrames} rows={footage.media} cuts={references ?? []} handle={editor.current} onClose={closed} onSaveStyle={onSaveStyle}
          setRange={desktop.setRange} onReviewReference={setup=>{
            closed();
            mark(undefined);
            ws.showChat();
            chat.current?.reviewReference(setup);
          }}/>;
  return <WorkspaceContext.Provider value={ws}>
    <header className="cue-bar cue-video-bar">
      {sourceTeam && <button className="cue-icon" aria-label={'Back to '+sourceTeam.name}
        title={'Back to '+sourceTeam.name} onClick={sourceTeam.open}><IconBack/></button>}
      <div className="cue-path">
        <button onClick={onLibrary} title={project.title}><IconFolder />{project.title}</button>
        <span>/</span>
        <button onClick={onRename} title={video.title}><strong>{video.title}</strong><IconChevron size={15}/></button>
      </div>
      <div className="topbar-status" ref={setStatus}/>
      <div className="topbar-tools" ref={setTools}/>
      <button className="cue-pill studio-open" disabled={!edit || busy || inline} onClick={() => void openFootage('Match',setup)}
        title="Borrow a look or rhythm, animate a title, edit the script or design a cover">Studio</button>
      <div className="topbar-slot" ref={setActions}>
        {agent ? <button className="cue-pill cue-toggle-timeline" disabled={inline} aria-label="Show tracks" title="Open your saved cut to trim and reorder clips, edit captions and adjust sound" onClick={switchView}>
          <IconTracks size={18}/><span>Show tracks</span></button> :
          <button className="cue-pill cue-back-to-agent" aria-label="Back to Agent" title="Return to the storyboard, video player and chat" onClick={switchView}>
            <IconBack/><span>Back to Agent</span>
          </button>}
      </div>
    </header>
    <div className={'cue-page app on-edit cue-workspace ' + (agent ? 'cue-agent ' : 'cue-timeline ') + workspace}>
      <TopbarSlots.Provider value={places}>
        <main className="main">
          <EditorBoundary key={video.id} project={video.id} standIn={standIn} setContext={ignoreContext}>
            <EditView project={video.id} desktop={desktop} register={register} setContext={ignoreContext} ask={ask}
              assistantBusy={busy || inline} onUnsaved={onUnsaved} onRestored={changed} onKeys={() => setKeys(true)}/>
          </EditorBoundary>
        </main>
      </TopbarSlots.Provider>
      <AgentChat statusHost={status} stage={agent ? stage : null} muted={prefs.muted} renderMotion={inline ? studio : undefined}
        onMotion={message=>void openFootage('Motion',undefined,{message,conversation:true})} ref={chat} video={video} references={references} hidden={!active} getEditor={getEditor} onBusy={setBusy}
        startBrief={startBrief} onBriefOpened={onBriefOpened}
        model={prefs.model} onModel={model => configure({model})}
        onEnableSharing={choice => configure(choice === 'frames' ? {allowFrames:true} : {allowTranscript:true})}
        onManual={() => onMode('timeline')} onMedia={showMedia} onFind={find} onStyles={onStyles}
        range={selected} setRange={desktop.setRange} guidance={edit && styleGuidance(edit)} allowFrames={prefs.allowFrames}
        allowTranscript={prefs.allowTranscript} revision={revision}/>
      {!agent && <SideResizer/>}
      {!inline && studio()}
      {keys && <KeyboardGuide onClose={() => setKeys(false)}/>}
      {footage?.kind === 'media' && <VideoMedia video={footage.video} edit={footage.edit} rows={footage.media}
        onClose={closed} onSaved={async () => {
          await Promise.all([onRefresh(), editor.current?.refreshMedia?.()]);
        }}/>}
      {footage?.kind === 'find' && footage.video.id === video.id && footage.edit === edit &&
        <MomentPicker video={footage.video} edit={footage.edit} media={footage.media} onClose={closed}
          onApply={async (next, focus) => {
            const handle = editor.current;
            if (!handle?.assistant || handle.project !== video.id) throw new Error('Reopen the video before adding this moment.');
            const after = styleNewItems(footage.edit,next);
            director.check(video.id,footage.edit,after);
            await handle.assistant.apply(footage.edit,after);
            handle.assistant.focus(focus);
          }}/>}
    </div>
  </WorkspaceContext.Provider>;
}
