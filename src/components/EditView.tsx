import React, {useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Player, type PlayerRef} from '@remotion/player';
import {lookFor, placementOf} from '../../remotion/styles.ts';
import {exportAudio} from '../../shared/soundtrack.ts';
import {addText, clipAtFrame, clipSpans, deleteClip, duplicateClip, duplicateText, laneSpan, patchText, removeText, retimeText, splitClip, textName, textWindow} from '../../shared/texts.ts';
import {totalFrames, type Clip, type EditDoc, type MediaInfo, type StyleName, type TextItem, type TextKind} from '../../shared/types.ts';
import {HttpError, api, mediaUrl, onEvent} from '../api.ts';
import {insertBatch, type BatchRequest} from '../batchEdit.ts';
import {contextLine} from '../context.ts';
import {EditorCanvas} from './EditorCanvas.tsx';
import {AssetPanel} from './AssetPanel.tsx';
import {IconExport, IconHistory, IconSparkle} from './icons.tsx';
import {ExportControls} from './ExportControls.tsx';
import {SoundtrackAlert} from './SoundtrackPanel.tsx';
import {VersionHistory} from './VersionHistory.tsx';
import {NoticeSlot, TopbarSlot} from './slots.ts';
import {FrameExport, type FrameCut} from './FrameExport.tsx';
import {Inspector} from './Inspector.tsx';
import {KeyboardGuide, KeyboardGuideContext} from './KeyboardGuide.tsx';
import {copyMuted, forgetChangedMutes, forgetUnseen, noteVersion} from './muteMemory.ts';
import {shortRecordingWarning} from '../shortRecordings.ts';
import {mousePicker} from '../focusRelease.ts';
import {opensGuide, pressesControl} from '../keyboard.ts';
import {CanvasUIContext, type CanvasUI, type TextPart, type Typing} from './canvasUI.ts';
import {Timeline} from './Timeline.tsx';
import {refreshTimelineMedia} from './TimelineMedia.tsx';
import {Transport} from './Transport.tsx';
import {adjacentEdit} from '../navigation.ts';
import {canon, editChanges, newId} from '../util.ts';
import {maskExportQuestion} from '../blurExport.ts';
import {focusFrame, type AgentTarget} from '../../shared/assistant.ts';
import {insertSource, InvalidSourceRange, type SourceRange} from '../mediaEdit.ts';
import {closedDraft, closing, dropRecovery, dropStashed, keepUnlessSaved, keptElsewhere, leftover, onReturn, outgrowsKeepalive, readRecovery, stashClosed, stashRecovery, wasTaken, type Draft} from '../reloadRecovery.ts';
import {useAssistantSelection} from './AgentActivity.tsx';
import type {AssistantEditor} from './ChatPanel.tsx';
import {useWorkspace} from '../workspace.ts';
import {DockBar, FrameLayer, IconPanelLeft, IconSafe, SafeGuides, SideTabs, StageInfo} from './WorkspaceChrome.tsx';

// The safe-area guides over the player, on or off per browser.
const loadGuides = () => {
  try {
    return localStorage.getItem('studio.guides') === '1';
  } catch {
    return false;
  }
};

// What the Inspector, the lane and the canvas act on.
export type Sel = {kind: 'clip' | 'text'; id: string} | null;
// Every change goes through update(). Consecutive updates with the same group are one undo step
// (one drag, one typing session, one focused field); endGroup() closes the group.
export type Update = (fn: (e: EditDoc) => EditDoc, opts?: {group?: string}) => void;

export const clipStart = (edit: EditDoc, id: string) => clipSpans(edit).find((s) => s.clip.id === id)?.from ?? 0;
const exists = (e: EditDoc, s: Sel) => !!s && (s.kind === 'clip' ? e.clips.some((c) => c.id === s.id) : e.texts.some((t) => t.id === s.id));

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
export type EditorHandle = {
  assistant?: AssistantEditor;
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
  setContext: (c: string) => void;
  ask: (m: string) => void;
  assistantBusy?: boolean;
  register?: (h: EditorHandle | null) => void;
  onUnsaved?: (project: string) => void; // changes couldn't be saved as the editor closed (kept in `leftover`)
  onRestored?: (project: string) => void; // those changes are back on screen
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
onReturn(dropStashed); // before the open editor's own (below)

// Projects whose editor threw (EditorBoundary adds one as it catches the throw, before the editor's
// cleanup runs): that editor's doc is neither saved nor kept as it closes, since it would only throw
// again each time the project opened.
export const editorFailed = new Set<string>();

// The editor's own successful saves, by project, across editors: the chat compares the count from
// before and after a turn to know whether the creator saved changes while Chat worked.
const saves = new Map<string, number>();
export const savesOf = (project: string) => saves.get(project) ?? 0;

// The line to type into: the one asked for if the text shows it, else the text's first line.
function linePart(t: TextItem, want: TextPart = 'text'): TextPart {
  // A popup always shows its title bar, message box and button (the bar and button have default
  // words; the message box shows even when empty).
  const has = (p: TextPart) => (p === 'time' ? t.kind === 'label' && !!t.time : p === 'sub' ? t.kind === 'title' && !!t.sub : p === 'bar' || p === 'button' ? t.kind === 'popup' : t.kind === 'popup' || !!t.text);
  if (has(want)) return want;
  return (['time', 'text', 'sub', 'bar', 'button'] as const).find(has) ?? 'text';
}

export const EditView: React.FC<Props> = ({project, setContext, ask, assistantBusy, register, onUnsaved, onRestored}) => {
  const exportSlot = useContext(TopbarSlot); // the Export button goes in the top bar
  const noticeSlot = useContext(NoticeSlot); // the app's notice heads the column of notices
  // The layout and its side panels (workspace.ts): the panels below are always all here, in the same order;
  // the layout only moves them (styles.css), so switching never remounts one.
  const ws = useWorkspace();
  const importVideos = useRef<(() => void) | null>(null);
  const revealAudio = useRef<(() => void) | null>(null);
  const showAudio = () => {
    ws?.revealProps(true);
    // Selecting a waveform can mount the clip inspector in place of the text inspector.
    requestAnimationFrame(() => revealAudio.current?.());
  };
  const [guides, setGuides] = useState(loadGuides);
  const [keyboardOpen, setKeyboardOpen] = useState(false); // the keyboard guide
  const onRestoredRef = useRef(onRestored);
  onRestoredRef.current = onRestored;
  const [edit, setEdit] = useState<EditDoc | null>(null);
  const [media, setMedia] = useState<MediaInfo[]>([]);
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const showMedia = useCallback((response: {media: MediaInfo[]; unreadable?: string[]}) => {
    setMedia(response.media);
    setUnreadable(response.unreadable ?? []);
  }, []);
  const [selection, setSelection] = useState<Sel>(null);
  useAssistantSelection(project, edit, selection, media.length);
  const [frame, setFrame] = useState(0);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [toastWarn, setToastWarn] = useState(false); // a refusal or a heads-up: amber, not the green of "done"
  const [proxyMsg, setProxyMsg] = useState<string | null>(null);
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
  const [versionsBase, setVersionsBase] = useState<EditDoc | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const past = useRef<EditDoc[]>([]);
  const future = useRef<EditDoc[]>([]);
  const lastGroup = useRef<string | null>(null);
  const saving = useRef(false);
  const editRef = useRef<EditDoc | null>(null);
  editRef.current = edit;
  const selRef = useRef<Sel>(null);
  selRef.current = selection;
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

  // The texts and clips that differ between two versions flash on the canvas and the timeline for 2 s.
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
        savedHash.current = r.hash;
        recoveredBase.current = null;
        dropRecovery(project);
        saves.set(project, savesOf(project) + 1);
        if (editRef.current === e) {
          dirty.current = false;
          setSaveStatus('Saved');
        }
        saveFailed.current = false;
        setError(null);
        return true;
      } catch (err: any) {
        setSaveStatus('Unsaved');
        if (err instanceof HttpError && err.status === 409) conflictRef.current();
        else {
          saveFailed.current = true;
          setError(`Not saved: ${err.message}`);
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
  }, [project]); // eslint-disable-line react-hooks/exhaustive-deps

  const scheduleSave = useCallback((ms = 500) => {
    dirty.current = true;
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
    setBanner(ask);
  }, []);
  conflictRef.current = raiseConflict;

  // A cut from before the page was left is on screen: it is never saved unasked, even when the file is still the one
  // it was based on. If the file changed, that may have been this cut's own save, with another write after it.
  const askRecovered = useCallback((base: string, changed: boolean): void => {
    recoveredBase.current = base;
    dirty.current = true;
    setSaveStatus('Unsaved');
    raiseConflict({recovered: true, text: changed
      ? 'Recovered changes that may not have been saved when you left this page. edit.json changed on disk since.'
      : 'Recovered changes that were not saved when you left this page. edit.json has not changed since.'});
  }, [raiseConflict]);

  // Load edit.json. quiet: a reload from disk (Chat's write, "Load disk version"), which is one
  // undoable step and flashes what changed. If a drag or typing began while the request was out, the
  // disk version waits until it ends, as a file event would. If the doc changed meanwhile (a nudge, a
  // keystroke), it isn't replaced: the banner asks. Of overlapping loads, only the latest applies, and
  // "Keep mine" drops one still on its way (its answer would put the disk version on screen over yours).
  // Resolves true when it put the file on screen.
  const loadSeq = useRef(0);
  const load = useCallback(async (quiet = false): Promise<boolean> => {
    const seq = ++loadSeq.current;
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
    const stored = keptElsewhere(project) || (!before && !left) ? readRecovery(project, d.edit) : null;
    const recovered = stored ?? (left?.recovered ? left : null); // one in storage by now is the later of the two
    const doc = recovered?.edit ?? left?.edit ?? d.edit;
    if (quiet && before) {
      past.current.push(before);
      if (past.current.length > 200) past.current.shift();
      future.current = [];
    }
    savedHash.current = d.hash;
    recoveredBase.current = null;
    if (before && !recovered) dropRecovery(project); // the disk version was chosen, or nothing was unsaved
    dirty.current = false;
    setSaveStatus(left ? 'Unsaved' : 'Saved');
    conflict.current = false;
    lastGroup.current = null;
    clearTimeout(saveTimer.current);
    editRef.current = doc;
    setEdit(doc);
    showMedia(d);
    setBanner(null);
    setError(null);
    setSelection((s) => (exists(doc, s) ? s : null));
    if (quiet && before) flashChanges(before, doc);
    if (quiet && before) forgetChangedMutes(project, before, doc); // Chat's mutes aren't the track speaker's to undo
    if (!quiet) forgetUnseen(project, doc); // nor are ones made while the editor was closed
    if (!before) onRestoredRef.current?.(project); // back on screen, or on disk after all
    if (recovered) askRecovered(recovered.base, d.hash !== recovered.base);
    else if (left) {
      flash('Your changes from when you last left this project were not saved then: they are back on screen.', 6000);
      if (d.hash === left.base) scheduleSave();
      else {
        dirty.current = true;
        raiseConflict();
      }
    } else if (d.warnings?.length) flash(`Studio fixed edit.json as it read it (saved with your next change): ${d.warnings.join('; ')}`, 6000, true);
    else if (quiet) flash('Cut updated on disk');
    return true;
  }, [project, flash, flashChanges, scheduleSave, raiseConflict, askRecovered]);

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
    if (ev.type === 'proxy' && ev.project === project) {
      const failed = ev.msg.startsWith('error:');
      if (failed) flash('Preview preparation failed. ' + ev.msg.slice(6).trim(), 6000, true);
      setProxyMsg(failed || ev.msg === 'proxies ready' ? null : ev.msg + ' (' + ev.done + '/' + ev.total + ')');
      if (ev.msg === 'proxies ready' || ev.msg.startsWith('proxy')) {
        refreshTimelineMedia(project);
        api.project(project).then(showMedia).catch(() => {});
      }
    }
  }), [project, onDisk, catchUp, flash]);

  // Track the playhead and whether it plays.
  useEffect(() => {
    const p = playerObj;
    if (!p) return;
    const fn = (e: {detail: {frame: number}}) => setFrame(e.detail.frame);
    const on = () => setPlaying(true);
    const off = () => setPlaying(false);
    p.addEventListener('frameupdate', fn);
    p.addEventListener('seeked', fn);
    p.addEventListener('play', on);
    p.addEventListener('pause', off);
    p.addEventListener('ended', off);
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
      p.removeEventListener('ended', off);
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
  const music = edit?.soundtrack?.src;
  const urls = useMemo(() => {
    const u: Record<string, string> = {};
    for (const c of edit?.clips || []) {
      u[c.src] = mediaUrl(project, mediaBySrc[c.src] || c.src);
    }
    if (music) u[music] = mediaUrl(project, music);
    return u;
  }, [edit?.clips, music, mediaBySrc, project]);
  // Same object until the edit, the media or the typed-into line changes: a new selection or a new
  // playhead position re-renders the editor, not the video.
  const hideText = useMemo(() => (typing ? {id: typing.id, part: typing.part} : null), [typing]);
  const inputProps = useMemo(() => (edit ? {edit, urls, hideText} : null), [edit, urls, hideText]);

  const seekTo = useCallback((f: number) => {
    const e = editRef.current;
    if (!e) return;
    player.current?.seekTo(Math.max(0, Math.min(totalFrames(e) - 1, f)));
  }, []);

  // Typing on the canvas: the text must be on screen, settled (past its pop), with the video paused.
  const startTyping = useCallback((id: string, part?: TextPart, selectAll = false) => {
    const e = editRef.current;
    const t = e?.texts.find((x) => x.id === id);
    if (!e || !t) return;
    setSelection({kind: 'text', id});
    if (!player.current) return flash('Add a clip first: typing happens on the video.', 2500, true);
    if (overlayBroken.current) return flash(playerFailedOn.current !== undefined ? 'Typing on the video is off while the preview is stopped: edit this text in the panel.' : 'Typing on the video is off (the overlay failed): edit this text in the panel, or reload the page.', 4000, true);
    pausePlayback();
    const w = textWindow(e, t);
    if (!w || w.from >= totalFrames(e)) return flash('This text is not on screen (hidden, after the end, or no time left): edit it in the panel.', 2500, true);
    const f = frameRef.current;
    if (f < w.from || f >= w.from + w.len) seekTo(w.from + Math.min(8, w.len - 1));
    clearTimeout(saveTimer.current); // T's selected placeholder must not autosave before the first input
    setTyping({id, part: linePart(t, part), selectAll});
  }, [seekTo, flash, setTyping, pausePlayback]);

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
    onSelect: setSelection,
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
  }), [selection, playing, waiting, typing, update, endGroup, pausePlayback, startTyping, finishTyping, onGesture, flashIds, onAudioContext]);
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
    if (expected && canon(selRef.current) !== canon(expected)) throw new Error('Your selection changed. Review this suggestion first.');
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
    selection: () => selRef.current,
    pause: pausePlayback,
    focus: focusItem,
    apply: applyReviewed,
  }), [pausePlayback, focusItem, applyReviewed]);

  useEffect(() => {
    register?.({project, assistant, flush, current: () => (editRef.current ? {edit: editRef.current, base: savedHash.current} : null), restore, canLeave, catchUp});
    return () => register?.(null);
  }, [register, project, assistant, flush, restore, canLeave, catchUp]);

  // Leaving this project. Closing the editor (another project, the Ideas tab): what's still waiting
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
      if (!dirty.current || !e) return;
      // Kept whatever its size, even with its save out: leaving may cut that short, the one sent below may fail,
      // and this page won't know. The next load checks what the disk has, and asks only if it differs.
      stashRecovery({project, base: draftOf(e).base, edit: e, older: closedDraft(project)});
      if (outgrowsKeepalive(e) || conflict.current || inflight.current === e) return;
      api.saveEdit(project, e, savedHash.current, true).then((r) => {
        savedHash.current = r.hash; // the page may come back (back/forward cache)
        if (editRef.current === e) dirty.current = false;
      }, () => {});
    };
    // Back from the back/forward cache with the cut still in memory: usually there is only that to save. But a later
    // page in this tab may have saved it, given it up or gone on from it, or have kept a cut of its own: then nothing
    // is saved unasked, and that page's cut is offered.
    const stopReturns = onReturn(() => {
      const e = editRef.current;
      const took = wasTaken(project);
      const later = keptElsewhere(project);
      if (!e || (!later && !took)) {
        if (dirty.current) scheduleSave();
        return;
      }
      gesture.current = false; // a drag or typing the page was left in is over: it would put the reload off
      typingRef.current = null;
      setTypingState(null);
      const {base} = draftOf(e);
      if (dirty.current) askRecovered(base, base !== savedHash.current); // until the disk answers below
      if (later) void reloadFromDisk();
      else if (dirty.current) void compareWithDisk(e, base);
    });
    const compareWithDisk = async (e: EditDoc, base: string): Promise<void> => {
      const seq = ++loadSeq.current;
      const d = await api.project(project).catch(() => null);
      if (!d || !alive.current || seq !== loadSeq.current || editRef.current !== e || !conflict.current) return;
      savedHash.current = d.hash;
      if (canon(e) !== canon(d.edit)) return askRecovered(base, d.hash !== base);
      // The later page saved it: nothing to ask.
      recoveredBase.current = null;
      dirty.current = false;
      conflict.current = false;
      saveFailed.current = false;
      setBanner(null);
      setError(null);
      setSaveStatus('Saved');
    };
    const onBeforeUnload = (ev: BeforeUnloadEvent): void => {
      const e = editRef.current;
      if (!dirty.current || !e) return;
      const large = outgrowsKeepalive(e);
      // pendingDisk: an outside write is waiting for a drag or typing to end, so a save now would be
      // refused (it goes out on the version before that write).
      if (large || conflict.current || pendingDisk.current || atRisk(e)) ev.preventDefault();
      if (large && !holding() && e !== inflight.current) void save();
    };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('pagehide', onHide);
      stopReturns();
      window.removeEventListener('beforeunload', onBeforeUnload);
      gesture.current = false; // nothing is held once the editor is gone
      typingRef.current = null;
      clearTimeout(saveTimer.current);
      if (editorFailed.has(project)) return dropRecovery(project); // closed by a throw: see editorFailed
      const e = editRef.current;
      if (!dirty.current || !e) return;
      void keepUnlessSaved(project, () => draftOf(e), conflict.current ? undefined : save()).then((kept) => {
        if (kept) onUnsavedRef.current?.(project);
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

  // A text just selected (on the video, the lane, a list) shows its properties where they share a place with
  // the media; a folded dock stays folded, and Chat keeps its tab.
  const revealProps = ws?.revealProps;
  const selectedText = selection?.kind === 'text' ? selection.id : null;
  useEffect(() => {
    if (selectedText) revealProps?.(false);
  }, [selectedText, revealProps]);
  // A project with no clips yet opens on its footage (once per opening).
  const revealMedia = ws?.revealMedia;
  const opened = useRef(false);
  useEffect(() => {
    if (!edit || opened.current) return;
    opened.current = true;
    if (!edit.clips.length) revealMedia?.();
  }, [edit, revealMedia]);

  useEffect(() => {
    try {
      localStorage.setItem('studio.guides', guides ? '1' : '0');
    } catch {}
  }, [guides]);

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

  // A clip goes with its texts (one undo step); a text goes alone.
  const deleteSelected = useCallback(() => {
    const s = selRef.current;
    if (!s) return;
    update((e) => (s.kind === 'clip' ? deleteClip(e, s.id) : removeText(e, s.id)));
    setSelection(null);
  }, [update]);

  const duplicateSelected = useCallback(() => {
    const s = selRef.current;
    if (!s) return;
    const id = newId(s.kind === 'clip' ? 'c' : 't');
    if (s.kind === 'clip' && editRef.current) copyMuted(project, editRef.current, s.id, id);
    update((e) => (s.kind === 'clip' ? duplicateClip(e, s.id, id, () => newId('t')) : duplicateText(e, s.id, id)));
    setSelection({kind: s.kind, id});
  }, [update, project]);

  // The T button: a 2 s caption at the playhead, stuck to the clip there, with typing open. The add
  // and the typing are one undo step.
  const addCaptionAtPlayhead = useCallback(() => {
    const e = editRef.current;
    if (!e || !e.clips.length) return;
    const id = newId('t');
    update((ed) => addText(ed, 'caption', id, {at: Math.min(frameRef.current, totalFrames(ed) - 1)}), {group: `type:${id}`});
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
    update((ed) => addText(ed, kind, id, {clip: clipId}));
    setSelection({kind: 'text', id});
  }, [update]);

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

  // [ and ]: the selected text starts / ends at the playhead (the playhead's frame included).
  const trimTextTo = useCallback((side: 'start' | 'end') => {
    const s = selRef.current;
    const e = editRef.current;
    const t = s?.kind === 'text' ? e?.texts.find((x) => x.id === s.id) : undefined;
    if (!e || !t) return;
    const w = laneSpan(e, t);
    const end = w.from + Math.max(1, w.len);
    const f = frameRef.current;
    if (side === 'start' && f < end) update((ed) => retimeText(ed, t.id, f, end - f));
    if (side === 'end' && f >= w.from) update((ed) => retimeText(ed, t.id, w.from, f - w.from + 1));
  }, [update]);

  // A jump (↑ ↓ Home End, or a time typed in the transport) pauses there. Only the playhead moves.
  const jumpTo = useCallback((f: number): void => {
    pausePlayback();
    seekTo(f);
  }, [pausePlayback, seekTo]);

  // Keyboard. Nothing here while focus is in a field or the typing box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Nor for a key already handled or part of a composition, nor behind an open dialog (after a click in one the
      // focus is on the page, so its keys come here).
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open], [role="dialog"]')) return;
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
        setKeyboardOpen(true);
      } else if (e.key === 'Escape') {
        if (typingRef.current) finishTyping(); // e.g. the typing box lost focus mid-composition
        else setSelection(null);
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
      } else if (e.key === '[' || e.key === ']') {
        trimTextTo(e.key === '[' ? 'start' : 'end');
      } else if (e.key.startsWith('Arrow') && e.altKey) {
        e.preventDefault();
        const n = e.shiftKey ? 10 : 1;
        nudge(e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0, e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const p = player.current;
        if (p) p.seekTo(Math.max(0, p.getCurrentFrame() + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1)));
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
  }, [undo, redo, deleteSelected, duplicateSelected, splitAtPlayhead, startTyping, finishTyping, addCaptionAtPlayhead, trimTextTo, nudge, togglePlay, jumpTo]);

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
        <DockBar ws={ws} selected={false} />
        <SideTabs ws={ws} />
        <aside className="assets" />
        <section className="stage">
          <div className="empty">{error ?? 'loading…'}</div>
        </section>
        <aside className="inspector" />
        <section className="timeline" />
        {exportSlot
          ? createPortal(
              <div className="export-ctl">
                <button className="primary export-btn" disabled title={error ? "The project couldn't be loaded" : 'Loading the project'}>
                  <IconExport />
                  Export
                </button>
              </div>,
              exportSlot,
            )
          : null}
      </div>
    );

  const duration = totalFrames(edit);
  const seek = seekTo;
  const openVersions = async () => {
    pausePlayback();
    if (!canLeave() || !(await save()) || dirty.current || !alive.current) return;
    setVersionsBase(editRef.current);
  };
  // A frame export draws the playhead and the cut as they were at the click, once that cut is saved.
  const captureFrame = async (): Promise<FrameCut | null> => {
    const doc = editRef.current ?? edit;
    const at = Math.min(totalFrames(doc) - 1, player.current?.getCurrentFrame() ?? frameRef.current);
    const maskQuestion = maskExportQuestion(doc, at);
    if (maskQuestion && !window.confirm(maskQuestion)) return null;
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
      setSelection({kind: 'clip', id: cut.id});
      requestAnimationFrame(() => {
        if (alive.current && editRef.current === cut.edit) seekTo(cut.frame);
      });
      if (range?.replace?.blur?.length) flash('Shot replaced. Check the privacy masks on this recording.', 5500, true);
    } catch (err) {
      if (!(err instanceof InvalidSourceRange)) throw err;
      flash(err.message, 4500, true);
    }
  };

  const firstCut = () => ask('Propose a first cut for this vertical reel using the available clips and the brief in my project notes. Start with a strong hook, keep the camera sound and attach any labels to their shots.');
  const audio = exportAudio(edit);
  const exportCtl = (
    <ExportControls project={project} empty={!edit.clips.length} audio={audio}
      saveCut={async () => {
        const maskQuestion = !conflict.current ? maskExportQuestion(editRef.current ?? edit) : null;
        if (maskQuestion && !window.confirm(maskQuestion)) return null;
        if (conflict.current) {
          flash('Choose the disk version or keep your changes before exporting.', 4000, true);
          return null;
        }
        // A held last frame can be deliberate, so this asks and changes nothing.
        const shortWarning = editRef.current && shortRecordingWarning(editRef.current, media);
        if (shortWarning && !window.confirm(shortWarning)) return null;
        if (!(await save()) || !alive.current || dirty.current) return null;
        if (audio.silent) flash(audio.label, 6000, true);
        return savedHash.current;
      }} />
  );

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
        {error ? <div className="banner error">{error}</div> : null}
        <SoundtrackAlert project={project} edit={edit} onOpen={() => { setSelection(null); ws?.revealProps(true); }} />
        {toast ? <div className={toastWarn ? 'toast warn' : 'toast'}>{toast}</div> : null}
      </div>
      {/* The chat's place in this layout: App's ChatPanel (a sibling of this view, never inside it) is laid over it. */}
      <div className="ws-chat-slot" aria-hidden="true" />
      <DockBar ws={ws} selected={!!selection} />
      <SideTabs ws={ws} />

      <AssetPanel
        importVideos={importVideos}
        project={project}
        edit={edit}
        frame={frame}
        media={media}
        proxyMsg={proxyMsg}
        unreadable={unreadable}
        selectedId={selection?.kind === 'clip' ? selection.id : undefined}
        onPreview={pausePlayback}
        onAdd={addClip}
        onProxies={() => api.proxies(project).catch((e) => setError(e.message))}
        onRefresh={() => {
          refreshTimelineMedia(project);
          void api.project(project).then((response) => {
            showMedia(response);
            setRescans((n) => n + 1);
          }).catch(e => setError(e.message));
        }}
        onAddText={addTextTo}
        onAddCaption={addCaptionAtPlayhead}
        onStyle={(st: StyleName) => update((ed) => ({...ed, style: st}))}
        onFirstCut={firstCut}
        update={update}
      />

      <section className="stage">
        <div className="panel-head stage-head">
          {ws ? (
            <button
              type="button"
              className={`icon-btn ws-chat-btn ${ws.chatOpen ? 'on' : ''}`}
              aria-pressed={ws.chatOpen}
              onClick={() => ws.setChatOpen(!ws.chatOpen)}
              title={ws.chatOpen ? 'Hide Chat' : 'Show Chat'}
              aria-label="Chat panel"
            >
              <IconPanelLeft size={15} />
            </button>
          ) : null}
          <StageInfo edit={edit} selection={selection} frame={frame} onType={(id) => startTyping(id)} onProps={() => ws?.revealProps(true)} onAudio={showAudio} />
          {assistantBusy ? <span className="claude-busy" data-claude-busy>Assistant working…</span> : null}
          <div className="spacer" />
          <button
            type="button" className="version-trigger" aria-label="Saved versions"
            title={`${saveStatus} · Browse saved versions`} onClick={() => void openVersions()}
          >
            <IconHistory size={15}/><span>{saveStatus}</span>
          </button>
          <button
            type="button"
            className={`icon-btn ws-guides-btn ${guides ? 'on' : ''}`}
            aria-pressed={guides}
            onClick={() => setGuides((g) => !g)}
            title={guides ? 'Hide the safe-area guides' : 'Show the safe-area guides (where Instagram covers a Reel)'}
            aria-label="Safe-area guides"
          >
            <IconSafe size={15} />
          </button>
          <FrameExport project={project} empty={!edit.clips.length} capture={captureFrame} notify={flash} />
          <span className="muted small stage-count">{edit.clips.length} {edit.clips.length === 1 ? 'clip' : 'clips'}</span>
        </div>
        <div className="player-wrap">
          {edit.clips.length && inputProps ? <FrameLayer width={edit.width} height={edit.height} /> : null}
          {edit.clips.length && inputProps ? (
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
                controls={false}
                clickToPlay={false}
                doubleClickToFullscreen={false}
                spaceKeyToPlayOrPause={false}
                overflowVisible
                acknowledgeRemotionLicense
                /* Keep the audio output awake once the page has had a click or a key (Remotion's own option), as
                   editors do. Otherwise each play first waits for it to wake (about 0.45 s on Bluetooth
                   headphones) while the clip's video already runs, so the video plays ahead of the playhead and
                   shows footage past its out point until the next cut. */
                _experimentalKeepAudioContextAlive
                style={{height: '100%', aspectRatio: `${edit.width} / ${edit.height}`, maxWidth: '100%'}}
              />
              {guides ? <SafeGuides width={edit.width} height={edit.height} /> : null}
            </CanvasUIContext.Provider>
          ) : (
            <div className="player-empty">
              <p>{media.length
                ? 'Choose a recording in Media to mark a range, or use + to add a shot.'
                : 'Start with a recording. Import or drop your videos in Media.'}</p>
              {media.length ? (
                <button className="primary" onClick={firstCut} disabled={assistantBusy}>
                  <IconSparkle /> Suggest a first cut
                </button>
              ) : (
                <button className="primary" onClick={() => {
                  revealMedia?.();
                  ws?.setSide('media');
                  importVideos.current?.();
                }}>Import videos</button>
              )}
            </div>
          )}
        </div>
        <Transport player={playerObj} onToggle={togglePlay} onSeek={jumpTo} frame={frame} duration={edit.clips.length ? duration : 0} fps={edit.fps} playing={playing || waiting} width={edit.width} height={edit.height} />
      </section>

      <Inspector
        revealAudio={revealAudio}
        project={project}
        edit={edit}
        media={media}
        selection={selection}
        frame={frame}
        update={update}
        endGroup={endGroup}
        onSelect={setSelection}
        onAddText={addTextTo}
        onType={(id) => startTyping(id)}
      />

      <KeyboardGuideContext.Provider value={setKeyboardOpen}>
      <Timeline
        onAudio={showAudio}
        player={playerObj}
        edit={edit}
        mediaBySrc={mediaBySrc}
        project={project}
        selection={selection}
        frame={frame}
        onSelect={(s) => {
          setSelection(s);
          if (s?.kind === 'clip') seek(clipStart(edit, s.id));
        }}
        onSeek={seek}
        update={update}
        endGroup={endGroup}
        onType={(id) => startTyping(id)}
        onAddCaption={addCaptionAtPlayhead}
        onGesture={onGesture}
        flash={flashIds}
        onUndo={undo}
        onRedo={redo}
        canUndo={past.current.length > 0} // every change to the stacks comes with a new edit, so this re-renders
        canRedo={future.current.length > 0}
        onSplit={splitAtPlayhead}
        onDelete={deleteSelected}
        onDuplicate={duplicateSelected}
        compact={ws?.compact}
        onToggleCompact={ws?.toggleCompact}
      />
      </KeyboardGuideContext.Provider>
      {keyboardOpen ? <KeyboardGuide onClose={() => setKeyboardOpen(false)} /> : null}
      {exportSlot ? createPortal(exportCtl, exportSlot) : null}
      {versionsBase && <VersionHistory project={project} current={versionsBase} media={media}
        base={savedHash.current} stale={versionsBase !== edit || !!banner}
        onClose={() => setVersionsBase(null)}
        onRestore={async version => {
          await applyReviewed(versionsBase, version);
          flash('Version restored. Undo brings back your cut.');
        }}/>}
    </div>
  );
};
