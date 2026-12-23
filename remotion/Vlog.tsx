import React, {useEffect, useMemo, useRef} from 'react';
import {AbsoluteFill, OffthreadVideo, Sequence, getRemotionEnvironment, useCurrentFrame} from 'remotion';
import {clipSpans, normalizeEdit} from '../shared/texts.ts';
import {boxOn, firstFrame} from '../shared/blur.ts';
import {clipGain, clipHasGain, clipSpeed, type Clip, type EditDoc} from '../shared/types.ts';
import {SoundtrackLayer} from './Soundtrack.tsx';
import {SYSTEM_FONT, lookFor} from './styles.ts';
import {TextLayer} from './text.tsx';

export type VlogProps = {
  edit: EditDoc; // a version 1 doc also works: it is read through normalizeEdit()
  urls: Record<string, string>; // clip.src -> playable URL (proxy in the editor, original when rendering); soundtrack.src too
  hideText?: {id: string; part: string} | null; // editor only: the line being typed into, drawn without glyphs
  paused?: boolean; // editor only: the videos then move to the exact frame
};

const HOLD: React.CSSProperties = {opacity: 1}; // a postmounted clip stays visible (Sequence hides it by default)

// Frames past the one wanted that the editor seeks to. Chrome cuts a seek to a whole microsecond, which can fall just
// before the frame and show the one before it, not what the export has. 10 µs at 30 fps, less than the 33 µs a frame
// of a 29.97 fps recording can start after the instant wanted at normal speed. At other speeds and rates it can start
// sooner than that, and the pause then shows a frame a few µs early.
const SEEK_PAST = 0.0003;

const ClipVideo: React.FC<{clip: Clip; url: string; fps: number; paused?: boolean}> = ({clip, url, fps, paused}) => {
  const frame = useCurrentFrame(); // output frames since the clip started
  const z = clip.zoom;
  const frameStyle: React.CSSProperties = {
    width: '100%',
    height: '100%',
    objectFit: 'cover',
    ...(z && z.scale > 1 ? {transform: `scale(${z.scale})`, transformOrigin: `${z.x * 100}% ${z.y * 100}%`} : {}),
  };
  const rendering = getRemotionEnvironment().isRendering;
  const common = {src: url, trimBefore: firstFrame(clip, fps) + (rendering ? 0 : SEEK_PAST), playbackRate: clipSpeed(clip)};
  // Remotion leaves a paused video that is within 10 ms of its frame where it is, after playback or a small step in
  // slow motion. That can be on the picture next to the one the export has, and Start here and End here go by it.
  const videos = useRef<HTMLDivElement>(null);
  const time = (common.trimBefore + frame * common.playbackRate) / fps;
  useEffect(() => {
    if (!paused) return;
    for (const video of videos.current?.querySelectorAll('video') ?? []) {
      if (video.readyState && Math.abs(video.currentTime - time) > 2e-6 && time < video.duration) video.currentTime = time;
    }
  }, [paused, time]);
  // Preview and export use the waveform's gain curve. Keep one audio path throughout playback:
  // changing paths at 100% would require a fresh video element and drop a frame while adjusting gain.
  const level = clipHasGain(clip) ? {volume: clipGain(clip, fps, frame)} : {};
  const webAudio = !rendering && typeof AudioContext !== 'undefined' && typeof GainNode !== 'undefined';
  return (
    <AbsoluteFill ref={videos} style={{overflow: 'hidden'}}>
      <OffthreadVideo {...common} {...level} useWebAudioApi={webAudio} muted={!!clip.muted} style={frameStyle} />
      {(clip.blur ?? []).map((b, i) => {
        // A blurred copy of the frame, clipped to the box. In the editor, timed boxes stay mounted (hidden)
        // so the copy is ready when they switch on. A render draws each frame on its own, so it mounts only
        // the boxes that are on: each mounted copy is one more video frame to fetch (v6's f03, with four
        // timed boxes, fetched five per frame, and one of them timed out under load).
        const on = boxOn(clip, fps, b, frame);
        if (!on && rendering) return null;
        return (
          <AbsoluteFill
            key={i}
            style={{
              overflow: 'hidden',
              backgroundColor: 'black', // the blur fades out at the picture's edge; never show the sharp clip through it
              visibility: on ? 'visible' : 'hidden',
              clipPath: `inset(${b.y * 100}% ${(1 - b.x - b.w) * 100}% ${(1 - b.y - b.h) * 100}% ${b.x * 100}%)`,
            }}
          >
            <OffthreadVideo {...common} muted style={{...frameStyle, filter: 'blur(28px)'}} />
          </AbsoluteFill>
        );
      })}
    </AbsoluteFill>
  );
};

export const Vlog: React.FC<VlogProps> = ({edit: input, urls, hideText, paused}) => {
  const edit = useMemo(() => normalizeEdit(input).edit, [input]);
  const fps = edit.fps;
  const look = lookFor(edit.style);

  return (
    // lineHeight: the editor page's CSS would otherwise leak its 1.4 into the preview; renders use normal.
    <AbsoluteFill style={{backgroundColor: 'black', color: 'white', lineHeight: 'normal'}}>
      {clipSpans(edit).map(({clip: c, from, len}) => (
        // premountFor: in the editor, mount the next clip's video a second early (hidden) so it has a
        // frame ready at the cut. postmountFor + HOLD: keep this clip's last frame (paused) on screen for
        // 2 frames under the next clip, so a first frame that is late under load holds this picture instead
        // of flashing the black background (clips have no background of their own). Renders ignore both
        // (the parity stills confirm the mp4 is unchanged).
        <Sequence key={c.id} from={from} durationInFrames={len} premountFor={fps} postmountFor={2} styleWhilePostmounted={HOLD} name={c.src}>
          {urls[c.src] ? (
            <ClipVideo clip={c} url={urls[c.src]} fps={fps} paused={paused} />
          ) : (
            <AbsoluteFill style={{alignItems: 'center', justifyContent: 'center', fontSize: 40, fontFamily: SYSTEM_FONT}}>
              missing: {c.src}
            </AbsoluteFill>
          )}
        </Sequence>
      ))}
      <SoundtrackLayer edit={edit} urls={urls} />
      <TextLayer edit={edit} look={look} hideText={hideText} />
    </AbsoluteFill>
  );
};
