import React, {useMemo} from 'react';
import {AbsoluteFill, OffthreadVideo, Sequence, getRemotionEnvironment, useCurrentFrame} from 'remotion';
import {clipSpans, normalizeEdit} from '../shared/texts.ts';
import {boxOn, clipGain, clipHasGain, clipSpeed, clipVolume, type Clip, type EditDoc} from '../shared/types.ts';
import {SYSTEM_FONT, lookFor} from './styles.ts';
import {TextLayer} from './text.tsx';

export type VlogProps = {
  edit: EditDoc; // a version 1 doc also works: it is read through normalizeEdit()
  urls: Record<string, string>; // clip.src -> playable URL (proxy in the editor, original when rendering)
  hideText?: {id: string; part: string} | null; // editor only: the line being typed into, drawn without glyphs
};

const HOLD: React.CSSProperties = {opacity: 1}; // a postmounted clip stays visible (Sequence hides it by default)

const ClipVideo: React.FC<{clip: Clip; url: string; fps: number}> = ({clip, url, fps}) => {
  const frame = useCurrentFrame(); // output frames since the clip started
  const t = clip.in + (frame / fps) * clipSpeed(clip); // source seconds
  const z = clip.zoom;
  const frameStyle: React.CSSProperties = {
    width: '100%',
    height: '100%',
    objectFit: 'cover',
    ...(z && z.scale > 1 ? {transform: `scale(${z.scale})`, transformOrigin: `${z.x * 100}% ${z.y * 100}%`} : {}),
  };
  const common = {src: url, trimBefore: Math.round(clip.in * fps), playbackRate: clipSpeed(clip)};
  const rendering = getRemotionEnvironment().isRendering;
  // Camera audio level (volume and fades), worked out for this frame by the same curve as the timeline's
  // waveform. Passed as a number, so the preview and the render both take this frame's value. A clip at
  // its recorded level gets no volume at all, as before. The preview can raise a video's level above 1
  // only through the Web Audio API, so a clip turned up gets that (a render amplifies on its own). A
  // <video> routed through Web Audio can't be routed back, so it remounts when that changes.
  const level = clipHasGain(clip) ? {volume: clipGain(clip, fps, frame)} : {};
  const amplify = clipVolume(clip) > 1 && !rendering;
  return (
    <AbsoluteFill style={{overflow: 'hidden'}}>
      <OffthreadVideo key={amplify ? 'amplified' : 'plain'} {...common} {...level} useWebAudioApi={amplify} muted={!!clip.muted} style={frameStyle} />
      {(clip.blur ?? []).map((b, i) => {
        // A blurred copy of the frame, clipped to the box. In the editor, timed boxes stay mounted (hidden)
        // so the copy is ready when they switch on. A render draws each frame on its own, so it mounts only
        // the boxes that are on: each mounted copy is one more video frame to fetch (v6's f03, with four
        // timed boxes, fetched five per frame, and one of them timed out under load).
        const on = boxOn(b, t);
        if (!on && rendering) return null;
        return (
          <AbsoluteFill
            key={i}
            style={{
              overflow: 'hidden',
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

export const Vlog: React.FC<VlogProps> = ({edit: input, urls, hideText}) => {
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
            <ClipVideo clip={c} url={urls[c.src]} fps={fps} />
          ) : (
            <AbsoluteFill style={{alignItems: 'center', justifyContent: 'center', fontSize: 40, fontFamily: SYSTEM_FONT}}>
              missing: {c.src}
            </AbsoluteFill>
          )}
        </Sequence>
      ))}
      <TextLayer edit={edit} look={look} hideText={hideText} />
    </AbsoluteFill>
  );
};
