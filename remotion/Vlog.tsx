import {Scene} from './Scene.tsx';
import {SequenceList} from './SequenceList.tsx';
import {sceneSpans} from '../shared/motionTimeline.ts';
import React, {useEffect, useMemo, useRef} from 'react';
import {AbsoluteFill, Freeze, Sequence, getRemotionEnvironment, useCurrentFrame} from 'remotion';
import {punchScale} from '../shared/visuals.ts';
import {matteKey} from '../shared/backdrop.ts';
import {personShots, textsBehind} from '../shared/behind.ts';
import {clipSpans, normalizeEdit} from '../shared/texts.ts';
import {boxOn, firstFrame} from '../shared/blur.ts';
import {transitionAt, transitionFrames} from '../shared/transitions.ts';
import {clipGain, clipHasGain, clipSpeed, type Clip, type EditDoc, type TransitionType} from '../shared/types.ts';
import {SoundLayer, SoundtrackLayer} from './Soundtrack.tsx';
import {PersonLayers} from './backdrop.tsx';
import {EffectLayer} from './effects.tsx';
import {ShotVideo} from './shotVideo.tsx';
import {SYSTEM_FONT, lookFor} from './styles.ts';
import {TextLayer} from './text.tsx';
import {transitionLook} from './transitionLook.ts';
import {TransitionLayer, TransitionLight} from './transitions.tsx';

export type VlogProps = {
  edit: EditDoc; // a version 1 doc also works: it is read through normalizeEdit()
  urls: Record<string, string>; // clip.src -> playable URL (proxy in the editor, original when rendering); the soundtrack's, the sounds', the mattes' and the pictures' too
  hideText?: {id: string; part: string} | null; // editor only: the line being typed into, drawn without glyphs
  paused?: boolean; // editor only: the videos then move to the exact frame
};

const HOLD: React.CSSProperties = {opacity: 1}; // a postmounted clip stays visible (Sequence hides it by default)
const POSTMOUNT = 2;

// Frames past the one wanted that the editor seeks to. Chrome cuts a seek to a whole microsecond, which can fall just
// before the frame and show the one before it, not what the export has. 10 µs at 30 fps, less than the 33 µs a frame
// of a 29.97 fps recording can start after the instant wanted at normal speed. At other speeds and rates it can start
// sooner than that, and the pause then shows a frame a few µs early.
const SEEK_PAST = 0.0003;

// held: the shot is over and stays on its last frame while the next one comes in over it. That frame repeats, so its
// sound must not: a render would carry on into the recording for it.
// matte: where its person is, when something goes behind them: a backdrop, or `behind`.
const ClipVideo: React.FC<{inset?:boolean; clip: Clip; url: string; fps: number; len: number; paused?: boolean; held: boolean; matte?: string; behind?: React.ReactNode}> = ({clip, url, fps, len, paused, held, matte, behind, inset}) => {
  const frame = useCurrentFrame(); // output frames since the clip started
  const z = clip.zoom;
  const frameStyle: React.CSSProperties = {
    width: '100%',
    height: '100%',
    objectFit: inset || clip.fit === 'fit' ? 'contain' : 'cover',
    ...(z && z.scale > 1 ? {transform: `scale(${z.scale})`, transformOrigin: `${z.x * 100}% ${z.y * 100}%`} : {}),
  };
  const rendering = getRemotionEnvironment().isRendering;
  const common = {src: url, trimBefore: firstFrame(clip, fps) + (rendering ? 0 : SEEK_PAST), playbackRate: clipSpeed(clip)};
  // Remotion leaves a paused video that is within 10 ms of its frame where it is, after playback or a small step in
  // slow motion. That can be on the picture next to the one the export has, and Start here and End here go by it.
  const videos = useRef<HTMLDivElement>(null);
  const time = (common.trimBefore + frame * common.playbackRate) / fps;
  const still = paused || held;
  useEffect(() => {
    if (!still) return;
    for (const video of videos.current?.querySelectorAll('video') ?? []) {
      if (video.readyState && Math.abs(video.currentTime - time) > 2e-6 && time < video.duration) video.currentTime = time;
    }
  }, [still, time]);
  const step = Math.max(1, common.playbackRate) / fps;
  const ending = {frames: len, last: (common.trimBefore + (len - 1) * common.playbackRate) / fps, step, still};
  // Preview and export use the waveform's gain curve. Keep one audio path throughout playback:
  // changing paths at 100% would require a fresh video element and drop a frame while adjusting gain.
  const level = clipHasGain(clip) ? {volume: clipGain(clip, fps, frame)} : {};
  const webAudio = !rendering && typeof AudioContext !== 'undefined' && typeof GainNode !== 'undefined';
  const recording = <ShotVideo {...common} {...level} ending={ending} useWebAudioApi={webAudio} muted={!!clip.muted || held} style={frameStyle} />;
  const {src: _, ...moment} = {...common, ending};
  const withPerson = (room: React.ReactNode): React.ReactNode => matte
    ? <PersonLayers room={room} backdrop={clip.backdrop} person={url} matte={matte} video={moment} style={frameStyle}>{behind}</PersonLayers>
    : room;
  return (
    // A fitted shot must cover the previous hold or underlying footage in the bars.
    <AbsoluteFill ref={videos} style={{overflow: 'hidden', backgroundColor: !inset && clip.fit === 'fit' ? 'black' : undefined}}>
      {withPerson(recording)}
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
            {matte
              ? <AbsoluteFill style={{filter: 'blur(28px)'}}>{withPerson(<ShotVideo {...common} ending={ending} muted style={frameStyle} />)}</AbsoluteFill>
              : <ShotVideo {...common} ending={ending} muted style={{...frameStyle, filter: 'blur(28px)'}} />}
          </AbsoluteFill>
        );
      })}
    </AbsoluteFill>
  );
};

// The shot's effects over its picture, blur boxes included: they stay on what they hide.
const Effects: React.FC<{clip: Clip; fps: number; len: number; width: number; height: number; children: React.ReactNode}> = ({clip, len, children, ...size}) => (
  <EffectLayer effects={clip.effects} seed={clip.id} frame={useCurrentFrame()} frames={len} {...size}>{children}</EffectLayer>
);

type Move = {type: TransitionType; frames: number};

// A shot in its place in the cut: under the transition into it on its first frames, and on its last frame under the next.
const Shot: React.FC<{urls: VlogProps['urls']; clip: Clip; url?: string; fps: number; width: number; height: number; len: number; enter: Move | null; leave: Move | null; paused?: boolean; matte?: string; behind?: React.ReactNode}> = ({urls, clip, url, fps, width, height, len, enter, leave, ...video}) => {
  const frame = useCurrentFrame();
  const held = frame >= len;
  const punch = punchScale(clip, Math.min(frame, len - 1));
  const move = held ? leave : enter && frame < enter.frames ? enter : null;
  const look = move && transitionLook(move.type, transitionAt(held ? frame - len : frame, move.frames), width / height);
  return (
    <>
      <TransitionLayer layer={look && (held ? look.before : look.after)} width={width}>
        <Freeze frame={len - 1} active={held}>
          {url ? (
            <Effects clip={clip} fps={fps} len={len} width={width} height={height}>
              <AbsoluteFill style={{transform:punch > 1 ? 'scale(' + punch + ')' : undefined}}>
                <ClipVideo clip={clip} url={url} fps={fps} len={len} held={held} {...video} />
              </AbsoluteFill>
              {clip.visuals?.map(item => {
                if (item.kind === 'punch' || item.from >= len) return null;
                const duration = Math.min(item.frames, len - item.from);
                const inset = item.kind === 'screen';
                const insert: Clip = {id:clip.id, src:item.src, in:item.in, out:item.in + duration / fps, muted:true, fit:clip.fit};
                return <Sequence key={clip.id + ':' + item.from} from={item.from} durationInFrames={duration} name={item.kind}>
                  <AbsoluteFill style={inset ? {top:'8%', left:'5%', width:'90%', height:'31%', overflow:'hidden',
                    borderRadius:width * .025, boxShadow:'0 10px 38px #0006', background:'#111'} : undefined}>
                    {urls[item.src] ?
                      <ClipVideo clip={insert} url={urls[item.src]} fps={fps} len={duration} held={held} paused={video.paused} inset={inset}/> :
                      <AbsoluteFill style={{backgroundColor:'black',alignItems:'center',justifyContent:'center',fontSize:40,fontFamily:SYSTEM_FONT}}>
                        Missing insert: {item.src}
                      </AbsoluteFill>}
                  </AbsoluteFill>
                </Sequence>;
              })}
            </Effects>
          ) : (
            <AbsoluteFill style={{alignItems: 'center', justifyContent: 'center', fontSize: 40, fontFamily: SYSTEM_FONT}}>
              missing: {clip.src}
            </AbsoluteFill>
          )}
        </Freeze>
      </TransitionLayer>
      {held ? null : <TransitionLight over={look?.over} />}
    </>
  );
};

export const Vlog: React.FC<VlogProps> = ({edit: input, urls, hideText, paused}) => {
  const edit = useMemo(() => normalizeEdit(input).edit, [input]);
  const scenes = useMemo(() => sceneSpans(edit), [edit]);
  const shots = useMemo(() => {
    const move = (at: number): Move | null => {
      const frames = transitionFrames(edit, at);
      return frames ? {type: edit.clips[at].transition!.type, frames} : null;
    };
    return clipSpans(edit).map(({clip, from, len, index}) => {
      const leave = move(index + 1);
      return {clip, from, len: len + (leave?.frames ?? 0), shotFrames: len, enter: move(index), leave};
    });
  }, [edit]);
  const fps = edit.fps;
  const look = lookFor(edit.style);
  const {persons, behind} = useMemo(() => {
    const hasMatte = (src: string): boolean => !!urls[matteKey(src)];
    return {persons: new Set(personShots(edit).filter(({src}) => hasMatte(src)).map(({id}) => id)), behind: textsBehind(edit, hasMatte)};
  }, [edit, urls]);

  return (
    // lineHeight: the editor page's CSS would otherwise leak its 1.4 into the preview; renders use normal.
    <AbsoluteFill style={{backgroundColor: 'black', color: 'white', lineHeight: 'normal'}}>
      <SequenceList items={shots} premount={fps} postmount={POSTMOUNT}>{({clip: c, from, len, shotFrames, enter, leave}) => {
        // premountFor: in the editor, mount the next clip's video a second early (hidden) so it has a
        // frame ready at the cut. postmountFor + HOLD: keep this clip's last frame (paused) on screen for
        // 2 frames under the next clip, so a first frame that is late under load holds this picture instead
        // of flashing the black background (clips have no background of their own). Renders ignore both
        // (the parity stills confirm the mp4 is unchanged). A transition into the next clip needs that last
        // frame in the mp4 too, so the clip itself lasts until it is over.
        return (
          <Sequence key={c.id} from={from} durationInFrames={len} premountFor={fps} postmountFor={POSTMOUNT} styleWhilePostmounted={HOLD} name={c.src}>
            <Shot urls={urls} clip={c} url={urls[c.src]} fps={fps} width={edit.width} height={edit.height} len={shotFrames} enter={enter} leave={leave} paused={paused}
              matte={persons.has(c.id) ? urls[matteKey(c.src)] : undefined}
              behind={persons.has(c.id) && behind.size ? <TextLayer edit={edit} look={look} hideText={hideText} show={(id) => behind.has(id)} from={from} urls={urls} /> : null} />
          </Sequence>
        );
      }}</SequenceList>
      <SequenceList items={scenes}>{({scene,from,len}) =>
        <Sequence key={'motion-' + scene.id} name={scene.name} from={from} durationInFrames={len}>
          <Scene scene={scene} urls={urls} />
        </Sequence>}</SequenceList>
      <SoundtrackLayer edit={edit} urls={urls} />
      <SoundLayer edit={edit} urls={urls} />
      <TextLayer edit={edit} look={look} hideText={hideText} show={behind.size ? (id) => !behind.has(id) : undefined} urls={urls} />
    </AbsoluteFill>
  );
};
