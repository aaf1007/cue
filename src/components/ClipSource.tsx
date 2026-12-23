// The clip panel's source controls: which recording a shot plays, and a one-frame slip within it.
import React, {useState} from 'react';
import type {Clip, MediaInfo} from '../../shared/types.ts';
import {InvalidSourceRange, replaceSource, slippedIn, slipSource} from '../mediaEdit.ts';
import type {Update} from './EditView.tsx';

type PickerProps = {clip: Clip; media: MediaInfo[]; update: Update};

export function SourcePicker({clip, media, update}: PickerProps): React.ReactElement {
  const [refused, setRefused] = useState<{clip: Clip; reason: string} | null>(null);
  const [swappedTo, setSwappedTo] = useState('');
  const replace = (src: string): void => {
    const recording = media.find(item => item.src === src);
    if (!recording) return;
    try {
      update(edit => replaceSource(edit, clip.id, recording));
      setRefused(null);
      setSwappedTo(src);
    } catch (error) {
      if (!(error instanceof InvalidSourceRange)) throw error;
      setRefused({clip, reason: error.message});
    }
  };
  // A refusal shows until the shot changes; the mask check stays while the new recording does.
  const messages: string[] = [];
  if (refused?.clip === clip) messages.push(`${refused.reason} The shot is unchanged.`);
  if (swappedTo === clip.src && clip.blur?.length) {
    messages.push('New recording, same blur boxes. Play the shot and check they still hide everything private.');
  }
  return (
    <>
      <label className="field col">
        <span>Source</span>
        <select value={clip.src} onChange={e => replace(e.target.value)}>
          {media.map(item => <option key={item.src} value={item.src}>{item.src}</option>)}
          {media.some(item => item.src === clip.src) ? null : <option value={clip.src}>{clip.src}</option>}
        </select>
      </label>
      <div role="status" data-source-message>
        {messages.length ? <div className="warnings">{messages.map(text => <div key={text} className="warning">{text}</div>)}</div> : null}
      </div>
    </>
  );
}

type SlipProps = {clip: Clip; recording?: MediaInfo; fps: number; update: Update};

export function SlipControl({clip, recording, fps, update}: SlipProps): React.ReactElement {
  const canSlip = (by: 1 | -1): boolean => !!recording && slippedIn(clip, recording, fps, by) !== null;
  const slip = (by: 1 | -1): void => {
    if (recording) update(edit => slipSource(edit, clip.id, recording, by));
  };
  const earlier = canSlip(-1);
  const later = canSlip(1);
  const timedMasks = clip.blur?.some(box => box.from != null || box.to != null);
  const note = !recording ? 'recording not found in Media'
    : !earlier && !later ? 'no room to slip'
    : !earlier ? 'at the start of the recording'
    : !later ? 'at the end of the recording'
    : timedMasks ? 'timed blur boxes stay on their footage' : 'slip keeps the length';
  return (
    <>
      <div className="insp-btns" role="group" aria-label="Slip the source range">
        <button type="button" data-slip="earlier" disabled={!earlier} onClick={() => slip(-1)} title="Start and end one frame earlier in the recording, same length">Slip −1 frame</button>
        <button type="button" data-slip="later" disabled={!later} onClick={() => slip(1)} title="Start and end one frame later in the recording, same length">Slip +1 frame</button>
      </div>
      <p className="muted small" role="status" data-slip-range>Source {clip.in.toFixed(3)}–{clip.out.toFixed(3)} s · {note}</p>
    </>
  );
}
