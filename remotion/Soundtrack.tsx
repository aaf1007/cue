import React from 'react';
import {Html5Audio, Sequence, getRemotionEnvironment, useCurrentFrame} from 'remotion';
import {playedSounds, soundName} from '../shared/sounds.ts';
import {exportedSoundtrack, soundtrackClip} from '../shared/soundtrack.ts';
import {clipFrames, clipGain, type Clip, type EditDoc} from '../shared/types.ts';
import {SequenceList} from './SequenceList.tsx';

// The part of an audio file that plays, with its volume and fades.
const AudioPart: React.FC<{part: Clip; url: string; fps: number}> = ({part, url, fps}) => {
  const frame = useCurrentFrame();
  // The same audio path as the clips' camera audio (Vlog.tsx), so a volume over 100% previews as it exports.
  const webAudio = !getRemotionEnvironment().isRendering && typeof AudioContext !== 'undefined' && typeof GainNode !== 'undefined';
  return (
    <Html5Audio
      src={`${url}#${encodeURIComponent(part.id)}`} // an address of its own, or a render plays two of the same at one moment as one
      trimBefore={Math.round(part.in * fps)}
      volume={clipGain(part, fps, frame)}
      muted={!!part.muted}
      preload="auto"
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
      <AudioPart part={part} url={urls[part.src]} fps={edit.fps} />
    </Sequence>
  );
};

// premountFor: in the editor, a sound loads a second before it is due, so it starts on its frame.
export const SoundLayer: React.FC<{edit: EditDoc; urls: Record<string, string>}> = ({edit, urls}) => {
  const sounds = React.useMemo(() => playedSounds(edit).map(item => ({...item, len: clipFrames(item.part, edit.fps)})), [edit]);
  return <SequenceList items={sounds} premount={edit.fps}>{({sound, from, part, len}) => urls[part.src] ? (
    <Sequence key={sound.id} from={from} durationInFrames={len} premountFor={edit.fps} style={{pointerEvents: 'none'}} name={soundName(sound)}>
      <AudioPart part={part} url={urls[part.src]} fps={edit.fps} />
    </Sequence>
  ) : null}</SequenceList>;
};
