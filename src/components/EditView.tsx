import React, {lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Player, type PlayerRef} from '@remotion/player';
import {lookFor, placementOf} from '../../remotion/styles.ts';
import {hasLocks} from '../../shared/motionTimeline.ts';
import {resizeVideo} from '../../shared/resizeVideo.ts';
import {commentFrame, findComment, openComments} from '../../shared/comments.ts';
import {addSound, duplicateSound, findSound, removeSound, retimeSound, skippedFrames, soundSpan, type SoundFile} from '../../shared/sounds.ts';
import {exportAudio, exportedSoundtrack} from '../../shared/soundtrack.ts';
import {styleNewItems} from '../../shared/desktopStyle.ts';
import {AgentTransport, CutHeader, PreviewSpeed} from '../desktop/AgentTransport.tsx';
import {editorPrivacy} from '../desktop/editorPrivacy.ts';
import type {DesktopControls, EditorSnapshot} from '../desktop/VideoWorkspace.tsx';
import {lastFullFrame, settledFrame, type MotionSide} from '../../shared/motion.ts';
import {nearestCut, setTransition, transitionFrames} from '../../shared/transitions.ts';
import {cardOf, isLaid} from '../../shared/cards.ts';
import {addText, checkEdit, clipAtFrame, clipSpans, deleteClip, duplicateClip, duplicateText, laneSpan, partsOf, patchText, removeText, retimeText, secondsFor, splitClip, textName, textWindow} from '../../shared/texts.ts';
import {hasContent, clipFrames, totalFrames, type Clip, type EditDoc, type MediaInfo, type StyleName, type TextItem, type TextKind} from '../../shared/types.ts';
import {HttpError, api, cutUrls, onEvent} from '../api.ts';
import {usePicturesReady} from '../pictures.ts';
import {insertBatch, type BatchRequest} from '../batchEdit.ts';
import {contextLine} from '../context.ts';
import {EditorCanvas} from './EditorCanvas.tsx';
import {AssetPanel} from './AssetPanel.tsx';
import {IconBlur, IconExport, IconHistory, IconRedo, IconSaved, IconSaving, IconUndo, IconUnsaved} from './icons.tsx';
import {ShareMenu} from './ShareMenu.tsx';
import {ExportControls, type ExportQuestion} from './ExportControls.tsx';
import {FreehandDialog, type DrawingPatch, type DrawingSession} from './FreehandDialog.tsx';
import {FindText} from './FindText.tsx';
import {SoundAlert} from './SoundtrackPanel.tsx';
import {MatteNotice} from './Backdrop.tsx';
import {HiddenSaveProblem, SaveFailure, saveFailureReason} from './SaveFailure.tsx';
import {personSources} from '../../shared/behind.ts';
import {useMattes} from '../mattes.ts';
import {VersionHistory} from './VersionHistory.tsx';
import {NoticeSlot, TopbarSlots} from './slots.ts';
import type {FrameCut} from './FrameExport.tsx';
import {Inspector} from './Inspector.tsx';
import {copyMuted, forgetChangedMutes, forgetUnseen, noteVersion} from './muteMemory.ts';
import {shortRecordingWarning} from '../shortRecordings.ts';
import {mousePicker} from '../focusRelease.ts';
import {opensGuide, pressesControl} from '../keyboard.ts';
import {CanvasUIContext, type CanvasUI, type TextPart, type Typing} from './canvasUI.ts';
import {Timeline} from './Timeline.tsx';
import type {PlayUnder} from './VoiceRecorder.tsx';
import {refreshTimelineMedia, usePlayerMuted} from './TimelineMedia.tsx';
import {PlayTime, PreviewControls} from './Transport.tsx';
import {adjacentEdit} from '../navigation.ts';
import {canon, editChanges, newId} from '../util.ts';
import {maskExportQuestion, sharedFootage} from '../blurExport.ts';
import {focusFrame, type AgentTarget} from '../../shared/assistant.ts';
import {insertSource, InvalidSourceRange, type SourceRange} from '../mediaEdit.ts';
import {closedDraft, closing, dropRecovery, keepUnlessSaved, leftover, outgrowsKeepalive, readRecovery, savedDraft, stashClosed, stashRecovery, trackDraft, type Draft} from '../reloadRecovery.ts';
import {onStay} from '../startOver.ts';
import {keepSteps, stepsUseRecording, takeSteps} from '../undoMemory.ts';
import {useAssistantSelection} from './AgentActivity.tsx';
import type {AssistantEditor} from './ChatPanel.tsx';
import type {SourceRule} from '../../shared/sourcePrivacy.ts';
import {read, useWorkspace, write} from '../workspace.ts';
import {useSendFrames} from './SendFrames.tsx';
import {draftComment, draftRequest, saveDraft, type Spot} from '../commentDraft.ts';
import {CommentBox, usePictureClick} from './CommentBox.tsx';
import {at as clock, CommentPins, CommentsPanel, useCommenting} from './CommentsPanel.tsx';
import {CanvasZoom, FrameMenu, SafeGuides, SideTabs, Strip, type ClipTab, type TextTab} from './WorkspaceChrome.tsx';

// What the Inspector, the lane and the canvas act on.
export type Sel = AgentTarget | null;
// Every change goes through update(). Consecutive updates with the same group are one undo step
// (one drag, one typing session, one focused field); endGroup() closes the group.
export type Update = (fn: (e: EditDoc) => EditDoc, opts?: {group?: string}) => void;

const LISTS = {clip: 'clips', text: 'texts', sound: 'sounds'} as const;
const exists = (e: EditDoc, s: Sel) => !!s && !!e[LISTS[s.kind]]?.some((one) => one.id === s.id);

// What a failed preview shows. It reports the failure from its own first commit, the one in which the
// Player caught it: a Player that fails on its first draw does so before its ref (and so any listener)
// exists. Defined here, not inside EditView, so it mounts once per failure, not on every render.
const PlayerFailed: React.FC<{message: string; onShow: () => void}> = ({message, onShow}) => {
  useLayoutEffect(() => onShow(), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="player-failed" data-player-failed>
      The preview stopped: {message}. It comes back with the next change to the edit (fix edit.json, ask the assistant, or undo) or a rescan in Media.
    </div>
  );
};

// What the chat panel needs from the open editor: save now before a message goes out, and put a
// chat turn's "before" copy back as one undoable step.
const MaskCorrections = lazy(async () => ({default: (await import('../desktop/MaskCorrections.tsx')).MaskCorrections}));

export type EditorHandle = {
  assistant?: AssistantEditor;
  historyUses?: (src: string) => boolean;
  seek?: (frame:number) => void;
  frame?: () => number;
  snapshot?: () => EditorSnapshot | undefined;
  refreshMedia?: () => Promise<void>;
  project: string;
  flush: () => Promise<void>;
  // The doc on screen and the hash of the edit.json it was loaded or last saved as ('' when the project
  // has none); null while the editor can't show the project or is still loading it.
  current: () => {edit: EditDoc; base: string} | null;
  // Resolves once the copy is saved (or held by a drag or typing); throws, saying why, when it isn't.
  // base: the hash of the edit.json the undo was decided on. The stand-in writes over no other; the
  // live editor saves on its own hash, as always.
  restore: (doc: EditDoc, base: string) => Promise<void>;
  canLeave: () => boolean; // false (with a notice) while the "changed on disk" banner waits for an answer
  catchUp: () => Promise<void>; // apply a write to edit.json whose file event hasn't arrived (yet)
};

type Props = {
  project: string;
  desktop?: DesktopControls;
  setContext: (c: string) => void;
  ask: (message: string, options: {frames: boolean; firstCut?: boolean; fromPin?: boolean; pinClip?: string}) => void; // fromPin: about one point of the picture, from its comment box
  assistantBusy: boolean;
  register: (h: EditorHandle | null) => void;
  onUnsaved: (project: string) => void; // changes couldn't be saved as the editor closed (kept in `leftover`)
  onRestored: (project: string) => void; // the project's first load is on screen, with any such changes
  onKeys: () => void; // open the keyboard guide
};

// What the banner asks about: the disk version, or the one on screen. recovered: the one on screen is a cut
// that wasn't saved when the page was last left (reloadRecovery.ts).
type Banner = {text: string; recovered?: boolean};
const DISK_CHANGED: Banner = {text: 'edit.json changed on disk while you had unsaved changes.'};

// Changes of closed editors, unsaved or with their save still out (reloadRecovery.ts), live only in this page:
// reloading or closing it while one waits, the browser asks first. If it goes anyway, this tab's next load of
// their project can recover them. (Added before any editor's own listeners, so an open editor's cut of the same
// project, the later one, is kept over these.)
window.addEventListener('beforeunload', (ev) => {
  if (leftover.size || closing.size) ev.preventDefault();
});
window.addEventListener('pagehide', stashClosed);

// Projects whose editor threw (EditorBoundary adds one as it catches the throw, before the editor's
// cleanup runs): that editor's doc is neither saved nor kept as it closes, since it would only throw
// again each time the project opened.
export const editorFailed = new Set<string>();

// The editor's own successful saves, by project, across editors: the chat compares the count from
// before and after a turn to know whether the creator saved changes while Chat worked.
const saves = new Map<string, number>();
const [LAID_SECONDS, LAID_LEAST] = [3, 1]; // how long a new card or picture shows: to its shot's end when that is sooner
export const savesOf = (project: string) => saves.get(project) ?? 0;

// The line to type into: the one asked for if the text shows it, else the text's first line.
function linePart(t: TextItem, want: TextPart = 'text'): TextPart {
  // A popup always shows its title bar, message box and button (the bar and button have default
  // words; the message box shows even when empty).
  const has = (p: TextPart) => partsOf(t).includes(p) && (t.kind === 'popup' || !!t[p]);
  if (has(want)) return want;
  return partsOf(t).find(has) ?? 'text';
}

export const EditView: React.FC<Props> = ({project, desktop, setContext, ask, assistantBusy, register, onUnsaved, onRestored, onKeys}) => {
  const agent = !!desktop?.agent;
  const inDesktop = !!desktop;
  const desktopProject = desktop?.projectId;
  const desktopChange = desktop?.onChange;
  const topbar = useContext(TopbarSlots);
  const noticeSlot = useContext(NoticeSlot); // the app's notice heads the column of notices
  // What shows around the video (workspace.ts): the panels below are always all here, in the same order, and
  // styles.css shows or hides them, so nothing remounts one.
  const ws = useWorkspace();
  const {showItem, dropItem, closeVersions, showLibrary, showComments} = ws; // these stay the same functions
  const [clipTab, setClipTab] = useState<ClipTab>('video');
  const [textTab, setTextTab] = useState<TextTab>('text');
  const importVideos = useRef<(() => void) | null>(null);
  const revealAudio = useRef<(() => void) | null>(null);
  const showAudio = useCallback(() => {
    setClipTab('audio');
    showItem({asked: true});
    // Selecting a waveform can mount the clip's properties in place of a text's.
    requestAnimationFrame(() => revealAudio.current?.());
  }, [showItem]);
  const showFootage = useCallback(() => showLibrary('media'), [showLibrary]);
  const [guides, setGuides] = useState(() => read('studio.guides') === '1');
  const [zoom, setZoom] = useState(1); // the video on the stage: 1 fits it
  const commenting = useCommenting();
  const [drawing, setDrawing] = useState<DrawingSession>();
  const [finding, setFinding] = useState(false); // find and replace is open
  const onRestoredRef = useRef(onRestored);
  onRestoredRef.current = onRestored;
  const [edit, setEdit] = useState<EditDoc | null>(null);
  const [recordings, setMedia] = useState<MediaInfo[]>([]);
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const [savedRules, setRules] = useState<SourceRule[]>();
  const [correctingMasks, setCorrectingMasks] = useState(false);
  const privacy = useMemo(() => desktopProject && edit ? editorPrivacy(edit, recordings, savedRules) : null,
    [desktopProject, edit, recordings, savedRules]);
  const media = privacy?.media ?? recordings;
  const rules = useRef<SourceRule[]>([]);
  rules.current = privacy?.rules ?? [];
  const mediaRef = useRef(media);
  mediaRef.current = media;
  const mediaRequest = useRef(0);
  const showMedia = useCallback((response: {media: MediaInfo[]; unreadable?: string[]; sourceRules?: SourceRule[]}) => {
    // Finishing a playback proxy can refresh the same rules during a reference
    // import. Only new protections should invalidate a review on that refresh.
    setRules(current => canon(current) === canon(response.sourceRules) ? current : response.sourceRules);
    setMedia(response.media);
    setUnreadable(response.unreadable ?? []);
  }, []);
  const refreshMedia = useCallback(async (): Promise<void> => {
    const seq = ++mediaRequest.current;
    refreshTimelineMedia(project);
    const result = await api.project(project);
    if (!alive.current || seq !== mediaRequest.current) return;
    showMedia(result);
    setRescans(count => count + 1);
  }, [project, showMedia]);
  const mattes = useMattes(project, edit, media, useCallback((src: string, matte: string) => setMedia((now) => now.map((one) => (one.src === src ? {...one, matte} : one))), []));
  const [selection, setSelection] = useState<Sel>(null);
  useLayoutEffect(() => { desktopChange?.(); }, [desktopChange, edit, selection, savedRules]);
  // The shot whose cut (the one into it) was picked, on the timeline or in the transitions. Never along with a selection.
  const [cutId, setCutId] = useState<string | null>(null);
  // Something the creator picked: its properties take the right panel. What Chat picks leaves Chat in view.
  const pick = useCallback((s: Sel) => {
    setSelection(s);
    setCutId(null);
    if (s) showItem({text: s.kind === 'text'});
  }, [showItem]);
  useEffect(() => {
    if (selection) setCutId(null);
    else dropItem();
  }, [selection, dropItem]);
  useEffect(() => closeVersions, [closeVersions]);
  useAssistantSelection({project, edit, media, target: selection});
  const [frame, setFrame] = useState(0);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [toastWarn, setToastWarn] = useState(false); // a refusal or a heads-up: amber, not the green of "done"
  const [preparing, setPreparing] = useState(false); // preview copies are being made
  const [firstFrames, sendFrames] = useSendFrames();
  const [error, setError] = useState<string | null>(null);
  const player = useRef<PlayerRef | null>(null);
  const audioCtx = useRef<AudioContext | null>(null); // the Player's (EditorCanvas hands it over)
  const onAudioContext = useCallback((ac: AudioContext | null) => {
    audioCtx.current = ac;
  }, []);
  // A play waiting for the audio output to wake (togglePlay): its timer, which also tells this wait from a later
  // one. While it waits, the editor shows it as playing (the button reads Pause), so the press is answered at once.
  const playWait = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [waiting, setWaiting] = useState(false);
  const stopWaiting = useCallback(() => {
    if (playWait.current !== null) clearTimeout(playWait.current);
    playWait.current = null;
    setWaiting(false);
  }, []);
  useEffect(() => () => {
    if (playWait.current !== null) clearTimeout(playWait.current);
  }, []);
  // Pause, or call off a play still waiting (Space or the button again, typing, a click on the video).
  const pausePlayback = useCallback(() => {
    stopWaiting();
    player.current?.pause();
  }, [stopWaiting]);
  // Play once the Player's audio output runs. The Player holds its playhead until then, but the clip's video
  // starts at once, so a play that has to wake the output (the page's first click or key; about 0.45 s with
  // Bluetooth headphones) ran the video ahead of the playhead, past its out point. It never waits more than 2 s
  // (the button already reads Pause meanwhile).
  const togglePlay = useCallback(() => {
    const p = player.current;
    if (!p) return;
    if (p.isPlaying() || playWait.current !== null) return pausePlayback();
    const ac = audioCtx.current;
    if (!ac || ac.state === 'running' || p.isMuted()) return p.play();
    const go = () => {
      if (playWait.current !== timer) return; // called off, or this is an older wait's
      player.current?.play();
      stopWaiting();
    };
    const timer = setTimeout(go, 2000);
    playWait.current = timer;
    setWaiting(true);
    ac.resume().then(go, go);
  }, [pausePlayback, stopWaiting]);
  const [playerObj, setPlayerObj] = useState<PlayerRef | null>(null); // for effects that need the mounted Player
  const playerMuted = usePlayerMuted(playerObj);
  useLayoutEffect(() => {
    if (!playerObj || !desktopProject) return;
    if (desktop?.muted) playerObj.mute();
    else if (playerObj.isMuted()) playerObj.unmute();
  }, [desktopProject, desktop?.muted, playerObj]);
  useLayoutEffect(() => {
    if (privacy?.problem) {
      pausePlayback();
      setPlaying(false);
    }
  }, [privacy?.problem, pausePlayback]);
  // The preview failed (the Player caught a throw while drawing the composition, such as a blur box that
  // isn't a box; a clip whose file won't load is not one). The Player says what failed until it is
  // mounted afresh, which happens with the next change to the doc (the file fixed by hand or by Chat,
  // a clip deleted, an undo) or a rescan. Its overlay is gone meanwhile, so typing on the video is off.
  // playerFailedOn: the doc it failed on.
  const [playerKey, setPlayerKey] = useState(0);
  const [rescans, setRescans] = useState(0); // rescans of raw/ that have been answered
  const playerFailedOn = useRef<EditDoc | null | undefined>(undefined);
  const onPlayerError = useRef<() => void>(() => {});
  const [playing, setPlaying] = useState(false);
  const [typing, setTypingState] = useState<Typing | null>(null);
  const [flashIds, setFlashIds] = useState<ReadonlySet<string>>(() => new Set());
  // A stable callback ref: a new function each render would detach and reattach the Player every time.
  const playerRef = useCallback((r: PlayerRef | null) => {
    player.current = r;
    setPlayerObj(r);
  }, []);
  const savedHash = useRef('');
  const dirty = useRef(false);
  const [saveStatus, setSaveStatus] = useState<'Saved' | 'Saving…' | 'Unsaved'>('Saved');
  const [saveFailure, setSaveFailure] = useState<string | null>(null); // desktop: why the last save failed, until one works or the banner asks
  const [versionsOf, setVersionsOf] = useState<{edit: EditDoc; opened: number} | null>(null); // the cut the saved versions are compared with
  const [question, setQuestion] = useState<ExportQuestion | null>(null); // what an export waits for
  const asking = useRef<ExportQuestion | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const past = useRef<EditDoc[]>([]);
  const future = useRef<EditDoc[]>([]);
  const lastGroup = useRef<string | null>(null);
  const saving = useRef(false);
  const editRef = useRef<EditDoc | null>(null);
  editRef.current = edit;
  const selRef = useRef<Sel>(null);
  selRef.current = selection;
  const cutRef = useRef<string | null>(null);
  cutRef.current = cutId;
  const frameRef = useRef(0);
  frameRef.current = frame;
  const contextRef = useRef(''); // the [studio] line last sent to the chat
  // A drag saves on release. Typing also saves after an idle pause, without ending the undo group.
  // Both postpone incoming changes until the gesture ends.
  const gesture = useRef(false);
  const typingRef = useRef<Typing | null>(null);
  const conflict = useRef(false); // the "changed on disk" banner is up: nothing saves until it's answered
  const recoveredBase = useRef<string | null>(null); // what a recovered cut was based on, until it's saved or the disk version loads
  const pendingDisk = useRef(false); // edit.json changed on disk during a gesture
  const overlayBroken = useRef(false); // the canvas overlay threw: no typing box, so no typing
  // False once this editor has closed: a load or a disk check still on its way then changes nothing
  // (a kept change in `leftover` stays for the next open).
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const setTyping = useCallback((t: Typing | null) => {
    typingRef.current = t;
    setTypingState(t);
  }, []);

  // Each toast stays its full time: a timer clears only its own toast, not a later one (even with the same words).
  const toastSeq = useRef(0);
  const flash = useCallback((msg: string, ms = 2500, warn = false) => {
    const seq = ++toastSeq.current;
    setToast(msg);
    setToastWarn(warn);
    setTimeout(() => {
      if (toastSeq.current === seq) setToast(null);
    }, ms);
  }, []);

  // The texts, clips and sounds that differ between two versions flash on the canvas and the timeline for 2 s.
  const flashChanges = useCallback((a: EditDoc, b: EditDoc) => {
    const changed: ReadonlySet<string> = new Set(editChanges(a, b));
    setFlashIds(changed);
    setTimeout(() => setFlashIds((cur) => (cur === changed ? new Set() : cur)), 2000);
  }, []);

  const holding = () => gesture.current || !!typingRef.current || conflict.current;

  // Saves. One at a time: a save asked for while one is out waits for it, then goes out on the hash
  // it returned, so the editor's own saves never conflict with each other. Each is based on the
  // version last loaded or saved: if edit.json changed on disk since (Chat wrote it just now, before
  // the watcher said so), the server refuses, the banner asks, and nothing more is saved until it's
  // answered. "Keep mine" saves with force. Resolves true when the disk has what was on screen as the
  // save went out (or nothing needed saving).
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const inflight = useRef<EditDoc | null>(null); // the doc of the save that's out
  const saveCount = useRef(0); // saves sent, for catchUp
  const saveFailed = useRef(false); // the last save failed, other than by a conflict
  const missedHash = useRef<string | null>(null); // a file event that came while a save was out
  const conflictRef = useRef<() => void>(() => {});
  const onDiskRef = useRef<(hash: string) => unknown>(() => {});
  const save = useCallback(({force = false, checkpoint}: {force?: boolean; checkpoint?: EditDoc} = {}): Promise<boolean> => {
    clearTimeout(saveTimer.current);
    const run = async () => {
      const e = editRef.current;
      if (!e || (!force && (gesture.current || conflict.current))) return false;
      // A queued autosave may have waited behind another request. Only send the exact text that
      // was idle, and only while the file is still ours. The server also checks the base hash.
      if (!force && typingRef.current && (pendingDisk.current || checkpoint !== e)) return false;
      if (!force && !dirty.current) return true;
      saving.current = true;
      setSaveStatus('Saving…');
      inflight.current = e;
      saveCount.current++;
      try {
        const r = await api.saveEdit(project, e, force ? undefined : savedHash.current);
        // Without the hash the next save would go out on no version, which overwrites whatever is there.
        if (!r.hash) throw new Error('the save was not confirmed');
        savedHash.current = r.hash;
        recoveredBase.current = null;
        savedDraft({project, edit: e, hash: r.hash}, editRef);
        saves.set(project, savesOf(project) + 1);
        if (editRef.current === e) {
          dirty.current = false;
          setSaveStatus('Saved');
        }
        saveFailed.current = false;
        setSaveFailure(null);
        setError(null);
        return true;
      } catch (err: any) {
        setSaveStatus('Unsaved');
        if (err instanceof HttpError && err.status === 409) conflictRef.current();
        else {
          saveFailed.current = true;
          if (!inDesktop) setError(`Not saved: ${err.message}`);
          else if (!conflict.current) setSaveFailure(saveFailureReason(err)); // else the banner already asks
        }
        return false;
      } finally {
        saving.current = false;
        inflight.current = null;
        const h = missedHash.current;
        missedHash.current = null;
        if (h) onDiskRef.current(h);
      }
    };
    const p = chain.current.then(run, run);
    chain.current = p.catch(() => {});
    return p;
  }, [project, inDesktop]); // eslint-disable-line react-hooks/exhaustive-deps

  // Goes out on the last saved version like any other save, so a change on disk since then is asked about.
  const retrySave = (): void => {
    if (!saving.current) void save();
  };

  const scheduleSave = useCallback((ms = 500) => {
    dirty.current = true;
    if (editRef.current) trackDraft({project, edit: editRef.current, base: recoveredBase.current ?? savedHash.current}, editRef);
    setSaveStatus('Unsaved');
    clearTimeout(saveTimer.current);
    if (gesture.current || conflict.current || pendingDisk.current) return;
    const typing = typingRef.current;
    if (typing) {
      const checkpoint = editRef.current;
      const text = checkpoint?.texts.find(t => t.id === typing.id);
      // Let a temporarily empty line stay editable. Committing it may remove the entire text.
      if (checkpoint && text?.[typing.part]?.trim()) {
        saveTimer.current = setTimeout(() => void save({checkpoint}), 1200);
      }
      return;
    }
    saveTimer.current = setTimeout(() => void save(), ms);
  }, [save]); // eslint-disable-line react-hooks/exhaustive-deps

  // edit.json changed on disk while there were unsaved changes (or a cut was recovered): stop saving and ask.
  const raiseConflict = useCallback((ask: Banner = DISK_CHANGED): void => {
    conflict.current = true;
    clearTimeout(saveTimer.current);
    setSaveFailure(null); // the choice comes first: a retry can't go out until it's made
    setBanner(ask);
  }, []);
  conflictRef.current = raiseConflict;

  // Load edit.json. quiet: a reload from disk (Chat's write, "Load disk version"), which is one
  // undoable step and flashes what changed. If a drag or typing began while the request was out, the
  // disk version waits until it ends, as a file event would. If the doc changed meanwhile (a nudge, a
  // keystroke), it isn't replaced: the banner asks. Of overlapping loads, only the latest applies, and
  // "Keep mine" drops one still on its way (its answer would put the disk version on screen over yours).
  // Resolves true when it put the file on screen.
  const loadSeq = useRef(0);
  const load = useCallback(async (quiet = false): Promise<boolean> => {
    const seq = ++loadSeq.current;
    const scan = ++mediaRequest.current;
    const before = editRef.current;
    const d = await api.project(project);
    if (!alive.current || seq !== loadSeq.current) return false;
    if (quiet && before && (gesture.current || typingRef.current)) {
      pendingDisk.current = true;
      return false;
    }
    if (editRef.current !== before) {
      raiseConflict();
      return false;
    }
    // Changes kept from leaving come back with the project's first load (one kept while it was already
    // open again waits for the next time it opens, as the notice says).
    const left = before ? undefined : leftover.get(project);
    if (left) leftover.delete(project);
    const recovered = left?.recovered ? left : before || left ? null : readRecovery(project, d.edit);
    const doc = left?.edit ?? recovered?.edit ?? d.edit;
    if (quiet && before) {
      past.current.push(before);
      if (past.current.length > 200) past.current.shift();
      future.current = [];
    }
    const steps = before ? null : takeSteps(project, doc);
    if (steps) [past.current, future.current] = [steps.past, steps.future];
    savedHash.current = d.hash;
    recoveredBase.current = recovered?.base ?? null;
    if (before) dropRecovery(project); // the disk version was chosen, or nothing was unsaved
    dirty.current = false;
    setSaveStatus(left || recovered ? 'Unsaved' : 'Saved');
    conflict.current = false;
    lastGroup.current = null;
    clearTimeout(saveTimer.current);
    editRef.current = doc;
    const retained = recovered ?? left;
    if (retained) trackDraft({project, edit: doc, base: retained.base}, editRef);
    setEdit(doc);
    if (scan === mediaRequest.current) showMedia(d);
    setBanner(null);
    setSaveFailure(null);
    setError(null);
    setSelection((s) => (exists(doc, s) ? s : null));
    if (quiet && before) flashChanges(before, doc);
    if (quiet && before) forgetChangedMutes(project, before, doc); // Chat's mutes aren't the track speaker's to undo
    if (!quiet) forgetUnseen(project, doc); // nor are ones made while the editor was closed
    if (!before) onRestoredRef.current(project); // back on screen, or on disk after all
    if (recovered) {
      // Never saved unasked, even when the file is still the one it was based on.
      dirty.current = true;
      // If the file changed, that may have been this cut's own save, with another write after it.
      raiseConflict({recovered: true, text: d.hash === recovered.base
        ? 'Recovered changes that were not saved when you left this page. edit.json has not changed since.'
        : 'Recovered changes that may not have been saved when you left this page. edit.json changed on disk since.'});
    } else if (left) {
      flash('Your changes from when you last left this project were not saved then: they are back on screen.', 6000);
      if (d.hash === left.base) scheduleSave();
      else {
        dirty.current = true;
        raiseConflict();
      }
    } else if (d.warnings?.length) flash(`Studio fixed edit.json as it read it (saved with your next change): ${d.warnings.join('; ')}`, 6000, true);
    else if (quiet) flash('Cut updated on disk');
    return true;
  }, [project, flash, flashChanges, scheduleSave, raiseConflict]);

  useEffect(() => {
    load().catch((e) => setError(String(e.message || e)));
  }, [load]);

  // Chat's write (or any outside change) loads as one undoable step. Once it has, the disk is asked
  // again: the server read the file before it answered, and a later write whose file event came while
  // the banner asked (or a drag or typing held it) was only noted then. Unasked, it would never load: the
  // older version would stay on screen over it, with no banner. `loading`: the latest reload, its
  // check included, for catchUp.
  const checkDiskRef = useRef<() => Promise<void>>(async () => {});
  const loading = useRef<Promise<unknown>>(Promise.resolve());
  const reloadFromDisk = useCallback(() => {
    const p = load(true)
      .then((applied) => (applied ? checkDiskRef.current() : undefined))
      .catch((e) => setError(`Could not load the disk version: ${e.message || e}`));
    loading.current = p;
    return p;
  }, [load]);

  // Is edit.json on disk still the version last loaded or saved? If not, it's an outside write: during
  // a gesture it waits; with unsaved changes the banner asks; otherwise it loads. A save that goes out
  // while this asks is checked by the server instead (an outside write before it gets a 409). Only the
  // hash is asked for; a file the server can't read shows its error when the reload asks for the doc.
  const checkDisk = useCallback(async () => {
    const sent = saveCount.current;
    const d = await api.projectHash(project).catch(() => null);
    if (!alive.current || !d || d.hash === savedHash.current || saving.current || sent !== saveCount.current) return;
    if (gesture.current || typingRef.current) pendingDisk.current = true; // after the gesture
    else if (dirty.current) raiseConflict();
    else await reloadFromDisk();
  }, [project, raiseConflict, reloadFromDisk]);
  checkDiskRef.current = checkDisk;

  // A file event: edit.json is now at `hash`. The editor's own save has the hash it returned. Any other
  // hash is checked against the disk, not taken as an outside write: the watcher reads the file 150 ms
  // after it changes, so one save's event can arrive after the next save, with the older hash. While a
  // save is out, its answer decides first and the event is checked after it.
  const onDisk = useCallback((hash: string): Promise<unknown> | void => {
    if (hash === savedHash.current) return;
    if (saving.current) {
      missedHash.current = hash;
      return;
    }
    return checkDisk();
  }, [checkDisk]);
  onDiskRef.current = onDisk;

  // Catch up with edit.json on disk when its file event may be missed or still on its way: at the end
  // of a chat turn (before its "Undo this turn" row shows), and when the event stream reconnects. A
  // reload still on its way ("Load disk version" too) is waited for first: the latest one, with the
  // check after it.
  const catchUp = useCallback(async () => {
    await chain.current;
    for (let l = loading.current; ; l = loading.current) {
      await l;
      if (l === loading.current) break;
    }
    await checkDisk();
  }, [checkDisk]);

  // A drag or a typing session ended: save it now, unless the file changed on disk meanwhile.
  const endGesture = useCallback(() => {
    if (gesture.current || typingRef.current) return;
    if (pendingDisk.current) {
      pendingDisk.current = false;
      if (dirty.current) raiseConflict();
      else void reloadFromDisk();
      return;
    }
    if (dirty.current && !conflict.current) void save();
  }, [save, raiseConflict, reloadFromDisk]);

  const onGesture = useCallback((on: boolean) => {
    gesture.current = on;
    if (!on) endGesture();
  }, [endGesture]);

  // All edits go through here: history (grouped), then autosave.
  const update: Update = useCallback((fn, opts = {}) => {
    const cur = editRef.current;
    if (!cur) return;
    const next = fn(cur);
    if (next === cur) return;
    const group = opts.group ?? null;
    if (!group || group !== lastGroup.current) {
      past.current.push(cur);
      if (past.current.length > 200) past.current.shift();
      future.current = [];
    }
    lastGroup.current = group;
    editRef.current = next;
    setEdit(next);
    scheduleSave();
  }, [scheduleSave]);

  const endGroup = useCallback(() => {
    lastGroup.current = null;
  }, []);

  const step = useCallback((from: React.RefObject<EditDoc[]>, to: React.RefObject<EditDoc[]>) => {
    const doc = from.current.pop();
    if (!doc || !editRef.current) return;
    to.current.push(editRef.current);
    lastGroup.current = null;
    editRef.current = doc;
    setEdit(doc);
    setSelection((s) => (exists(doc, s) ? s : null));
    scheduleSave(300);
  }, [scheduleSave]);
  const undo = useCallback(() => step(past, future), [step]);
  const redo = useCallback(() => step(future, past), [step]);

  // Live updates from disk and proxy creation.
  useEffect(() => onEvent((ev) => {
    if (ev.type === 'file' && ev.path === `${project}/edit.json`) void onDisk(ev.hash);
    if (ev.type === 'resync') void catchUp();
    if (desktopProject && (ev.type === 'resync' || (ev.type === 'protection' && ev.project === desktopProject))) {
      pausePlayback();
      setRules(undefined);
      void refreshMedia().catch(e => setError(e.message));
    }
    if (ev.type === 'proxy' && (ev.project === project || ev.project === desktopProject)) {
      const failed = ev.msg.startsWith('error:');
      if (failed) flash('Preview preparation failed. ' + ev.msg.slice(6).trim(), 6000, true);
      setPreparing(!failed && ev.msg !== 'proxies ready');
      if (ev.msg === 'proxies ready' || ev.msg.startsWith('proxy')) {
        void refreshMedia().catch(e => setError(e.message));
      }
    }
  }), [project, onDisk, catchUp, flash, desktopProject, refreshMedia, pausePlayback]);

  // A part that plays once (playPart): the frame it plays up to, and the one it then goes back to.
  const playOnce = useRef<{to: number; back: number} | null>(null);
  useEffect(() => {
    if (!playing) playOnce.current = null; // paused on the way
  }, [playing]);

  // Track the playhead and whether it plays.
  useEffect(() => {
    const p = playerObj;
    if (!p) return;
    const playedOnce = () => {
      const once = playOnce.current;
      if (!once) return;
      playOnce.current = null;
      p.pause();
      p.seekTo(once.back);
    };
    const fn = ({detail: {frame: at}}: {detail: {frame: number}}) => {
      setFrame(at);
      if (playOnce.current && at >= playOnce.current.to) playedOnce();
    };
    const on = () => setPlaying(true);
    const off = () => setPlaying(false);
    const ended = () => {
      off();
      playedOnce(); // slow playback can skip its last frame
    };
    p.addEventListener('frameupdate', fn);
    p.addEventListener('seeked', fn);
    p.addEventListener('play', on);
    p.addEventListener('pause', off);
    p.addEventListener('ended', ended);
    setPlaying(p.isPlaying());
    // A Player mounted afresh (the preview came back after failing) starts at 0: put it where you were.
    const e = editRef.current;
    const at = e ? Math.max(0, Math.min(totalFrames(e) - 1, frameRef.current)) : 0;
    if (p.getCurrentFrame() !== at) p.seekTo(at);
    return () => {
      p.removeEventListener('frameupdate', fn);
      p.removeEventListener('seeked', fn);
      p.removeEventListener('play', on);
      p.removeEventListener('pause', off);
      p.removeEventListener('ended', ended);
    };
  }, [playerObj]);

  // A failed Player comes back, mounted afresh, with the next change to the doc or a rescan.
  const revivePlayer = useCallback((): void => {
    if (playerFailedOn.current === undefined) return;
    playerFailedOn.current = undefined;
    overlayBroken.current = false;
    setPlayerKey((k) => k + 1);
  }, []);
  // A rescan also reloads a video that is still in error: its file can come back exactly as it was (a drive
  // reconnected), which leaves its URL the same. A replaced file has a new URL, and a working video is left alone.
  useEffect(() => {
    if (!rescans) return;
    revivePlayer();
    for (const video of player.current?.getContainerNode()?.querySelectorAll('video') ?? []) {
      if (!video.error) continue;
      const at = video.currentTime;
      video.load();
      video.currentTime = at;
    }
  }, [rescans, revivePlayer]);
  useEffect(() => {
    if (edit !== playerFailedOn.current) revivePlayer();
  }, [edit, revivePlayer]);

  const mediaBySrc = useMemo(() => Object.fromEntries(media.map((m) => [m.src, m])), [media]);
  const urls = useMemo(() => (edit ? cutUrls(project, edit, media) : {}), [edit, media, project]);
  // Same object until the edit, the media or the typed-into line changes: a new selection or a new
  // playhead position re-renders the editor, not the video.
  const hideText = useMemo(() => (typing ? {id: typing.id, part: typing.part} : null), [typing]);
  const inputProps = useMemo(() => (edit ? {edit, urls, hideText, paused: !playing} : null), [edit, urls, hideText, playing]);
  usePicturesReady(urls);

  const seekTo = useCallback((f: number) => {
    const e = editRef.current;
    if (!e) return;
    if (playOnce.current) pausePlayback(); // the creator went elsewhere: a part that plays once doesn't play on from there
    playOnce.current = null;
    player.current?.seekTo(Math.max(0, Math.min(totalFrames(e) - 1, f)));
  }, [pausePlayback]);

  const selectOnTimeline = useCallback((s: Sel) => {
    pick(s);
    if (s?.kind === 'clip' && edit) seekTo(focusFrame(edit, s) ?? 0);
  }, [edit, pick, seekTo]);

  const openDrawing = useCallback((item?: TextItem, range?: {from: number; to: number}) => {
    const doc = editRef.current;
    if (!doc || !hasContent(doc) || !player.current) return flash('Add a clip or graphic before drawing.', 2500, true);
    pausePlayback();
    const now = player.current.getCurrentFrame();
    const total = totalFrames(doc);
    const span = item && textWindow(doc, item);
    if (item && (!span || span.from >= total)) return flash('Show the drawing in the cut before editing it.', 2500, true);
    const from = span?.from ?? range?.from ?? Math.min(now, total - 1);
    const at = clipAtFrame(doc, from);
    const remaining = at ? at.len - at.offset : total - from;
    const len = span?.len ?? (range ? range.to - from : Math.min(remaining, Math.round(LAID_SECONDS * doc.fps)));
    const frame = now >= from && now < from + len ? now : from;
    setDrawing({edit: doc, item, frame, from, len});
  }, [flash, pausePlayback]);

  // Typing on the canvas: the text must be on screen, settled (past its pop), with the video paused.
  const startTyping = useCallback((id: string, part?: TextPart, selectAll = false) => {
    const e = editRef.current;
    const t = e?.texts.find((x) => x.id === id);
    if (!e || !t) return;
    pick({kind: 'text', id});
    if (t.kind === 'drawing') return openDrawing(t);
    // A list is written a line at a time in its properties, and what has no words there isn't typed into at all.
    if (isLaid(t) && (cardOf(t).list ? part !== 'sub' : !partsOf(t).length)) {
      setTextTab('text');
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.inspector [data-field="text"]')?.focus());
      return;
    }
    if (!player.current) return flash('Add a clip first: typing happens on the video.', 2500, true);
    if (overlayBroken.current) return flash(playerFailedOn.current !== undefined ? 'Typing on the video is off while the preview is stopped: edit this text in the panel.' : 'Typing on the video is off (the overlay failed): edit this text in the panel, or reload the page.', 4000, true);
    pausePlayback();
    const w = textWindow(e, t);
    if (!w || w.from >= totalFrames(e)) return flash('This text is not on screen (hidden, after the end, or no time left): edit it in the panel.', 2500, true);
    const f = frameRef.current;
    if (f < w.from || f >= w.from + w.len) seekTo(w.from + settledFrame(t, w.len, e.fps));
    clearTimeout(saveTimer.current); // T's selected placeholder must not autosave before the first input
    setTyping({id, part: linePart(t, part), selectAll});
  }, [pick, seekTo, flash, setTyping, pausePlayback, openDrawing]);

  // Typing committed: an empty text is deleted (in the same undo step), then the held save goes out. A
  // popup is never empty (its title bar and button show, with their default words when unset), so
  // typing never takes its window away: Delete or the panel does.
  const finishTyping = useCallback(() => {
    const ty = typingRef.current;
    if (!ty) return;
    const t = editRef.current?.texts.find((x) => x.id === ty.id);
    if (t && textName(t) === '(empty)') {
      update((e) => removeText(e, ty.id), {group: `type:${ty.id}`});
      setSelection(null);
    }
    endGroup();
    setTyping(null);
    endGesture();
  }, [update, endGroup, endGesture, setTyping]);

  const canvasUI: CanvasUI = useMemo(() => ({
    active: true,
    selection,
    playing: playing || waiting, // a play waiting for the audio counts: a click on the video calls it off
    typing,
    onSelect: pick,
    update,
    endGroup,
    pause: pausePlayback,
    onType: startTyping,
    finishTyping,
    onGesture,
    flash: flashIds,
    overlayFailed: () => {
      overlayBroken.current = true;
      if (typingRef.current) finishTyping();
    },
    onAudioContext,
  }), [selection, playing, waiting, typing, pick, update, endGroup, pausePlayback, startTyping, finishTyping, onGesture, flashIds, onAudioContext]);
  // Typing ends first: an empty text it deletes is then part of the doc the preview failed on, so the
  // deletion doesn't mount a fresh preview (which would fail again on the same frame).
  onPlayerError.current = () => {
    canvasUI.overlayFailed();
    playerFailedOn.current = editRef.current;
  };

  // Before a chat message goes out: wait for a save in flight, then save what's pending, so the
  // server's "before this turn" copy is what's on screen. Held changes (a drag, typing, the disk
  // conflict banner) stay held.
  const flush = useCallback(async () => {
    if (editRef.current && !(await save()) && !conflict.current) {
      throw new Error('Finish the current edit and save the cut before sending.');
    }
  }, [save]);

  const saveForCorrection = useCallback(async (): Promise<string> => {
    const current = editRef.current;
    if (!current || conflict.current || !await save() || dirty.current || !alive.current || editRef.current !== current) {
      throw new Error('Finish editing and save the cut before reviewing privacy masks.');
    }
    return savedHash.current;
  }, [save]);

  // "Undo this turn": the doc from before a chat turn, as one undoable step, saved before the chat
  // marks the turn undone.
  const restore = useCallback(async (doc: EditDoc) => {
    const cur = editRef.current;
    if (!cur) throw new Error('the editor is still loading this project: try again in a moment');
    if (conflict.current) throw new Error('first choose in the editor: load the disk version, or keep yours');
    endGroup();
    update(() => doc);
    endGroup();
    setSelection((s) => (exists(doc, s) ? s : null));
    flashChanges(cur, doc);
    if (!holding() && !(await save())) throw new Error('the copy from before the turn could not be saved');
    flash('Turn undone (⌘Z brings it back)');
  }, [update, endGroup, flashChanges, flash, save]); // eslint-disable-line react-hooks/exhaustive-deps

  // Switching project or tab while the banner waits would drop one of the two versions: ask first.
  const canLeave = useCallback(() => {
    if (!conflict.current) return true;
    flash('First choose: load the disk version, or keep yours.', 4000, true);
    return false;
  }, [flash]);

  // Resolve the target against the current cut. A previous reply can refer
  // to an item that has since moved or been removed.
  const focusItem = useCallback((target: AgentTarget) => {
    const doc = editRef.current;
    const at = doc && focusFrame(doc, target);
    if (at == null) return flash('This item is no longer in the cut.', 2500, true);
    pausePlayback();
    setSelection(target);
    seekTo(at);
  }, [flash, pausePlayback, seekTo]);

  // Restoring a version and applying a suggestion both replace the cut in one undo step.
  // The server rechecks the hash on PUT even if a writer beats the file watcher.
  const applyReviewed = useCallback<AssistantEditor['apply']>(async (before, after, expected, signal) => {
    const {hash} = await api.projectHash(project);
    signal?.throwIfAborted();
    if (!alive.current) throw new Error('The project closed before the change could be applied.');
    if (expected !== undefined && canon(selRef.current) !== canon(expected)) throw new Error('Your selection changed. Review this suggestion first.');
    if (holding() || dirty.current || saving.current || pendingDisk.current ||
        savedHash.current !== hash || canon(editRef.current) !== canon(before)) {
      throw new Error('The cut changed during review. Your edits are safe. Start a new review from the latest cut.');
    }
    pausePlayback();
    endGroup();
    forgetChangedMutes(project, before, after);
    update(() => after);
    setSelection(s => exists(after, s) ? s : null);
    flashChanges(before, after);
    if (!(await save())) throw new Error('The edit is on screen but could not be saved. Check the editor before continuing.');
  }, [project, pausePlayback, endGroup, update, flashChanges, save]);

  const assistant = useMemo<AssistantEditor>(() => ({
    sourceRules: () => rules.current,
    selection: () => selRef.current,
    deselect: () => setSelection(null),
    importVideos: () => {
      showLibrary('media');
      importVideos.current?.();
    },
    pause: pausePlayback,
    focus: focusItem,
    apply: applyReviewed,
  }), [pausePlayback, focusItem, applyReviewed, showLibrary]);

  useEffect(() => {
    register({project, assistant, flush, seek:seekTo, frame:() => frameRef.current, current: () => (editRef.current ? {edit: editRef.current, base: savedHash.current} : null),
      historyUses: src => stepsUseRecording({past:past.current, future:future.current}, src),
      snapshot: () => editRef.current ? {project, edit:editRef.current, media:mediaRef.current, savedRules} : undefined,
      refreshMedia, restore, canLeave, catchUp});
    return () => register(null);
  }, [register, project, assistant, flush, seekTo, savedRules, restore, canLeave, catchUp, refreshMedia]);

  // Leaving this project. Closing the editor (another project, Home): what's still waiting
  // for the autosave goes out after any save in flight, on the hash it returns; if it can't be saved
  // (edit.json changed on disk just then, or no answer), it's kept in `leftover` and the app says so.
  // Reloading or closing the page: no time to wait, so it goes out now, with keepalive so the request
  // outlives the page. The browser asks first when that can't work: while the banner waits for an
  // answer, while an outside write waits for a drag or typing to end, while an older save is still out,
  // after a save failed, or when the cut is too large for keepalive. A large cut's usual save then starts
  // at once, so it may be done before the page goes. Asked or not, the cut is also kept in this tab as the
  // page goes (best effort), and the project's next load here offers it if the disk doesn't have it.
  const onUnsavedRef = useRef(onUnsaved);
  onUnsavedRef.current = onUnsaved;
  useEffect(() => {
    const draftOf = (e: EditDoc): Draft => ({edit: e, base: recoveredBase.current ?? savedHash.current, recovered: recoveredBase.current !== null});
    // A save sent now may not get through: the last one failed, or an older one is still out (this editor's,
    // or that of the one open on this project before it).
    const atRisk = (e: EditDoc): boolean => saveFailed.current || closing.has(project) || (saving.current && e !== inflight.current);
    const onHide = (): void => {
      const e = editRef.current;
      clearTimeout(saveTimer.current);
      if (!e) return;
      // Kept whatever its size, even with its save out: leaving may cut that short, the one sent below may fail,
      // and this page won't know. The next load checks what the disk has, and asks only if it differs.
      if (dirty.current) stashRecovery({project, base: draftOf(e).base, edit: e, older: closedDraft(project)});
      keepSteps(project, e, {past: past.current, future: future.current}); // second: the unsaved cut goes first for room
      if (!dirty.current || outgrowsKeepalive(e) || conflict.current || inflight.current === e) return;
      api.saveEdit(project, e, savedHash.current, true).catch(() => {});
    };
    const onBeforeUnload = (ev: BeforeUnloadEvent): void => {
      const e = editRef.current;
      if (!dirty.current || !e) return;
      const large = outgrowsKeepalive(e);
      // pendingDisk: an outside write is waiting for a drag or typing to end, so a save now would be
      // refused (it goes out on the version before that write).
      // Closing the desktop window can also stop the server before a keepalive save reaches it.
      if (document.documentElement.dataset.desktop || large || conflict.current || pendingDisk.current || atRisk(e)) {
        ev.preventDefault();
      }
      if (large && !holding() && e !== inflight.current) void save();
    };
    window.addEventListener('pagehide', onHide);
    const stopStays = onStay(() => {
      if (dirty.current) scheduleSave();
    });
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('pagehide', onHide);
      stopStays();
      window.removeEventListener('beforeunload', onBeforeUnload);
      gesture.current = false; // nothing is held once the editor is gone
      typingRef.current = null;
      clearTimeout(saveTimer.current);
      if (editorFailed.has(project)) return dropRecovery(project); // closed by a throw: see editorFailed
      const e = editRef.current;
      if (!dirty.current || !e) return;
      void keepUnlessSaved(project, () => draftOf(e), conflict.current ? undefined : save()).then((kept) => {
        if (kept) onUnsavedRef.current(project);
      });
    };
  }, [project]); // eslint-disable-line react-hooks/exhaustive-deps

  // Each version of the edit on screen keeps the track speaker's memory as it was (muteMemory.ts).
  useEffect(() => {
    if (edit) noteVersion(project, edit);
  }, [edit, project]);

  // Tell the chat what we're looking at.
  useEffect(() => {
    if (!edit) return;
    contextRef.current = contextLine(edit, project, frame, selection);
    setContext(contextRef.current);
  }, [edit, frame, selection, project, setContext]);

  // A project with no clips yet opens on its footage (once per opening).
  const opened = useRef(false);
  useEffect(() => {
    if (!edit || opened.current) return;
    opened.current = true;
    if (!hasContent(edit)) showLibrary('media');
  }, [edit, showLibrary]);

  useEffect(() => write('studio.guides', guides ? '1' : '0'), [guides]);

  const splitAtPlayhead = useCallback(() => {
    const e = editRef.current;
    if (!e) return;
    const at = clipAtFrame(e, frameRef.current);
    if (!at || at.offset < 2) return;
    const id = newId('c');
    copyMuted(project, e, at.clip.id, id);
    update((ed) => splitClip(ed, at.clip.id, at.offset, id, () => newId('t')));
    setSelection({kind: 'clip', id});
  }, [update, project]);

  // A clip goes with its texts and sounds (one undo step); a text or a sound goes alone.
  const deleteSelected = useCallback(() => {
    const s = selRef.current;
    const cut = cutRef.current;
    if (!s && cut) update((e) => setTransition(e, undefined, cut));
    if (!s) return;
    if (s.kind === 'clip' && editRef.current?.scenes?.some(scene => scene.clip === s.id && hasLocks(scene))) {
      flash('Unlock the attached graphics in Motion before deleting this clip.', 4500, true);
      return;
    }
    const remove = {clip: deleteClip, text: removeText, sound: removeSound}[s.kind];
    update((e) => remove(e, s.id));
    setSelection(null);
  }, [update, flash]);

  const duplicateSelected = useCallback(() => {
    const s = selRef.current;
    if (!s) return;
    const id = newId(s.kind[0]);
    if (s.kind === 'clip' && editRef.current) copyMuted(project, editRef.current, s.id, id);
    const copy = {clip: (e: EditDoc) => duplicateClip(e, s.id, id, () => newId('t')), text: (e: EditDoc) => duplicateText(e, s.id, id), sound: (e: EditDoc) => duplicateSound(e, s.id, id)}[s.kind];
    update(copy);
    setSelection({kind: s.kind, id});
  }, [update, project]);

  // The T button: a 2 s caption at the playhead, stuck to the clip there, with typing open. The add
  // and the typing are one undo step.
  const addCaptionAtPlayhead = useCallback(() => {
    const e = editRef.current;
    if (!e || !hasContent(e)) return;
    const id = newId('t');
    update(ed => styleNewItems(ed, addText(ed, 'caption', id, {
      at: Math.min(frameRef.current, totalFrames(ed) - 1),
    })), {group: `type:${id}`});
    startTyping(id, 'text', true);
  }, [update, startTyping]);

  const addTextTo = useCallback((kind: TextKind, clipId?: string) => {
    const e = editRef.current;
    if (!e) return;
    // The opening title and the end card are "title" and "end"; a clip's own title or popup is
    // "<clip>.title" or "<clip>.popup" (as the migration names them), while those ids are free.
    const want = clipId ? `${clipId}.${kind}` : kind;
    const fixed = (clipId ? kind === 'title' || kind === 'popup' : kind === 'title' || kind === 'end') && !e.texts.some((t) => t.id === want) ? want : null;
    const id = fixed ?? newId('t');
    update(ed => styleNewItems(ed, addText(ed, kind, id, {clip: clipId})));
    pick({kind: 'text', id});
  }, [update, pick]);

  // From the library: a card or a picture at the playhead, stuck to the clip there.
  // The playhead goes on to where it can be seen, and another one added from there starts where this one did.
  const laidAt = useRef({start: 0, rest: -1});
  const addLaidHere = useCallback(({kind, ...words}: Partial<TextItem> & Pick<TextItem, 'kind'>) => {
    if (!editRef.current || !hasContent(editRef.current)) return;
    const id = newId('t');
    const start = frameRef.current === laidAt.current.rest ? laidAt.current.start : frameRef.current;
    update((e) => {
      const at = Math.min(start, totalFrames(e) - 1);
      const under = clipAtFrame(e, at);
      const left = under ? (clipFrames(under.clip, e.fps) - under.offset) / e.fps : LAID_SECONDS;
      return addText(e, kind, id, {at, dur: secondsFor(Math.round(Math.min(LAID_SECONDS, Math.max(LAID_LEAST, left)) * e.fps), e.fps), words});
    });
    pick({kind: 'text', id});
    const added = editRef.current.texts.find((t) => t.id === id);
    const at = added && textWindow(editRef.current, added);
    if (!at) return;
    pausePlayback();
    laidAt.current = {start, rest: Math.min(at.from + settledFrame(added, at.len, editRef.current.fps), totalFrames(editRef.current) - 1)};
    seekTo(laidAt.current.rest);
  }, [update, pick, pausePlayback, seekTo]);

  // From the library: at the playhead, stuck to the clip there.
  const addSoundHere = useCallback((file: SoundFile, frame = frameRef.current) => {
    if (!editRef.current || !hasContent(editRef.current)) return;
    const id = newId('s');
    update((e) => addSound(e, id, file, Math.min(frame, totalFrames(e) - 1)));
    pick({kind: 'sound', id});
  }, [update, pick]);

  // What plays under a voiceover as it is recorded: the cut without its sound, which the microphone would hear.
  const under = useMemo<PlayUnder>(() => {
    let silenced = false;
    return {
      start: () => {
        const p = player.current;
        if (!p) return frameRef.current;
        if (p.getCurrentFrame() >= totalFrames(editRef.current!) - 1) p.seekTo(0);
        silenced = !p.isMuted();
        p.mute();
        p.play();
        return p.getCurrentFrame();
      },
      stop: () => {
        pausePlayback();
        if (silenced) player.current?.unmute();
        silenced = false;
      },
    };
  }, [pausePlayback]);

  // ⌥ + arrows: nudge the selected text 1 px (10 with Shift), as one undo step per run of nudges.
  const nudge = useCallback((dx: number, dy: number) => {
    const s = selRef.current;
    if (s?.kind !== 'text') return;
    update((e) => {
      const t = e.texts.find((x) => x.id === s.id);
      if (!t) return e;
      const p = placementOf(t, lookFor(e.style), e.width, e.height);
      const r4 = (v: number) => Math.round(v * 10000) / 10000;
      return patchText(e, t.id, {x: r4(p.x + dx / e.width), y: r4(p.y + dy / e.height)});
    }, {group: `nudge:${s.id}`});
  }, [update]);

  // [ and ]: the selected text or sound starts / ends at the playhead (the playhead's frame included). A sound goes no
  // further than its file does.
  const trimTo = useCallback((side: 'start' | 'end') => {
    const s = selRef.current;
    const e = editRef.current;
    const t = s?.kind === 'text' ? e?.texts.find((x) => x.id === s.id) : undefined;
    const sound = s?.kind === 'sound' && e ? findSound(e, s.id) : undefined;
    const w = e && t ? laneSpan(e, t) : e && sound ? soundSpan(e, sound) : null;
    if (!e || !w) return;
    const end = w.from + Math.max(1, w.len);
    const f = frameRef.current;
    if (side === 'start' ? f >= end : f < w.from) return;
    const starts = side === 'start';
    if (t) return update((ed) => retimeText(ed, t.id, starts ? f : w.from, starts ? end - f : f - w.from + 1));
    const first = w.from - skippedFrames(sound!, e.fps); // where its file would begin
    const from = starts ? Math.max(f, first) : w.from;
    update((ed) => retimeSound(ed, sound!.id, from, starts ? end - from : f - from + 1, starts ? from - first : undefined));
  }, [update]);

  // A jump (↑ ↓ Home End, or a time typed in the transport) pauses there. Only the playhead moves.
  const jumpTo = useCallback((f: number): void => {
    pausePlayback();
    seekTo(f);
  }, [pausePlayback, seekTo]);

  // The cut into a shot, picked: the transitions work on it, and Delete removes the one it has.
  const pickCut = useCallback((id: string): void => {
    setSelection(null);
    setCutId(id);
  }, []);
  // Plays from one frame to another, once, and stops on the frame `back`.
  const playPart = useCallback((from: number, to: number, back: number): void => {
    const e = editRef.current;
    if (!e || !player.current) return;
    seekTo(from);
    if (!player.current.isPlaying()) togglePlay();
    playOnce.current = {to: Math.min(totalFrames(e) - 1, to), back};
  }, [seekTo, togglePlay]);
  // From a little before the cut to a little after its transition, and back on it.
  const playCut = useCallback((id: string): void => {
    pickCut(id);
    const e = editRef.current;
    const span = e && clipSpans(e).find((s) => s.clip.id === id);
    if (!e || !span?.index) return;
    const around = Math.round(e.fps * 0.6);
    playPart(span.from - around, span.from + transitionFrames(e, span.index) + around, span.from);
  }, [pickCut, playPart]);
  // A whole shot, and back to where the playhead was in it.
  const playShot = useCallback((id: string): void => {
    const e = editRef.current;
    const span = e && clipSpans(e).find((s) => s.clip.id === id);
    if (!span) return;
    const f = frameRef.current;
    playPart(span.from, span.from + span.len - 1, f >= span.from && f < span.from + span.len ? f : span.from);
  }, [playPart]);
  const showShot = useCallback((id: string): void => {
    const e = editRef.current;
    const span = e && clipSpans(e).find((s) => s.clip.id === id);
    if (span && (frameRef.current < span.from || frameRef.current >= span.from + span.len)) jumpTo(span.from);
  }, [jumpTo]);
  // A text on its way in or out, or as it shakes, and back to where it rests.
  const playText = useCallback((id: string, part: MotionSide | 'shake'): void => {
    const e = editRef.current;
    const t = e?.texts.find((x) => x.id === id);
    const w = e && t && textWindow(e, t);
    if (!w || w.from >= totalFrames(e)) return;
    const rest = w.from + settledFrame(t, w.len, e.fps);
    const around = Math.round(e.fps * 0.3);
    if (part === 'enter') playPart(w.from - around, rest + around, rest);
    else if (part === 'exit') playPart(w.from + lastFullFrame(t, w.len, e.fps) - around, w.from + w.len + around, rest);
    else playPart(rest, rest + 3 * around, rest);
  }, [playPart]);

  // From a little before a sound to a little after it, and back to its start.
  const playSound = useCallback((id: string): void => {
    const e = editRef.current;
    const sound = e && findSound(e, id);
    const span = sound && soundSpan(e, sound);
    if (!span || span.from >= totalFrames(e)) return;
    const around = Math.round(e.fps * 0.5);
    playPart(span.from - around, span.from + span.len + around, Math.max(0, span.from));
  }, [playPart]);

  // A new comment on this moment, and one that is there.
  const {begin: beginComment, stop: stopPlacing, placing, choose: chooseComment, open: openDraft, close: closeDraft, draft} = commenting;
  useEffect(() => stopPlacing(), [agent, desktop?.active, stopPlacing]);
  const newComment = useCallback((): void => {
    if (!editRef.current || !hasContent(editRef.current) || draft) return;
    if (agent && placing) return stopPlacing();
    pausePlayback();
    if (!agent) showComments();
    beginComment();
  }, [agent, draft, placing, stopPlacing, pausePlayback, showComments, beginComment]);
  const openComment = useCallback((id: string): void => {
    const e = editRef.current;
    const comment = e && findComment(e, id);
    const at = comment && commentFrame(e, comment);
    showComments();
    chooseComment(id);
    if (at != null) jumpTo(at);
  }, [showComments, chooseComment, jumpTo]);
  // One typed on the picture, on the frame it shows now.
  const commentAt = useCallback((spot: Spot): void => {
    const e = editRef.current;
    if (!e || !hasContent(e)) return;
    pausePlayback();
    openDraft(draftComment(e, newId('n'), spot, player.current?.getCurrentFrame() ?? frameRef.current));
  }, [pausePlayback, openDraft]);
  const pictureClick = usePictureClick(agent, pausePlayback, commentAt);
  const lostShot = (): void => flash('That shot is no longer in the cut. Click the picture to place the comment again.', 4000, true);
  const saveComment = (text: string): void => {
    if (!draft || !editRef.current || !saveDraft(editRef.current, draft, text)) return lostShot();
    update((doc) => saveDraft(doc, draft, text) ?? doc);
    closeDraft();
    chooseComment(draft.id);
  };
  const askAboutPoint = (text: string): void => {
    const message = draft && editRef.current && draftRequest(editRef.current, draft, text);
    if (!message || !draft) return lostShot();
    closeDraft();
    setSelection(draft.clip ? {kind:'clip', id:draft.clip} : null);
    desktop?.setRange(undefined);
    ask(message, {frames:false, fromPin:true, pinClip:draft.clip});
  };

  // Keyboard. Nothing here while focus is in a field or the typing box.
  const onKeysRef = useRef(onKeys);
  onKeysRef.current = onKeys;
  useEffect(() => {
    if (desktop?.active === false) return;
    const onKey = (e: KeyboardEvent) => {
      // Nor for a key already handled or part of a composition, nor behind an open dialog (after a click in one the
      // focus is on the page, so its keys come here).
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open], [role="dialog"], .draft-stage')) return;
      const t = e.target as HTMLElement;
      const field = t.closest('input, textarea, select, [contenteditable]');
      if (field && !(field === mousePicker() && e.key !== 'Tab')) return;
      if (field) {
        // A menu or picker the mouse opened closed without a pick: the key is ours, and not the control's too (a
        // select would open its menu again on Space, Enter or an arrow). Browser shortcuts (⌘/Ctrl) stay the browser's.
        (field as HTMLElement).blur();
        if (!e.metaKey && !e.ctrlKey) e.preventDefault();
      }
      if (pressesControl(t.tagName, e.key)) return; // the browser presses the button or link Tab reached
      const cmd = e.metaKey || e.ctrlKey;
      const sel = selRef.current;
      if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (cmd && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
      } else if (cmd && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        duplicateSelected();
      } else if (cmd) {
        return; // leave the browser's own shortcuts alone
      } else if (opensGuide(e) && editRef.current) {
        e.preventDefault();
        onKeysRef.current();
      } else if (e.key === 'Escape') {
        if (placing) stopPlacing();
        else if (typingRef.current) finishTyping(); // e.g. the typing box lost focus mid-composition
        else pick(null);
      } else if (e.key === 'Enter' && sel?.kind === 'text') {
        e.preventDefault();
        startTyping(sel.id);
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        deleteSelected();
      } else if (e.key.toLowerCase() === 't' && !e.altKey) {
        e.preventDefault();
        addCaptionAtPlayhead();
      } else if (e.key.toLowerCase() === 's' && !e.altKey) {
        splitAtPlayhead();
      } else if (e.key.toLowerCase() === 'c' && !e.altKey) {
        e.preventDefault();
        newComment();
      } else if (e.key === '[' || e.key === ']') {
        trimTo(e.key === '[' ? 'start' : 'end');
      } else if (e.key.startsWith('Arrow') && e.altKey) {
        e.preventDefault();
        const n = e.shiftKey ? 10 : 1;
        nudge(e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0, e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const p = player.current;
        if (p) seekTo(p.getCurrentFrame() + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1));
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Home' || e.key === 'End') {
        const p = player.current;
        const doc = editRef.current;
        if (!p || !doc || e.shiftKey || e.altKey) return;
        // An open dialog, a menu and the conversation (which these keys scroll) keep them.
        if (document.querySelector('dialog[open], [role="dialog"]') || t.closest('[role="menu"], [role="log"]')) return;
        e.preventDefault();
        if (e.key === 'Home') jumpTo(0);
        else if (e.key === 'End') jumpTo(totalFrames(doc) - 1);
        else jumpTo(adjacentEdit(doc, p.getCurrentFrame(), e.key === 'ArrowUp' ? -1 : 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [desktop?.active, undo, redo, deleteSelected, duplicateSelected, splitAtPlayhead, startTyping, finishTyping, addCaptionAtPlayhead, newComment, placing, stopPlacing, trimTo, nudge, togglePlay, jumpTo, pick]);

  // For the test scripts (scripts/ui-check.mjs, playback-check.mjs): live reads of the editor's state.
  useEffect(() => {
    (window as unknown as {__studio: object}).__studio = {
      get player() { return player.current; },
      get edit() { return editRef.current; },
      get selection() { return selRef.current; },
      get frame() { return frameRef.current; },
      get dirty() { return dirty.current; },
      get saving() { return saving.current; },
      get savedHash() { return savedHash.current; },
      get undoDepth() { return past.current.length; },
      get context() { return contextRef.current; },
      get typing() { return typingRef.current; },
      get holding() { return gesture.current || !!typingRef.current || conflict.current; },
    };
  }, []);

  // While the project loads, or when it couldn't be loaded: the editor's empty panels, so nothing jumps when it
  // arrives, with the message in the Player panel.
  if (!edit)
    return (
      <div className="edit edit-loading">
        {/* The app's notice stays at the head of the column (no jump to the top bar). */}
        <div className="notices">
          <div className="notice-slot" ref={noticeSlot ?? undefined} />
        </div>
        <div className="ws-chat-slot" aria-hidden="true" />
        <SideTabs ws={ws} selected={false} />
        <aside className="assets"><div className="asset-tabs" /><div className="asset-body" /></aside>
        <section className="stage">
          <div className="empty">{error ?? 'Loading…'}</div>
        </section>
        <aside className="inspector" />
        <section className="timeline" />
        {topbar.actions
          ? createPortal(
              <div className="export-ctl">
                <button className="primary export-btn" disabled title={error ? "The project couldn't be loaded" : 'Loading the project'}>
                  <IconExport />
                  <span>Export</span>
                </button>
              </div>,
              topbar.actions,
            )
          : null}
      </div>
    );

  const duration = totalFrames(edit);
  const openVersions = async () => {
    pausePlayback();
    if (!canLeave() || !(await save()) || dirty.current || !alive.current) return;
    setVersionsOf({edit: editRef.current!, opened: Date.now()});
    ws.showVersions();
  };
  // What an export has to ask first is answered in the card under its button. One question at a time.
  const askExport = (text: string): Promise<boolean> => new Promise((resolve) => {
    asking.current?.answer(false);
    asking.current = {
      text,
      answer: (yes) => {
        asking.current = null;
        setQuestion(null);
        resolve(yes);
      },
    };
    setQuestion(asking.current);
  });
  const maskQuestionFor = async (doc: EditDoc, at?: number): Promise<string | null> => {
    const known = await Promise.all(sharedFootage(doc).map(async (src) => [src, await api.frameTimes(project, src).catch(() => null)] as const));
    return maskExportQuestion(doc, at, new Map(known.flatMap(([src, times]) => (times ? [[src, times]] : []))));
  };
  // A frame export draws the playhead and the cut as they were at the click, once that cut is saved.
  const captureFrame = async (): Promise<FrameCut | null> => {
    if (privacy?.problem) throw new Error(privacy.problem);
    const doc = editRef.current ?? edit;
    const at = Math.min(totalFrames(doc) - 1, player.current?.getCurrentFrame() ?? frameRef.current);
    if (conflict.current) throw new Error('Choose the disk version or keep your changes before saving a frame.');
    const maskQuestion = await maskQuestionFor(doc, at);
    if (!alive.current) return null;
    if (maskQuestion && !(await askExport(maskQuestion))) return null;
    await flush().catch(() => {
      throw new Error('The cut is not saved yet. Finish the current edit, then try again.');
    });
    if (conflict.current) throw new Error('Choose the disk version or keep your changes before saving a frame.');
    if (editRef.current !== doc || dirty.current) throw new Error('The cut changed while it was being saved. Try again.');
    return {frame: at, base: savedHash.current};
  };

  const addClip = (item: MediaInfo | BatchRequest, range?: SourceRange): void => {
    const doc = editRef.current;
    if (!doc) return;
    try {
      const cut = 'sources' in item
        ? insertBatch({edit: doc, library: media, request: item})
        : insertSource({edit: doc, media: item, range, afterId: selection?.kind === 'clip' ? selection.id : undefined});
      pausePlayback();
      update(() => cut.edit);
      pick({kind: 'clip', id: cut.id});
      requestAnimationFrame(() => {
        if (alive.current && editRef.current === cut.edit) seekTo(cut.frame);
      });
      if (range?.replace?.blur?.length) flash('Shot replaced. Check the privacy masks on this recording.', 5500, true);
    } catch (err) {
      if (!(err instanceof InvalidSourceRange)) throw err;
      flash(err.message, 4500, true);
    }
  };

  const audio = exportAudio(edit, desktop ? 'video' : 'MP4');
  const saveCut = async (): Promise<string | null> => {
    if (privacy?.problem) {
      flash(privacy.problem, 6000, true);
      return null;
    }
    const asked = editRef.current ?? edit;
    const maskQuestion = !conflict.current ? await maskQuestionFor(asked) : null;
    if (!alive.current) return null;
    if (maskQuestion && !(await askExport(maskQuestion))) return null;
    if (conflict.current) {
      flash('Choose the disk version or keep your changes before exporting.', 4000, true);
      return null;
    }
    // A held last frame can be deliberate, so this asks and changes nothing.
    const shortWarning = editRef.current && shortRecordingWarning(editRef.current, media);
    if (shortWarning && !(await askExport(shortWarning))) return null;
    if (!(await save()) || !alive.current || dirty.current) return null;
    if (editRef.current !== asked) { // the questions above were about another cut
      flash('The cut changed while it was being saved. Export again.', 4000, true);
      return null;
    }
    if (audio.silent) flash(audio.label, 6000, true);
    return savedHash.current;
  };
  const comparing = ws.side === 'versions' ? versionsOf : null;
  const picked = edit.clips.findIndex((c, i) => i > 0 && c.id === cutId);
  const cut = picked > 0 ? picked : nearestCut(edit, frame); // the one the transitions are for
  const allCuts = ws.library === 'transitions';
  // The open project's own controls, in the app's top bar.
  const status = saveFailure && saveStatus !== 'Saving…'
    ? <span className="save-state failed"><span>Save failed</span></span>
    : <span className={`save-state ${saveStatus === 'Unsaved' ? 'unsaved' : ''}`} title={saveStatus} role="img" aria-label={saveStatus}>
        {saveStatus === 'Saved' ? <IconSaved/> : saveStatus === 'Saving…' ? <IconSaving/> : <IconUnsaved/>}
        <span>{saveStatus}</span>
      </span>;
  const historyTools = (
    <div className="tb-group">
      <button type="button" className="tb-btn" onClick={undo} disabled={!past.current.length} title="Undo (⌘Z)" aria-label="Undo"><IconUndo /></button>
      <button type="button" className="tb-btn" onClick={redo} disabled={!future.current.length} title="Redo (⇧⌘Z)" aria-label="Redo"><IconRedo /></button>
    </div>
  );
  const playTime = <PlayTime player={playerObj} playing={playing || waiting} onToggle={togglePlay}
    frame={frame} duration={duration} fps={edit.fps} onSeek={jumpTo}/>;
  const previewControls = <PreviewControls player={playerObj} muted={playerMuted}
    onToggleMute={desktop ? () => desktop.onPreview({muted: !playerMuted}) : undefined}/>;
  const currentSource = clipAtFrame(edit,frame)?.clip.src;
  const currentMedia = currentSource && media.find(item => item.src===currentSource && !item.missing);
  const frameMenu = <FrameMenu edit={edit} showPixels={desktop?.agent} guides={guides} onGuides={() => setGuides(g => !g)}
    rules={rules.current} clipSize={currentMedia ? {width:currentMedia.width,height:currentMedia.height} : undefined}
    onResize={format => update(current => resizeVideo(current,format,rules.current).edit)}/>;
  const tools = (
    <>
      {!desktop?.agent && frameMenu}
      <CanvasZoom zoom={zoom} onZoom={setZoom} />
      {(!inDesktop || agent) && historyTools}
    </>
  );
  const reviewMasks = desktop && !!savedRules?.length ? (): void => {
    pausePlayback();
    setCorrectingMasks(true);
  } : undefined;
  const actions = (
    <>
      {reviewMasks && <button type="button" className="tb-btn" aria-label="Review earlier masks" title="Review earlier masks" onClick={reviewMasks}>
        <IconBlur/>
      </button>}
      <button type="button" className={`tb-btn version-trigger ${comparing ? 'on' : ''}`} aria-label="Saved versions" title="Saved versions" aria-pressed={!!comparing}
        onClick={() => (comparing ? closeVersions() : void openVersions())}><IconHistory /></button>
      {!desktop && <ShareMenu project={project} />}
      <ExportControls project={project} empty={!hasContent(edit)} desktop={desktop?.exportOptions}
        audio={desktop ? {...audio, musicAllowed: !!exportedSoundtrack(edit), withoutMusic: exportAudio({...edit, soundtrack: undefined}, 'video')} : audio}
        saveCut={saveCut} captureFrame={captureFrame} notify={flash} question={question} />
    </>
  );

  const text = selection?.kind === 'text' ? edit.texts.find(({id}) => id === selection.id) : undefined;
  // The page hides this editor, its place in the top bar included, while another screen shows.
  const desktopRoot = desktop && !desktop.active && (saveFailure || banner) ? topbar.status?.closest('.cue-desktop') : null;
  const laid = text && (text.kind === 'card' || text.kind === 'picture' || text.kind === 'drawing') ? text.kind : undefined;
  const drawHere = () => openDrawing(undefined, desktop?.agent ? desktop.range : undefined);
  const applyDrawing = (patch: DrawingPatch | null): void => {
    if (!drawing || editRef.current !== drawing.edit) return;
    const {item, from} = drawing;
    if (!patch) {
      if (item) update(doc => removeText(doc, item.id));
      pick(null);
      setDrawing(undefined);
      return;
    }
    const id = item?.id ?? newId('t');
    update(doc => {
      if (!item) return addText(doc, 'drawing', id, {at: from, dur: patch.dur, words: patch});
      const next = patchText(doc, id, patch);
      return canon(item) === canon(next.texts.find(t => t.id === id)) ? doc : next;
    });
    setDrawing(undefined);
    setTextTab('text');
    pick({kind: 'text', id});
    const changed = editRef.current.texts.find(t => t.id === id);
    const span = changed && textWindow(editRef.current, changed);
    if (changed && span) seekTo(span.from + settledFrame(changed, span.len, edit.fps));
  };
  return (
    <div className="edit">
      <div className="notices">
        <div className="notice-slot" ref={noticeSlot ?? undefined} />
        {banner ? (
          <div className={banner.recovered ? 'banner recovered' : 'banner'} role="alert">
            {banner.text}
            <button onClick={() => void reloadFromDisk()}>Load disk version</button>
            <button onClick={() => {
              loadSeq.current++;
              conflict.current = false;
              setBanner(null);
              // Recovered work only replaces the version the banner spoke of: over a newer one, it asks again.
              void save({force: !banner.recovered});
            }}>{banner.recovered ? 'Keep recovered work' : 'Keep mine'}</button>
          </div>
        ) : null}
        {saveFailure ? <SaveFailure reason={saveFailure} saving={saveStatus === 'Saving…'} onRetry={retrySave} /> : null}
        {error ? <div className="banner error">{error}</div> : null}
        <SoundAlert project={project} edit={edit} onOpen={ws.showSounds} />
        <MatteNotice mattes={mattes} needed={personSources(edit)} update={update} />
        {toast ? <div className={toastWarn ? 'toast warn' : 'toast'}>{toast}</div> : null}
      </div>
      {/* The chat's place: App's ChatPanel (a sibling of this view, never inside it) is laid over it. */}
      <div className="ws-chat-slot" aria-hidden="true" />
      {!agent && <SideTabs ws={ws} selected={!!selection} />}

      {!agent && <AssetPanel
        ws={ws}
        tabIcon={desktop?.assetIcon}
        importVideos={importVideos}
        project={project}
        edit={edit}
        frame={frame}
        cut={cut}
        onPlayCut={playCut}
        onPlayShot={playShot}
        onShowShot={showShot}
        media={media}
        preparing={preparing}
        unreadable={unreadable}
        selectedId={selection?.kind === 'clip' ? selection.id : undefined}
        onPreview={pausePlayback}
        onAdd={addClip}
        onProxies={() => api.proxies(project).catch((e) => setError(e.message))}
        onRefresh={() => {
          void refreshMedia().catch(e => setError(e.message));
          void desktop?.onRefresh().catch(e => setError(e.message));
        }}
        onAddText={addTextTo}
        onAddCaption={addCaptionAtPlayhead}
        onAddLaid={addLaidHere}
        onDraw={drawHere}
        onAddSound={addSoundHere}
        under={under}
        onStyle={(st: StyleName) => update((ed) => ({...ed, style: st}))}
        update={update}
        endGroup={endGroup}
      />}

      <section className="stage">
        {desktop?.agent && <div ref={desktop.onStage} className="cue-stage-host"/>}
        {desktop?.agent && <CutHeader format={frameMenu} versions={!!comparing}
          comments={ws.side === 'comments'} onChat={desktop.onChat} onComments={() => {stopPlacing(); showComments();}}
          onDraw={playerObj && !privacy?.problem ? drawHere : undefined}
          onHistory={() => comparing ? closeVersions() : void openVersions()}/>}
        <div className={!agent && zoom > 1 ? 'player-wrap zoomed' : 'player-wrap'}>
          {privacy?.problem ? (
            <div className="player-empty cue-privacy" role="alert">
              <p>{privacy.problem}</p>
              {privacy.repair?.fullFrame && <small>Full-frame blur also protects this range in other cuts that use the same footage.</small>}
              {privacy.repair ? <button className="cue-pill cue-primary" onClick={() => {
                const repair = privacy.repair;
                if (repair && editRef.current === edit) update(() => repair.edit);
              }}>{privacy.repair.fullFrame ? 'Blur the full frame' : 'Copy privacy masks'}</button>
                : <button className="cue-pill" onClick={() => void refreshMedia().catch(e => setError(e.message))}>Check again</button>}
              {reviewMasks && <button type="button" className="cue-pill" onClick={reviewMasks}>Review earlier masks</button>}
              {agent && <button className="cue-pill" onClick={desktop?.onTimeline}>Open timeline</button>}
            </div>
          ) : hasContent(edit) && inputProps ? (
            <div className="canvas" style={{'--fw': edit.width, '--fh': edit.height, '--zoom': agent ? 1 : zoom} as React.CSSProperties} {...pictureClick}>
            <CanvasUIContext.Provider value={canvasUI}>
              <Player
                key={playerKey}
                ref={playerRef}
                component={EditorCanvas}
                errorFallback={({error}) => <PlayerFailed message={error.message} onShow={() => onPlayerError.current()} />}
                inputProps={inputProps}
                durationInFrames={duration}
                compositionWidth={edit.width}
                compositionHeight={edit.height}
                fps={edit.fps}
                playbackRate={desktop?.rate}
                initiallyMuted={desktop?.muted}
                controls={false}
                clickToPlay={false}
                doubleClickToFullscreen={false}
                spaceKeyToPlayOrPause={false}
                overflowVisible
                numberOfSharedAudioTags={0} // no limit to the sounds at one moment: with some shared, one more than those stops the preview
                acknowledgeRemotionLicense
                /* Keep the audio output awake once the page has had a click or a key (Remotion's own option), as
                   editors do. Otherwise each play first waits for it to wake (about 0.45 s on Bluetooth
                   headphones) while the clip's video already runs, so the video plays ahead of the playhead and
                   shows footage past its out point until the next cut. */
                _experimentalKeepAudioContextAlive
                style={{width: '100%', height: '100%'}}
              />
              {guides && !agent ? <SafeGuides /> : null}
              {agent || draft || (ws.side === 'comments' && ws.sideOpen) ? (
                <CommentPins edit={edit} frame={frame} commenting={commenting} focusPlacement={agent && ws.side !== 'comments'} onOpen={agent ? openComment : chooseComment} onPlace={commentAt}>
                  {draft ? <CommentBox draft={draft} when={clock(commentFrame(edit, draft) ?? frame, edit.fps)} asks={desktop ? 'Ask Cue' : 'Ask'} busy={assistantBusy}
                    onSave={saveComment} onAsk={askAboutPoint} onCancel={closeDraft} /> : null}
                </CommentPins>
              ) : null}
            </CanvasUIContext.Provider>
            </div>
          ) : (
            <div className="player-empty">
              <p className={assistantBusy ? 'working' : ''}>{assistantBusy ? 'Working on it…' : media.length ? 'Nothing in the cut yet' : 'No footage yet'}</p>
              {assistantBusy ? null : desktop?.agent ? (
                media.length ? <button className="cue-pill cue-primary" onClick={() => ask('Make a first cut', {frames:false, firstCut:true})}>Make a first cut</button> :
                  <button className="cue-pill cue-primary" onClick={desktop.onMedia}>Add footage</button>
              ) : media.length ? (
                <>
                  <button className="primary" onClick={() => ask('Make a first cut', {frames:firstFrames, firstCut:!!desktop})}>Make a first cut</button>
                  {!desktop && sendFrames}
                </>
              ) : (
                <button className="primary" onClick={assistant.importVideos}>Import videos</button>
              )}
            </div>
          )}
        </div>
        {desktop?.agent && !!edit.clips.length && !privacy?.problem && desktop.storyboard?.({
          edit,media,frame,selected:selection?.kind==='clip' ? selection.id : undefined,
          onSelect:shot=>{
            jumpTo(shot.from);
            setSelection({kind:'clip',id:shot.clip.id});
            desktop.setRange(undefined);
            desktop.onChat();
          },
        })}
        {desktop && !agent && <div className="cue-stage-playback">
          {playTime}
          <PreviewSpeed rate={desktop.rate} onPreview={desktop.onPreview}/>
          {previewControls}
        </div>}
        {desktop?.agent ? <AgentTransport frame={frame} duration={hasContent(edit) ? duration : 0} fps={edit.fps}
          muted={desktop.muted} rate={desktop.rate} playing={playing || waiting} enabled={!!playerObj && !privacy?.problem}
          range={desktop.range} setRange={desktop.setRange} toggle={togglePlay} jump={jumpTo} onPreview={desktop.onPreview}
          onFullscreen={() => player.current?.requestFullscreen()} placing={placing} onComment={draft ? undefined : newComment}/> :
          <Strip ws={ws} selected={selection?.kind} laid={laid} clipTab={clipTab} textTab={textTab} onClipTab={setClipTab} onTextTab={setTextTab}
            onFind={() => setFinding(true)} comments={openComments(edit).length} warnings={checkEdit(edit).length} busy={assistantBusy} />}
      </section>

      {ws.side === 'comments' ? (
        <CommentsPanel edit={edit} frame={frame} commenting={commenting} update={update} endGroup={endGroup} onJump={jumpTo} busy={assistantBusy}
          onAsk={() => ask('Go through my open comments, make the change each one asks for, and resolve the ones you did. Tell me which you left open and why.', {frames: false})} />
      ) : !agent && (
      <Inspector
        revealAudio={revealAudio}
        project={project}
        edit={edit}
        media={media}
        mattes={mattes}
        selection={ws.side === 'video' ? null : selection}
        clipTab={clipTab}
        textTab={textTab}
        onPlay={playText}
        onPlaySound={playSound}
        frame={frame}
        update={update}
        endGroup={endGroup}
        onSelect={pick}
        onAddText={addTextTo}
        onType={(id) => startTyping(id)}
      />
      )}
      {comparing ? <VersionHistory key={comparing.opened} project={project} current={comparing.edit} media={media}
        sourceRules={desktop ? rules.current : undefined}
        base={savedHash.current} stale={comparing.edit !== edit || !!banner}
        onReopen={() => void openVersions()}
        onClose={closeVersions}
        onRestore={async version => {
          await applyReviewed(comparing.edit, version);
          flash('Version restored. Undo brings back your cut.');
        }}/> : null}

      {!agent && <Timeline
        fitOnOpen={inDesktop}
        leadingTools={inDesktop ? historyTools : playTime}
        trailingTools={inDesktop ? null : previewControls}
        onAddCaption={inDesktop ? addCaptionAtPlayhead : undefined}
        onAudio={showAudio}
        playerMuted={playerMuted}
        edit={edit}
        mediaBySrc={mediaBySrc}
        project={project}
        selection={selection}
        cut={allCuts || picked > 0 ? edit.clips[cut]?.id : undefined}
        allCuts={allCuts}
        onCut={(id) => {
          pickCut(id);
          showLibrary('transitions');
          seekTo(clipSpans(edit).find((s) => s.clip.id === id)?.from ?? 0);
        }}
        frame={frame}
        onJump={jumpTo}
        onMotion={desktop?.onMotion}
        onSelect={selectOnTimeline}
        onSeek={seekTo}
        update={update}
        endGroup={endGroup}
        onType={startTyping}
        onComment={openComment}
        onAddFootage={showFootage}
        onGesture={onGesture}
        flash={flashIds}
        onSplit={splitAtPlayhead}
        onDelete={deleteSelected}
        canDelete={!!selection || (picked > 0 && !!edit.clips[picked].transition)}
        onDuplicate={duplicateSelected}
        open={ws.timelineOpen}
        onOpen={ws.setTimelineOpen}
      />}
      {!agent && <FindText open={finding} setOpen={setFinding} player={playerObj} edit={edit} onSelect={pick} onSeek={seekTo} update={update} />}
      {topbar.status ? createPortal(status, topbar.status) : null}
      {topbar.tools ? createPortal(tools, topbar.tools) : null}
      {topbar.actions ? createPortal(actions, topbar.actions) : null}
      {desktop && desktopRoot ? createPortal(<HiddenSaveProblem title={desktop.exportOptions.title} conflict={!!banner} onOpen={desktop.onTimeline}/>, desktopRoot) : null}
      {drawing && <FreehandDialog session={drawing} urls={urls} close={() => setDrawing(undefined)} apply={applyDrawing}
        blocked={privacy?.problem ?? (drawing.edit !== edit ? 'The cut changed. Reopen Draw to work on the new cut.' : undefined)} />}
      {correctingMasks && desktop && <Suspense fallback={<span role="status">Opening privacy review…</span>}>
        <MaskCorrections videoId={project} onFlush={saveForCorrection} onChanged={refreshMedia} onClose={() => setCorrectingMasks(false)}/>
      </Suspense>}
    </div>
  );
};
