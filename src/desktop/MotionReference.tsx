import React, {useEffect, useEffectEvent, useLayoutEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import type {DesktopMedia} from '../../shared/desktopLibrary.ts';
import {motionParts, type MotionBrief, type MotionPart} from '../../shared/motionBrief.ts';
import {selectedSampleTimes, type Storyboard as Board} from '../../shared/storyboard.ts';
import {desktopApi} from './api.ts';
import {libraryUrl} from './libraryUrl.ts';
import {motionBoard, type BoardResult} from './motionBoardApi.ts';
import {Storyboard} from './Storyboard.tsx';
import {StyleReferencePicker} from './StyleReferencePicker.tsx';
import './storyboard.css';

type Props = {
  inline?:boolean; display?:HTMLElement|null; compare?:boolean; focusShot?:number;
  project:string; video:string; base:string; usedSources:ReadonlySet<string>;
  reference?:string; brief:MotionBrief; allowFrames:boolean; disabled:boolean;
  onChange:(reference:string|undefined, brief:MotionBrief, board?:Board) => void;
  onBusy:(busy:boolean) => void;
  onSeek?:(seconds:number) => void;
  onViewShot?:(shot:number)=>void;
};

const labels:Record<MotionPart,string> = {
  timing:'Cut timing',movement:'Movement',layout:'Layout',typography:'Type placement',palette:'Colors',sound:'Sound timing',
};
const changed = 'The reference changed or is no longer available. Choose it again.';
const reset = (brief:MotionBrief):MotionBrief => ({...brief,starts:undefined,stills:[],referenceRevision:undefined});

type Review = BoardResult & {key:string;source:string;file:DesktopMedia};

export function MotionReference({inline,display,compare,focusShot,project,video,base,usedSources,reference,brief,allowFrames,disabled,onChange,onBusy,onSeek,onViewShot}:Props):
  React.ReactElement {
  const [review,setReview] = useState<Review>();
  const [issue,setIssue] = useState('');
  const [retry,setRetry] = useState(0);
  const [importing,setImporting] = useState(false);
  const [measuring,setMeasuring] = useState(false);
  const source = JSON.stringify([project,video,base,reference]);
  const key = JSON.stringify([source,brief.starts]);
  const busy = importing || measuring;
  const board = review?.key === key ? review.storyboard : undefined;
  const notify = useEffectEvent((value:boolean) => onBusy(value));
  useLayoutEffect(() => { notify(busy); },[busy]);
  useLayoutEffect(() => () => notify(false),[]);

  function choose(id?:string):void {
    setIssue('');
    setReview(undefined);
    onChange(id,reset(brief));
  }

  // A user can edit the brief while the decoder runs. Merge the measurements
  // into the latest text and settings without reviving an old still selection.
  const invalidate = useEffectEvent(() => {
    setReview(undefined);
    setIssue(changed);
    onChange(undefined,reset(brief));
  });
  const accept = useEffectEvent((request:string,result:BoardResult,media:DesktopMedia[]) => {
    if (request !== key || !reference) return;
    const file = media.find(item => item.projectId === project && item.id === reference);
    if (!file || file.missing || file.protected || file.unverified || usedSources.has(file.src) ||
        !result.sourceRevision || result.sourceRevision !== file.sourceRevision ||
        (brief.referenceRevision && result.sourceRevision !== brief.referenceRevision)) {
      invalidate();
      return;
    }
    const stills = allowFrames && brief.referenceRevision === result.sourceRevision ? brief.stills : [];
    selectedSampleTimes(result.storyboard,stills);
    setReview({key,source,file,...result});
    onChange(reference,{...brief,stills,referenceRevision:result.sourceRevision},result.storyboard);
  });
  const fail = useEffectEvent((error:unknown) => {
    setReview(undefined);
    setIssue(error instanceof Error ? error.message : 'Couldn’t measure the reference. Try again.');
    onChange(reference,{...brief,stills:[]});
  });

  useLayoutEffect(() => {
    if (!reference) {
      setMeasuring(false);
      setReview(undefined);
      return;
    }
    const controller = new AbortController();
    const {signal} = controller;
    setIssue('');
    setMeasuring(true);
    void motionBoard({project:video,base,reference,starts:brief.starts},signal).then(async result => {
      signal.throwIfAborted();
      const files = await desktopApi.media(project,signal);
      if (!signal.aborted) accept(key,result,files);
    }).catch(error => {
      if (!signal.aborted) fail(error);
    }).finally(() => {
      if (!signal.aborted) setMeasuring(false);
    });
    return () => controller.abort();
  },[key,retry]);

  useLayoutEffect(() => {
    if (!allowFrames && brief.stills.length) onChange(reference,{...brief,stills:[]},board);
  },[allowFrames,brief.stills.length]);

  // Recheck a relink or a privacy change made in a different window before
  // continuing to display the previous file. Generation checks again on disk.
  const used = !!review && usedSources.has(review.file.src);
  useEffect(() => {
    if (!review || review.key !== key) return;
    if (used || review.sourceRevision !== brief.referenceRevision) {
      invalidate();
      return;
    }
    const sourceRevision = review.sourceRevision;
    const controller = new AbortController();
    const {signal} = controller;
    function check():void {
      void desktopApi.media(project,signal).then(files => {
        if (!signal.aborted && !files.some(item => item.id === reference && item.projectId === project &&
            item.sourceRevision === sourceRevision && !item.missing && !item.unverified && !item.protected)) invalidate();
      }).catch(() => { if (!signal.aborted) invalidate(); });
    }
    window.addEventListener('focus',check,{signal});
    return () => controller.abort();
  },[review,key,used,brief.referenceRevision]);

  const stills = allowFrames ? brief.stills : [];
  const update = (patch:Partial<MotionBrief>) => onChange(reference,{...brief,stills,...patch},board);
  const followUp = inline && compare;
  const resetCuts = !compare && reference && brief.starts && <button className="mr-reset" type="button" disabled={disabled || busy}
    onClick={() => onChange(reference,{...brief,starts:undefined,stills:[]})}>Restore detected cuts</button>;
  const sharing = followUp ? 'Choose stills for this message only. The draft keeps its reference and cuts.' : stills.length ? (brief.parts.length ? 'Measurements and ' : '') + stills.length +
    (stills.length === 1 ? ' selected still.' : ' selected stills.') : brief.parts.length ?
      'Measurements only.' : 'No measurements or stills selected.';
  const reviewer = review && !used && review.source === source && review.sourceRevision === brief.referenceRevision && <details key={source} open={!!display || compare}>
        <summary>Review {review.storyboard.shots.length} {review.storyboard.shots.length === 1 ? 'shot' : 'shots'}
          {allowFrames && ' and choose stills'}</summary>
        <Storyboard inline={inline && !!display} lockCuts={compare} onViewShot={onViewShot} storyboard={review.storyboard} focusShot={focusShot} src={libraryUrl(review.file)} disabled={disabled || busy}
          allowFrames={allowFrames} selected={stills} onSelected={frames => update({stills:frames})} onSeek={onSeek}
          onChange={starts => onChange(reference,{...brief,starts,stills:[]})}/>
        {resetCuts}
      </details>;
  return <div className="cue-motion-reference">
    {!followUp && <fieldset disabled={disabled || compare}>
      <StyleReferencePicker key={project} project={project} usedSources={usedSources} cuts={[]} enabled local allowFrames={false}
        needsReference={false} value={reference ? {kind:'file',id:reference,frames:false} : undefined}
        importing={importing} onImport={setImporting} onChange={item => choose(item?.kind === 'file' ? item.id : undefined)}/>
    </fieldset>}
    {issue && <div className="mr-issue" role="alert">{issue}
      {reference && <button type="button" disabled={disabled || busy} onClick={() => setRetry(retry+1)}>Retry</button>}
      {resetCuts}
    </div>}
    {reference && <>
      {!followUp && <fieldset className="mr-parts" disabled={disabled || importing || compare}>
        <legend>What to match</legend>
        <div>{motionParts.map(part => <label key={part}>
          <input type="checkbox" value={part} checked={brief.parts.includes(part)}
            onChange={event => update({parts:event.currentTarget.checked ?
              [...brief.parts,part] : brief.parts.filter(value => value !== part)})}/>{labels[part]}
        </label>)}</div>
      </fieldset>}
      <small>{sharing} Video and audio stay on this Mac.</small>
      {!allowFrames && <small>To choose reference images, turn on Allow frame sharing in Settings → Agent.</small>}
      {measuring && <div role="status">{brief.starts ? 'Remeasuring your cuts…' : 'Measuring shots on this Mac…'}</div>}
      {reviewer && (display ? createPortal(reviewer,display) : reviewer)}
    </>}
  </div>;
}
