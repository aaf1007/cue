import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Player, type PlayerRef} from '@remotion/player';
import {AbsoluteFill, Html5Video, useCurrentFrame} from 'remotion';
import {EffectLayer} from '../../remotion/effects.tsx';
import {TextLayer} from '../../remotion/text.tsx';
import {lookFor} from '../../remotion/styles.ts';
import {punchScale} from '../../shared/visuals.ts';
import {firstFrame} from '../../shared/blur.ts';
import {clipSpeed, type EditDoc} from '../../shared/types.ts';
import {IconPause, IconPlay} from '../components/icons.tsx';
import type {PreviewShot} from './stylePreview.ts';

type Scene = {views: EditDoc[]; shot?: PreviewShot; url?: string; onUnavailable: () => void};
const gap = 66;

// Both sides share the same decoder. Copy one presented frame to every canvas
// before the browser paints, then use the exporter's grade, type and drawing layers.
function Frames({views, shot, url, onUnavailable}: Scene): React.ReactElement {
  const frame = useCurrentFrame();
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);
  const fit = shot?.clip.fit === 'fit';
  const paint = useCallback((source: CanvasImageSource) => {
    if (!(source instanceof HTMLVideoElement) || source.readyState < 2) return;
    const [first, second] = canvases.current;
    if (!first) return;
    const context = first.getContext('2d');
    if (!context) return;
    if (fit) {
      context.fillStyle = 'black';
      context.fillRect(0, 0, first.width, first.height);
    }
    const scale = (fit ? Math.min : Math.max)(first.width / source.videoWidth, first.height / source.videoHeight);
    const w = source.videoWidth * scale;
    const h = source.videoHeight * scale;
    context.drawImage(source, (first.width - w) / 2, (first.height - h) / 2, w, h);
    // Rasterize the source just once, including its crop and color conversion.
    second?.getContext('2d')?.drawImage(first, 0, 0);
  }, [fit]);
  const zoom = shot?.clip.zoom;
  return <>
    {shot && url && <Html5Video key={fit ? 'fit' : 'fill'} src={url} muted trimBefore={firstFrame(shot.clip, views[0].fps) + .0003}
      playbackRate={clipSpeed(shot.clip)} onError={onUnavailable} onVideoFrame={paint} pauseWhenBuffering
      onLoadedData={event => paint(event.currentTarget)} onSeeked={event => paint(event.currentTarget)}
      style={{position:'absolute', left:64, top:64, width:2, height:2}}/>}
    {views.map((edit, i) => {
      const {width, height, fps} = edit;
      const clip = edit.clips[shot?.index ?? 0];
      return <div key={i} data-style-frame={frame} style={{
        position:'absolute', left:i * (width + gap), width, height, overflow:'hidden', borderRadius:42,
        background:'#222633', color:'white', lineHeight:'normal',
      }}>
        <EffectLayer effects={clip.effects} seed={clip.id} frame={frame} frames={shot?.len ?? 120} {...{width,height,fps}}>
          <AbsoluteFill style={{transform:'scale(' + punchScale(clip,frame) + ')'}}>
            {shot ? <canvas ref={node => {canvases.current[i] = node}} width={width} height={height}
              style={zoom ? {transform:`scale(${zoom.scale})`, transformOrigin:`${zoom.x*100}% ${zoom.y*100}%`} : undefined}/>
              : <AbsoluteFill style={{background:`radial-gradient(110% 48% at ${35+15*Math.cos(frame*Math.PI/60)}% 5%, #edcfac, transparent 82%),
              radial-gradient(110% 46% at 97% 88%, #516271, transparent), linear-gradient(155deg,#9dafbf,#3f4e61 48%,#181f2a)`}}/>}
          </AbsoluteFill>
        </EffectLayer>
        <TextLayer edit={edit} look={lookFor(edit.style)} from={shot?.from ?? 0}/>
      </div>;
    })}
  </>;
}

function time(frames: number, fps: number): string {
  const seconds = Math.floor(frames / fps);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

export function StylePlayer({focusFrame, ...scene}: Scene & {focusFrame?: number}): React.ReactElement {
  const {views, shot} = scene;
  const {width, height, fps} = views[0];
  const len = shot?.len ?? 120;
  const across = width * views.length + gap * (views.length - 1);
  const initial = Math.max(0, Math.min(len - 1, focusFrame ?? Math.round(fps * 1.05)));
  const [frame, setFrame] = useState(initial);
  const [playing, setPlaying] = useState(false);
  const ref = useRef<PlayerRef>(null);
  useEffect(() => {
    const player = ref.current!;
    const update = () => setFrame(player.getCurrentFrame());
    const play = () => setPlaying(true);
    const pause = () => setPlaying(false);
    player.addEventListener('frameupdate', update);
    player.addEventListener('play', play);
    player.addEventListener('pause', pause);
    return () => {
      player.removeEventListener('frameupdate', update);
      player.removeEventListener('play', play);
      player.removeEventListener('pause', pause);
    };
  }, []);
  useEffect(() => {ref.current?.seekTo(initial)}, [initial]);
  return <>
    <div className="style-stage">
      <div className="style-screen" style={{aspectRatio:across/height, width:`min(100%, ${100*across/height}cqh)`}}>
        <Player ref={ref} component={Frames} inputProps={scene} compositionWidth={across} compositionHeight={height}
          fps={fps} durationInFrames={len} initialFrame={initial} style={{width:'100%', height:'100%'}}
          loop initiallyMuted numberOfSharedAudioTags={0} clickToPlay doubleClickToFullscreen={false}
          errorFallback={() => <div role="alert">Preview unavailable. Try a different clip.</div>}/>
      </div>
    </div>
    <div className="style-transport">
      <button className="cue-icon" aria-label={playing ? 'Pause preview' : 'Play preview'} onClick={() => ref.current?.toggle()}>
        {playing ? <IconPause/> : <IconPlay/>}
      </button>
      <span>{time(frame, fps)}</span>
      <input type="range" min={0} max={len-1} value={frame} aria-label="Preview frame"
        style={{'--at':frame/Math.max(1,len-1)} as React.CSSProperties} onChange={e => ref.current?.seekTo(+e.target.value)}/>
      <span>{time(len, fps)}</span>
    </div>
  </>;
}
