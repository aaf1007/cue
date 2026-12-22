import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {PlayerRef} from '@remotion/player';
import type {EditDoc, MediaInfo, VersionList} from '../../shared/types.ts';
import {ExportHistory} from './ExportHistory.tsx';
import {api} from '../api.ts';
import type {VersionJump} from '../versionCompare.ts';
import {CutPlayer} from './CutPlayer.tsx';
import {VersionChanges} from './VersionChanges.tsx';

type Props = {
  project: string;
  current: EditDoc;
  media: MediaInfo[];
  stale: boolean;
  onClose: () => void;
  onRestore: (version: EditDoc) => Promise<void>;
};

const when = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit'});
const precise = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3});
const sameSecond = (stamp: number, other?: number): boolean => other !== undefined && Math.floor(stamp / 1000) === Math.floor(other / 1000);
const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

export function VersionHistory({project, current, media, stale, onClose, onRestore}: Props): React.ReactPortal {
  const dialog = useRef<HTMLDialogElement>(null);
  const exportsButton = useRef<HTMLButtonElement>(null);
  const player = useRef<PlayerRef>(null);
  const frame = useRef<number | null>(null);
  const [list, setList] = useState<VersionList | null>(null);
  const [stamp, setStamp] = useState<number>();
  const [candidate, setCandidate] = useState<EditDoc>();
  const [showCurrent, setShowCurrent] = useState(false);
  const [showExports, setShowExports] = useState(false);
  const [error, setError] = useState('');
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    let active = true;
    const modal = dialog.current!;
    modal.showModal();
    void api.versions(project).then(result => {
      if (!active) return;
      setList(result);
      setStamp(result.versions[0]?.stamp);
    }).catch(err => {if (active) setError(message(err));});
    return () => {active = false; modal.close();};
  }, [project]);

  useEffect(() => {
    if (!stamp) return;
    let active = true;
    void api.version(project, stamp).then(edit => {
      if (active) setCandidate(edit);
    }).catch(err => {if (active) setError(message(err));});
    return () => {active = false;};
  }, [project, stamp]);

  const selected = list?.versions.find(item => item.stamp === stamp);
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
            project={project} edit={preview} media={media} start={start}/>
            : <span>{error ? 'Preview unavailable' : 'Loading preview…'}</span>}
        </div>
        <div className="review-meta">
          {empty ? <p>No earlier cuts yet. Previous versions appear here as you edit.</p> : <>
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
                <button key={item.stamp} disabled={restoring} aria-pressed={stamp === item.stamp}
                  onClick={() => {
                    if (stamp !== item.stamp) {
                      setCandidate(undefined);
                      setError('');
                      setStamp(item.stamp);
                      frame.current = null;
                    }
                    setShowCurrent(false);
                  }}>
                  <time dateTime={new Date(item.stamp).toISOString()}>
                    {(sameSecond(item.stamp, entries[i-1]?.stamp) || sameSecond(item.stamp, entries[i+1]?.stamp) ? precise : when).format(item.stamp)}
                  </time>
                  <small>{item.seconds.toFixed(1)} s · {item.clips} {item.clips === 1 ? 'clip' : 'clips'} · {item.texts} {item.texts === 1 ? 'text' : 'texts'}</small>
                  <span title={item.summary}>{item.summary}</span>
                </button>
              ))}
            </div>
            {selected && <p className="version-change">{(selected.frame / current.fps).toFixed(2)} s · {selected.summary}</p>}
            {!stale && (candidate || !error) && <VersionChanges key={stamp} current={current} saved={candidate}
              disabled={restoring} onJump={jump}/>}
            <p>Restoring replaces the current edit. You can undo it in one step.</p>
          </>}
          {!!list?.skipped && <p>Some versions could not be read.</p>}
          {stale ? <div className="msg error" role="alert">The current cut changed. Reopen saved versions to compare it again.</div>
            : error && <div className="msg error" role="alert">{error}</div>}
          <div className="row">
            <button onClick={onClose} disabled={restoring}>Back</button>
            {!empty && <button className="primary" disabled={!candidate || stale || showCurrent || restoring}
              onClick={() => void restore()}>{restoring ? 'Restoring…' : 'Restore version'}</button>}
          </div>
        </div>
      </div>
      {showExports && <ExportHistory project={project}
        onClose={() => {setShowExports(false); exportsButton.current?.focus();}}/>}
    </dialog>, document.body,
  );
}
