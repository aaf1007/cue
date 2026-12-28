import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {PlayerRef} from '@remotion/player';
import {CutPlayer} from './CutPlayer.tsx';
import type {Suggestion} from '../../shared/assistant.ts';
import {reviewMoments} from '../../shared/comparison.ts';
import {hasContent, totalFrames, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {api} from '../api.ts';
import {canon} from '../util.ts';
import {IconClose} from './icons.tsx';
import {SourcePoster} from './TimelineMedia.tsx';

type Props = {
  plan: Suggestion;
  onClose: () => void;
  onApply: () => Promise<void>;
};
type Comparison = {before: EditDoc; after: EditDoc; media: MediaInfo[]; stale: boolean};

export function ProposalPreview({plan, onClose, onApply}: Props): React.ReactPortal {
  const ref = useRef<HTMLDialogElement>(null);
  const player = useRef<PlayerRef>(null);
  const frame = useRef<number | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [original, setOriginal] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    let active = true;
    void Promise.all([api.turn(plan.project, plan.turn), api.project(plan.project)]).then(([{before, after}, current]) => {
      if (!after) throw new Error('The suggestion is incomplete. Ask again.');
      if (active) setComparison({before, after, media: current.media, stale: canon(before) !== canon(current.edit)});
    }).catch(err => {if (active) setError(String(err.message));});
    return () => {active = false; dialog.close();};
  }, [plan]);
  const doc = original ? comparison?.before : comparison?.after;
  const duration = doc ? totalFrames(doc) : 0;
  const moments = useMemo(() => comparison ? reviewMoments(comparison.before, comparison.after) : [], [comparison]);
  const start = frame.current ?? moments[0]?.frame ?? 0;
  const showVersion = (before: boolean) => {
    if (original === before) return;
    frame.current = player.current?.getCurrentFrame() ?? start;
    setOriginal(before);
  };
  return createPortal(
    <dialog ref={ref} className="cut-review" aria-label="Compare suggested edit" onCancel={e => {e.preventDefault(); if (!saving) onClose();}}
      onKeyDown={e => e.stopPropagation()}>
      <div className="review-top">
        <b>{plan.title}</b>
        <button className="icon-btn" onClick={onClose} disabled={saving} aria-label="Close review"><IconClose/></button>
      </div>
      <div className="review-body">
        <div className="review-player">
          {doc && comparison ? (
            <CutPlayer player={player} key={String(original)} project={plan.project} edit={doc} media={comparison.media} start={start}/>
          ) : <span>{error ? 'Preview unavailable' : 'Loading preview…'}</span>}
        </div>
        <div className="review-meta">
          <div className="review-tabs">
            {['Original', 'Proposed'].map((label, index) => <button key={label} aria-pressed={original === (index === 0)}
              onClick={() => showVersion(index === 0)}>{label}</button>)}
          </div>
          {doc && <p>{doc.clips.length} clips · {(hasContent(doc) ? duration / doc.fps : 0).toFixed(2)} s</p>}
          {doc && moments.length > 0 && <div className="review-moments">
            <b>Jump to a change</b>
            {moments.map((moment, i) => <button key={i} disabled={!hasContent(doc)} title={moment.label}
              onClick={() => {
                player.current?.pause();
                player.current?.seekTo(Math.min(moment.frame, duration - 1));
              }}>
              <time>{(moment.frame / doc.fps).toFixed(2)}s</time><span>{moment.label}</span>
            </button>)}
          </div>}
          <ul>{plan.changes.map((change, i) => <li key={i}>{change}</li>)}</ul>
          {comparison?.stale && <div className="msg error">Your cut changed since this suggestion. Ask for a new version before applying it.</div>}
          {error && <div className="msg error" role="alert">{error}</div>}
          <div className="row">
            <button onClick={onClose} disabled={saving}>Back</button>
            <button className="primary" disabled={!comparison || comparison.stale || saving}
              onClick={async () => {
                setSaving(true);
                try {await onApply(); onClose();}
                catch (err) {setError(err instanceof Error ? err.message : String(err)); setSaving(false);}
              }}>Apply</button>
          </div>
        </div>
      </div>
    </dialog>, document.body);
}

export function ProposalCard({plan, disabled, note, failed, preview, discard, apply}: {
  plan: Suggestion;
  disabled: boolean;
  note: string;
  failed: boolean;
  preview: () => void;
  discard: () => void;
  apply: () => void;
}): React.ReactElement {
  return <div className="suggestion" data-proposal={plan.turn}>
    <div className="row">
      {!!plan.posters?.length && <div className="proposal-thumbs">
        {plan.posters.map((frame, i) => <SourcePoster key={i} project={plan.project} {...frame}/>)}
      </div>}
      <div className="proposal-heading"><b>{plan.title}</b>{plan.summary && <span>{plan.summary}</span>}</div>
      <button className="icon-btn" disabled={disabled} title="Dismiss" aria-label="Dismiss suggestion" onClick={discard}><IconClose/></button>
    </div>
    <span>{plan.changes[0]}{plan.changes.length > 1 ? ' · +' + (plan.changes.length - 1) + ' more' : ''}</span>
    {note && <div className={failed ? 'msg error' : 'msg info'} role={failed ? 'alert' : 'status'}>{note}</div>}
    <div className="row">
      <button disabled={disabled} onClick={preview}>Preview</button>
      <button className="primary" disabled={disabled} onClick={apply}>Apply</button>
    </div>
  </div>;
}
