import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {PlayerRef} from '@remotion/player';
import type {EditDoc, MediaInfo, VersionList} from '../../shared/types.ts';
import {api} from '../api.ts';
import {reviewMoments} from '../../shared/comparison.ts';
import {CutPlayer} from './CutPlayer.tsx';

type Props = {
  project: string;
  current: EditDoc;
  media: MediaInfo[];
  stale: boolean;
  onClose: () => void;
  onRestore: (version: EditDoc) => Promise<void>;
};

const when = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit'});
const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

export function VersionHistory({project, current, media, stale, onClose, onRestore}: Props): React.ReactPortal {
  const dialog = useRef<HTMLDialogElement>(null);
  const player = useRef<PlayerRef>(null);
  const frame = useRef<number | null>(null);
  const [list, setList] = useState<VersionList | null>(null);
  const [stamp, setStamp] = useState<number>();
  const [candidate, setCandidate] = useState<EditDoc>();
  const [showCurrent, setShowCurrent] = useState(false);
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

  const moments = useMemo(() => candidate ? reviewMoments(current, candidate) : [], [current, candidate]);
  const start = frame.current ?? moments[0]?.frame ?? 0;
  const empty = list?.versions.length === 0;
  const preview = showCurrent || empty ? current : candidate;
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
              {list?.versions.map(item => (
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
                  <time dateTime={new Date(item.stamp).toISOString()}>{when.format(item.stamp)}</time>
                  <small>{item.seconds.toFixed(1)} s · {item.clips} {item.clips === 1 ? 'clip' : 'clips'} · {item.texts} {item.texts === 1 ? 'text' : 'texts'}</small>
                  <span title={item.summary}>{item.summary}</span>
                </button>
              ))}
            </div>
            {moments.length > 0 && <p className="version-change">First change at {(moments[0].frame / current.fps).toFixed(2)} s · {moments[0].label}</p>}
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
    </dialog>, document.body,
  );
}
