import React, {useMemo, useRef, useState} from 'react';
import type {PlayerRef} from '@remotion/player';
import type {StudioModel} from '../../shared/assistant.ts';
import {reviewMoments} from '../../shared/comparison.ts';
import {ReferenceReview} from './ReferenceReview.tsx';
import type {DesktopMedia} from '../../shared/desktopLibrary.ts';
import {timelineFrames, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {CutPlayer} from '../components/CutPlayer.tsx';
import {IconClose} from '../components/icons.tsx';
import {initialReviewMoment, reviewLoop, type Turn} from './agentChat.ts';
import {desktopApi} from './api.ts';
import {useDesktopDialog} from './useDesktopDialog.ts';

export const providerName = (model: StudioModel): string => model.provider === 'Claude' ? 'Claude Code' : 'Codex';
export const messageOf = (error: unknown): string => error instanceof Error ? error.message : 'Something went wrong. Try again.';
export const revoke = (id: string): void => {
  // Never reuse a token even if the service is offline. Unused tokens expire on the server.
  void desktopApi.revoke(id).catch(() => {});
};

type DialogProps = {title: string; onClose: () => void; children: React.ReactNode; className?: string; busy?: boolean};

export function ChatDialog({title, onClose, children, className = '', busy}: DialogProps): React.ReactElement {
  const dialog = useDesktopDialog({busy, onClose});
  return <dialog {...dialog} className={'cue-chat-dialog ' + className} aria-label={title}>
    <div className="cue-dialog-title">
      <b>{title}</b>
      <button type="button" className="cue-icon" disabled={busy} aria-label="Close" onClick={onClose}><IconClose/></button>
    </div>
    {children}
  </dialog>;
}

export type Comparison = {item: Turn; example?:DesktopMedia; before: EditDoc; after: EditDoc; media: MediaInfo[]; openingChanges?:string[]};

type ComparisonProps = {comparison: Comparison; busy: boolean; onClose: () => void; onApply: () => void};

export function ComparisonDialog({comparison, busy, onClose, onApply}: ComparisonProps): React.ReactElement {
  const {item, before, after, media, example, openingChanges} = comparison;
  const moments = useMemo(() => {
    const insert=openingChanges && after.clips[0]?.visuals?.[0];
    if (!insert) return reviewMoments(before,after);
    return [
      {frame:0,label:insert.kind==='punch' ? 'Closer framing' : 'Glimpse of shot 2'},
      {frame:insert.frames,label:insert.kind==='punch' ? 'Original framing' : 'Return to shot 1'},
    ];
  }, [before, after, openingChanges]);
  const player = useRef<PlayerRef>(null);
  const [current, setCurrent] = useState(false);
  const [selected, setSelected] = useState(() => initialReviewMoment(moments, item.target));
  const [frame, setFrame] = useState(selected?.frame ?? 0);
  const [looping, setLooping] = useState(true);
  const edit = current ? before : after;
  const duration = timelineFrames(edit);
  const bounds = reviewLoop(openingChanges && item.range ? {from:0,len:item.range.to} : selected?.range, duration);
  const show = (original: boolean): void => {
    if (current === original) return;
    player.current?.pause();
    setFrame(player.current?.getCurrentFrame() ?? frame);
    setCurrent(original);
  };
  const paired = example && item.example && Array.isArray(item.example.lengths) && item.example.lengths.every(v => Number.isSafeInteger(v) && v>0) && frame < duration;
  return <ChatDialog className={'cut-review' + (paired ? ' reference-pair' : '')}
    title={openingChanges ? 'Editor · Try this opening' : item.plan!.title} onClose={onClose} busy={busy}>
    <div className="review-body">
      <div className="review-player">
        {paired ? <ReferenceReview key={String(current)} player={player} project={item.project} edit={edit} media={media}
          start={frame} reference={example} lengths={item.example!.lengths} referenceFps={item.example!.referenceFps}/> : frame >= duration ? <span>{duration ? 'No frame at this time' : 'Empty cut'}</span> :
          <CutPlayer key={String(current)} player={player} project={item.project} edit={edit} media={media} start={frame}
            loopRange={looping ? bounds : undefined}/>}
      </div>
      <div className="review-meta">
        <div className="review-tabs">
          <button aria-pressed={current} onClick={() => show(true)}>Current</button>
          <button aria-pressed={!current} onClick={() => show(false)}>Proposed</button>
        </div>
        <p>{edit.clips.length} clip{edit.clips.length === 1 ? '' : 's'} · {(duration / edit.fps).toFixed(2)} s</p>
        {bounds && <label><input type="checkbox" checked={looping} onChange={event => {
          player.current?.pause();
          setLooping(event.target.checked);
        }}/> {openingChanges ? 'Loop opening' : 'Loop drawing range'}</label>}
        {!!moments.length && <div className="review-moments">
          <b>Jump to a change</b>
          {moments.map((moment, index) => <button key={index} title={moment.label} onClick={() => {
            player.current?.pause();
            setSelected(moment);
            setFrame(moment.frame);
            if (moment.frame < duration) player.current?.seekTo(moment.frame);
          }}>
            <time>{(moment.frame / edit.fps).toFixed(2)}s</time><span>{moment.label}</span>
          </button>)}
        </div>}
        <ul>{(openingChanges ?? item.plan!.changes).map((change, index) => <li key={index}>{change}</li>)}</ul>
        <div className="row">
          <button className="cue-pill" disabled={busy} onClick={onClose}>{openingChanges ? 'Discard' : 'Back'}</button>
          <button className="cue-pill cue-primary" disabled={busy} onClick={onApply}>{busy ? 'Applying…' : openingChanges ? 'Keep opening' : 'Apply'}</button>
        </div>
      </div>
    </div>
  </ChatDialog>;
}
