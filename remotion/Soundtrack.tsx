import React from 'react';
import {Html5Audio, Sequence, getRemotionEnvironment, useCurrentFrame} from 'remotion';
import {exportedSoundtrack, soundtrackClip} from '../shared/soundtrack.ts';
import {clipFrames, clipGain, type Clip, type EditDoc} from '../shared/types.ts';

const Music: React.FC<{part: Clip; url: string; fps: number}> = ({part, url, fps}) => {
  const frame = useCurrentFrame();
  // The same audio path as the clips' camera audio (Vlog.tsx), so a volume over 100% previews as it exports.
  const webAudio = !getRemotionEnvironment().isRendering && typeof AudioContext !== 'undefined' && typeof GainNode !== 'undefined';
  return (
    <Html5Audio
      src={url}
      trimBefore={Math.round(part.in * fps)}
      volume={clipGain(part, fps, frame)}
      muted={!!part.muted}
      useWebAudioApi={webAudio}
      onError={() => {}} // the picture plays on: the editor says when the file is missing, and an export checks it first
    />
  );
};

export const SoundtrackLayer: React.FC<{edit: EditDoc; urls: Record<string, string>}> = ({edit, urls}) => {
  const part = soundtrackClip(edit);
  if (!part || !urls[part.src]) return null;
  // Previews play any track. A render plays only included music, whatever URLs it was given.
  if (getRemotionEnvironment().isRendering && !exportedSoundtrack(edit)) return null;
  return (
    <Sequence key={part.src} durationInFrames={clipFrames(part, edit.fps)} layout="none" name={edit.soundtrack?.name}>
      <Music part={part} url={urls[part.src]} fps={edit.fps} />
    </Sequence>
  );
};
