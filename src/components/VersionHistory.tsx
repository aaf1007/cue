import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {KeepCut} from './KeepCut.tsx';
import {HttpError} from '../api.ts';
import {canon} from '../util.ts';
import type {SavedCut} from '../../shared/keptCuts.ts';
import type {PlayerRef} from '@remotion/player';
import type {EditDoc, MediaInfo, VersionList} from '../../shared/types.ts';
import {ExportHistory} from './ExportHistory.tsx';
import {api} from '../api.ts';
import type {VersionJump} from '../versionCompare.ts';
import {CutPlayer} from './CutPlayer.tsx';
import {VersionChanges} from './VersionChanges.tsx';

type SavedList = Omit<VersionList, 'versions'> & {versions: SavedCut[]; skippedNamed: number};
type Props = {
  project: string;
  current: EditDoc;
  base: string; // the hash of `current` on disk
  media: MediaInfo[];
  stale: boolean;
  onClose: () => void;
  onRestore: (version: EditDoc) => Promise<void>;
};

const when = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit'});
const precise = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3});
const sameSecond = (stamp: number, other?: number): boolean => other !== undefined && Math.floor(stamp / 1000) === Math.floor(other / 1000);
const message = (error: unknown): string => error instanceof Error ? error.message : String(error);
// A named and an automatic version can have the same time, as after two copies of a project are combined.
const entryKey = (item: SavedCut): string => `${item.name ? 'named' : 'automatic'}-${item.stamp}`;

export function VersionHistory({project, current, base, media, stale, onClose, onRestore}: Props): React.ReactPortal {
  const dialog = useRef<HTMLDialogElement>(null);
  const exportsButton = useRef<HTMLButtonElement>(null);
  const player = useRef<PlayerRef>(null);
  const frame = useRef<number | null>(null);
  const [list, setList] = useState<SavedList | null>(null);
  const [stamp, setStamp] = useState<string>(); // the selected entry's entryKey
  const [candidate, setCandidate] = useState<EditDoc>();
  const [showCurrent, setShowCurrent] = useState(false);
  const [showExports, setShowExports] = useState(false);
  const [error, setError] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [status, setStatus] = useState(''); // what was last kept or removed by name
  const [unread, setUnread] = useState<string[]>([]); // a list that failed, whatever is selected since
  const selection = useRef(stamp); // for an answer that comes after another entry was picked
  selection.current = stamp;

  useEffect(() => {
    let active = true;
    const modal = dialog.current!;
    modal.showModal();
    // Either list shows without the other.
    const failed = (kind: string) => (err: unknown): {versions: never[]; skipped: number} => {
      const reason = message(err);
      if (active) setUnread(before => [...before, reason.startsWith(kind) ? reason : `${kind} could not be read. ${reason}`]);
      return {versions: [], skipped: 0};
    };
    void Promise.all([
      api.versions(project).catch(failed('Automatic versions')),
      api.keptCuts(project).catch(failed('Named cuts')),
    ]).then(([automatic, named]) => {
      if (!active) return;
      const first: SavedCut | undefined = automatic.versions[0] ?? named.versions[0];
      setList({versions: [...named.versions, ...automatic.versions], skipped: automatic.skipped, skippedNamed: named.skipped});
      setStamp(first && entryKey(first));
    });
    return () => {active = false; modal.close();};
  }, [project]);

  const selected = list?.versions.find(item => entryKey(item) === stamp);
  const time = selected?.stamp;
  const isNamed = !!selected?.name;
  // Unlike the automatic history, named cuts can include the current one. Restoring it would only add an empty undo step.
  const isCurrent = isNamed && !!candidate && canon(candidate) === canon(current);
  useEffect(() => {
    if (!time) return;
    let active = true;
    void (isNamed ? api.keptCut(project, time) : api.version(project, time)).then(edit => {
      if (active) setCandidate(edit);
    }).catch(err => {if (active) setError(message(err));});
    return () => {active = false;};
  }, [project, time, isNamed]);

  const start = frame.current ?? selected?.frame ?? 0;
  const empty = list?.versions.length === 0;
  const preview = showCurrent || empty ? current : candidate;
  const jump = ({inCurrent, frame: target}: VersionJump): void => {
    player.current?.pause();
    if (inCurrent === showCurrent) {
      player.current?.seekTo(target);
      return;
    }
    frame.current = target;
    setShowCurrent(inCurrent);
  };
  const restore = async () => {
    if (!candidate || stale || restoring || showCurrent) return;
    player.current?.pause();
    setRestoring(true);
    try {
      await onRestore(candidate);
      onClose();
    } catch (err) {
      setError(message(err));
      setRestoring(false);
    }
  };
  const select = (key: string | undefined): void => {
    setCandidate(undefined);
    setError('');
    setStamp(key);
    frame.current = null;
  };
  const remove = async (button: HTMLButtonElement): Promise<void> => {
    if (removing || !list || !selected?.name) return;
    const {name} = selected;
    if (!window.confirm(`Remove the named cut “${name}”? You cannot undo this.\n\nYour original footage, the current cut and the automatic versions stay.`)) return;
    const key = entryKey(selected);
    const index = list.versions.indexOf(selected);
    const next: SavedCut | undefined = list.versions[index + 1] ?? list.versions[index - 1];
    setRemoving(true);
    setError('');
    setStatus('');
    try {
      await api.removeKeptCut(project, selected);
      setStatus(`Removed “${name}”.`);
      setList(before => before && {...before, versions: before.versions.filter(item => entryKey(item) !== key)});
      if (selection.current === key) {
        // The button goes with its cut. Keep the keyboard in the dialog, on the entry that takes over.
        const entry = dialog.current?.querySelector('.version-list [aria-pressed=true]');
        const target = entry?.nextElementSibling ?? entry?.previousElementSibling ?? dialog.current?.querySelector('.keep-cut button');
        if (document.activeElement === button && target instanceof HTMLElement) target.focus();
        select(next && entryKey(next));
      }
    } catch (err) {
      setError(err instanceof HttpError ? `“${name}” was not removed. ${err.message}`
        : `Cue did not answer, so “${name}” may still be there. Check that Cue is running, then reopen saved versions.`);
    }
    setRemoving(false);
  };
  return createPortal(
    <dialog ref={dialog} className="cut-review versions" aria-label="Saved versions"
      onCancel={e => {e.preventDefault(); if (!restoring) onClose();}} onKeyDown={e => e.stopPropagation()}>
      <div className="review-top">
        <b>Saved versions</b>
        <button ref={exportsButton} className="exports-trigger" aria-haspopup="dialog" disabled={restoring}
          onClick={() => {player.current?.pause(); setShowExports(true);}}>Exports</button>
        <button aria-label="Close versions" disabled={restoring} onClick={onClose}>×</button>
      </div>
      <div className="review-body">
        <div className="review-player">
          {preview ? <CutPlayer key={showCurrent ? 'current' : stamp} player={player}
            project={project} edit={preview} media={media} start={start} spaceKeyToPlayOrPause={false}/>
            : <span>{error ? 'Preview unavailable' : 'Loading preview…'}</span>}
        </div>
        <div className="review-meta">
          <KeepCut project={project} base={base} disabled={!list || stale || restoring} status={status} onStatus={setStatus} onKept={cut => {
            setList(before => before && {...before, versions: [cut, ...before.versions]});
            setStamp(before => before ?? entryKey(cut));
          }}/>
          {empty ? !unread.length && <p>No earlier cuts yet. Previous versions appear here as you edit.</p> : <>
            <div className="review-tabs">
              {['Current cut', 'Saved version'].map((label, index) => (
                <button key={label} aria-pressed={showCurrent === (index === 0)} disabled={!candidate || restoring}
                  onClick={() => {
                    frame.current = player.current?.getCurrentFrame() ?? start;
                    setShowCurrent(index === 0);
                  }}>{label}</button>
              ))}
            </div>
            <div className="version-list" aria-label="Earlier cuts" role="group">
              {list?.versions.map((item, i, entries) => (
                <button key={entryKey(item)} disabled={restoring} aria-pressed={stamp === entryKey(item)}
                  onClick={() => {
                    if (stamp !== entryKey(item)) select(entryKey(item));
                    setShowCurrent(false);
                  }}>
                  {item.name && <b>{item.name}</b>}
                  <time dateTime={new Date(item.stamp).toISOString()}>
                    {(sameSecond(item.stamp, entries[i-1]?.stamp) || sameSecond(item.stamp, entries[i+1]?.stamp) ? precise : when).format(item.stamp)}
                  </time>
                  <small>{item.seconds.toFixed(1)} s · {item.clips} {item.clips === 1 ? 'clip' : 'clips'} · {item.texts} {item.texts === 1 ? 'text' : 'texts'}</small>
                  {!item.name && <span title={item.summary}>{item.summary}</span>}
                </button>
              ))}
            </div>
            {isNamed && candidate && <button type="button" className="danger remove-cut" aria-disabled={removing}
              disabled={stale || restoring || showCurrent} onClick={e => void remove(e.currentTarget)}>{removing ? 'Removing…' : 'Remove named cut…'}</button>}
            {selected && <p className="version-change">{(selected.frame / current.fps).toFixed(2)} s · {selected.summary}</p>}
            {!stale && (candidate || !error) && <VersionChanges key={stamp} current={current} saved={candidate}
              disabled={restoring} onJump={jump}/>}
            <p>Restoring replaces the current edit. You can undo it in one step.</p>
          </>}
          {!!list?.skipped && <p>Some versions could not be read.</p>}
          {!!list?.skippedNamed && <p>Some named cuts could not be read. Their files are still in this project’s .studio/kept folder.</p>}
          {unread.map(text => <div key={text} className="msg error" role="alert">{text}</div>)}
          {stale ? <div className="msg error" role="alert">The current cut changed. Reopen saved versions to compare it again.</div>
            : error && <div className="msg error" role="alert">{error}</div>}
          <div className="row">
            <button onClick={onClose} disabled={restoring}>Back</button>
            {!empty && <button className="primary" disabled={!candidate || stale || showCurrent || restoring || isCurrent}
              onClick={() => void restore()}>{restoring ? 'Restoring…' : isCurrent ? 'Same as current cut' : 'Restore version'}</button>}
          </div>
        </div>
      </div>
      {showExports && <ExportHistory project={project}
        onClose={() => {setShowExports(false); exportsButton.current?.focus();}}/>}
    </dialog>, document.body,
  );
}
