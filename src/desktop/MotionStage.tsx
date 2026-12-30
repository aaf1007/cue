import React, {memo, useEffect, useEffectEvent, useMemo, useRef, useState} from 'react';
import type {PlayerRef} from '@remotion/player';
import {SceneFrame} from '../../remotion/Scene.tsx';
import {cueMark} from '../../shared/cueMark.ts';
import {sceneAssets, shotRendering, type ShotRendering} from '../../shared/scene.ts';
import {playedSounds, soundName} from '../../shared/sounds.ts';
import type {MotionBrief, MotionTarget, ShotOrigin} from '../../shared/motionBrief.ts';
import {hasLocks, sceneSpans, type ScheduledScene} from '../../shared/motionTimeline.ts';
import {hasContent, timelineFrames, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {cutUrls} from '../api.ts';
import {CutPlayer} from '../components/CutPlayer.tsx';
import './motionStage.css';

const StagePlayer = memo(CutPlayer);

type Props = {
  project: string;
  edit: EditDoc;
  before: EditDoc;
  media: MediaInfo[];
  selected?: MotionTarget;
  origins?: ShotOrigin[];
  brief?: MotionBrief;
  onSelect: (target?: MotionTarget) => void;
  start: number;
  player: React.RefObject<PlayerRef | null>;
  disabled: boolean;
  followPlayhead?: boolean;
};

const Thumbnail = memo(function Thumbnail({shot, urls}: {shot: ScheduledScene; urls: Record<string, string>}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    // An edit can contain hundreds of shots. Only decode pictures near the strip's viewport.
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {rootMargin: '100px'});
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return <span aria-hidden="true" className="ms-thumb" ref={ref}>
    {visible && <SceneFrame scene={shot.scene} urls={urls} frame={Math.floor(shot.len / 2)} />}
  </span>;
});

function EmptyStage() {
  return <div className="ms-empty">
    <svg aria-hidden="true" viewBox="0 0 96 80" width="96" height="80" fill="none">
      <g stroke="currentColor" opacity=".45">
        <ellipse cx="48" cy="40" rx="43" ry="19" transform="rotate(-22 48 40)" />
        <ellipse cx="48" cy="40" rx="43" ry="19" transform="rotate(22 48 40)" />
      </g>
      <circle cx="88" cy="25" r="4" fill="currentColor" />
      <path transform="translate(34 26)" d={cueMark} fill="currentColor"/>
    </svg>
    <strong>What should move?</strong>
    <span>Describe an animation or choose a reference. You can start without footage.</span>
  </div>;
}

function navigateStrip(event: React.KeyboardEvent<HTMLDivElement>) {
  const buttons = [...event.currentTarget.querySelectorAll('button')];
  const index = event.target===event.currentTarget ? buttons.findIndex(button=>button.ariaPressed==='true') :
    buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  let next: number;
  switch (event.key) {
    case 'ArrowLeft': next = index - 1; break;
    case 'ArrowRight': next = index + 1; break;
    case 'Home': next = 0; break;
    case 'End': next = buttons.length - 1; break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
  buttons[next]?.focus();
  buttons[next]?.click();
}

const source = {planned:'Planned artwork',local:'Local sketch',fallback:'Fallback artwork',title:'Closing card'};

function rendererLabel(value:ShotRendering['by']):string {
  return value==='cue' ? 'Cue' : value.id;
}

function ShotDetails({shot,edit,origin,brief}:{shot:ScheduledScene;edit:EditDoc;origin:ShotOrigin;brief:MotionBrief}) {
  const {scene,from,len} = shot;
  const rendered=shotRendering(scene);
  const assets = sceneAssets(scene,{visibleOnly:true});
  const mark = scene.layers.find(l=>l.id==='mark' && !l.hidden);
  const label = brief.logo && assets.includes(brief.logo) ? brief.brand+' logo' :
    mark?.type==='logo' ? 'Cue logo' : mark?.type==='text' && mark.text.length===1 ? 'Initial in place of a logo' : undefined;
  const images = assets.some(src=>src!==brief.logo && brief.pictures.includes(src));
  const sounds = useMemo(()=>playedSounds(edit).filter(s=>s.from>=from && s.from<from+len)
    .map(s=>soundName(s.sound)),[edit,from,len]);
  const description = [label,images && 'Product image',sounds.length ? [...new Set(sounds)].join(', ') : 'No new sound'].filter(Boolean).join(' · ');
  return <div className="ms-detail">
    <span><b>{scene.name}</b> · {(len/edit.fps).toFixed(2)}s · {description}</span>
    <span data-attention={origin.uncertain || origin.kind==='fallback'}>{rendered ? 'Rendered by '+rendererLabel(rendered.by) : source[origin.kind]}
      {origin.reference && ' · Reference '+origin.reference}{origin.uncertain && ' · Check match'}</span>
  </div>;
}

export function MotionStage({project, edit, before, media, selected, origins, brief, onSelect, start, player, disabled, followPlayhead}: Props) {
  const [original, setOriginal] = useState(false);
  const [frame, setFrame] = useState(start);
  const [entry, setEntry] = useState(start);
  const strip = useRef<HTMLDivElement>(null);
  const compare = hasContent(before) && before !== edit;
  const prior = compare && original;
  const current = prior ? before : edit;
  const duration = timelineFrames(current);
  const available = hasContent(current);
  const shots = useMemo(() => sceneSpans(edit).sort((a, b) => a.from - b.from)
    .map(shot => ({...shot, locked: hasLocks(shot.scene)})), [edit]);
  const urls = useMemo(() => cutUrls(project, edit, media), [project, edit, media]);
  const origin = origins?.find(o=>o.scene===selected?.scene);
  const focused = shots.find(shot => shot.scene.id === selected?.scene);

  // A paused picture can become the subject of “this shot”. Let playback
  // run uninterrupted and preserve a layer picked in the visible shot.
  const follow = useEffectEvent(()=>{
    const instance = player.current;
    if (!followPlayhead || !instance || disabled || prior || instance.isPlaying()) return;
    const at = instance.getCurrentFrame();
    const visible = shots.filter(shot=>shot.from<=at && at<shot.from+shot.len);
    if (visible.some(shot=>shot.scene.id===selected?.scene)) return;
    const scene = visible.length===1 ? visible[0].scene.id : undefined;
    if (scene || selected) onSelect(scene ? {scene} : undefined);
  });

  useEffect(() => {
    const instance = player.current;
    if (!instance) return;
    const update = () => setFrame(instance.getCurrentFrame());
    update();
    instance.addEventListener('frameupdate', update);
    instance.addEventListener('pause', follow);
    instance.addEventListener('seeked', follow);
    return () => {
      instance.removeEventListener('frameupdate', update);
      instance.removeEventListener('pause', follow);
      instance.removeEventListener('seeked', follow);
    };
  }, [player, prior, project, available]);

  useEffect(() => {
    if (disabled) player.current?.pause();
  }, [disabled, player]);

  // Seek on a changed selection, never just because the comparison switched
  // back after the user scrubbed past the highlighted shot.
  useEffect(() => {
    if (!prior && focused) {
      const at = player.current?.getCurrentFrame() ?? start;
      if (at < focused.from || at >= focused.from + focused.len) player.current?.seekTo(focused.from);
      strip.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({block: 'nearest', inline: 'nearest'});
    }
  }, [player, focused?.scene.id, focused?.from, focused?.len]);

  useEffect(() => {
    if (!compare) setOriginal(false);
  }, [compare]);

  const switchView = (before: boolean) => {
    if (prior === before) return;
    player.current?.pause();
    setEntry(player.current?.getCurrentFrame() ?? frame);
    setOriginal(before);
  };
  const choose = ({scene, from}: ScheduledScene) => {
    player.current?.pause();
    if (prior) {
      setEntry(from);
      setOriginal(false);
    }
    else player.current?.seekTo(from);
    setFrame(from);
    onSelect({scene: scene.id});
  };
  const pick = (event: React.PointerEvent) => {
    if (disabled || prior || event.button !== 0 || player.current?.isPlaying()) return;
    if (!(event.target instanceof Element)) return;
    const layer = event.target.closest<SVGGElement>('[data-motion-layer]');
    const scene = layer?.closest<SVGSVGElement>('[data-motion-scene]')?.dataset.motionScene;
    if (!scene || !layer || layer.closest('[opacity="0"]')) return;
    event.stopPropagation();
    onSelect({scene, layer: layer.dataset.motionLayer});
  };
  const latest = Math.max(0, Math.min(frame, duration - 1));
  return <section className="cue-motion-stage" aria-label="Motion preview">
    <div className="ms-top">
      {compare && <div className="ms-switch" role="group" aria-label="Compare edits">
        <button type="button" disabled={disabled} aria-pressed={prior} onClick={() => switchView(true)}>Before</button>
        <button type="button" disabled={disabled} aria-pressed={!prior} onClick={() => switchView(false)}>Proposed</button>
      </div>}
      {available && <time>{(latest / current.fps).toFixed(2)} / {(duration / current.fps).toFixed(2)} s</time>}
    </div>
    {available ? <div className="ms-screen review-player" inert={disabled} data-selectable={!prior && !disabled}
      onPointerDownCapture={pick}>
      <StagePlayer key={project + '/' + prior} project={project} edit={current} media={media} player={player}
        start={entry} spaceKeyToPlayOrPause={false} />
    </div> : <EmptyStage/>}
    {shots.length > 0 && <div className="ms-shots">
      <div className="ms-caption">
        <strong>{shots.length} {shots.length === 1 ? 'shot' : 'shots'}</strong>
        <span>{prior ? 'Choose a shot to return to the proposal' : followPlayhead ? 'Pause on a shot or click a layer to discuss it' : 'Pause and click a layer to edit it'}</span>
      </div>
      {origin && focused && brief && !prior && <ShotDetails shot={focused} edit={edit} origin={origin} brief={brief}/>}
      <div ref={strip} role="group" tabIndex={-1} aria-label="Motion shots" className="ms-strip" onKeyDown={navigateStrip}>
        {shots.map((shot, index) => {
          const {scene, from, len, locked} = shot;
          const info = origins?.find(o=>o.scene===scene.id);
          const rendered=shotRendering(scene);
          const by=rendered && rendererLabel(rendered.by);
          const choice=rendered?.preference && rendererLabel(rendered.preference);
          const attribution=by && 'Rendered by '+by+(choice ? ' · Remember '+choice : ' · Auto');
          const time = (from / edit.fps).toFixed(2) + ' s';
          const hint = 'Jump to '+time+' and select '+scene.name+(followPlayhead?' in chat':'');
          return <button type="button" key={scene.id} disabled={disabled} title={[hint,attribution || info && source[info.kind],info?.uncertain && 'Check this match'].filter(Boolean).join(' · ')}
            data-check={!!info && (info.uncertain || info.kind==='fallback')} aria-pressed={selected?.scene === scene.id}
            aria-label={`Shot ${index + 1}, ${scene.name}, ${time}${locked ? ', locked' : ''}${attribution ? ', '+attribution : ''}`}
            aria-current={!prior && frame >= from && frame < from + len ? 'time' : undefined} onClick={event=>{
              if (event.detail) strip.current?.focus({preventScroll:true});
              choose(shot);
            }}>
            <Thumbnail shot={shot} urls={urls}/>
            <span className="ms-index">{index + 1}</span>
            {locked && <span className="ms-lock">Locked</span>}
            <span className="ms-meta">
              <span className="ms-time">{time}</span>
              {by && <span className="ms-renderer" data-pinned={!!choice}>{by}</span>}
            </span>
          </button>;
        })}
      </div>
    </div>}
  </section>;
}
