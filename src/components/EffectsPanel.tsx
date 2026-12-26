// The library's effects, each shown on a picture of the shot the creator is at, and the ones that shot has.
import React, {useEffect, useRef, useState} from 'react';
import {EffectLayer} from '../../remotion/effects.tsx';
import {LOOK_NAMES, MOVE_NAMES, OVER_NAMES, RECIPES, amountOf, readEffects, sameEffects, setAmount, setEffects, toggleEffect, type EffectKind} from '../../shared/effects.ts';
import {LOOK_TYPES, MOVE_TYPES, OVER_TYPES, type ClipEffects, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import type {Update} from './EditView.tsx';
import {Num} from './InspectorParts.tsx';
import {SourcePoster} from './TimelineMedia.tsx';
import {IconClose, IconNone, IconPlay} from './icons.tsx';
import '../transitions.css';
import '../effects.css';

const [FPS, LENGTH] = [30, 75]; // a tile plays this many frames, over and over
const [TILE_W, TILE_H] = [90, 66]; // px, about a tile's face: what the lines and corners on top are measured by
const STILL = 40; // the frame a tile rests on
const NAMES: Record<EffectKind, Record<string, string>> = {look: LOOK_NAMES, move: MOVE_NAMES, over: OVER_NAMES};

type Shot = {project: string; src: string; at: number; media: MediaInfo | null};

// It plays while the pointer or the keyboard is on it.
const Tile: React.FC<{name: string; effects?: ClipEffects; on: boolean; shot?: Shot; onPress: () => void}> = ({name, effects, on, shot, onPress}) => {
  const [frame, setFrame] = useState<number | null>(null);
  const raf = useRef(0);
  const stop = () => {
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    setFrame(null);
  };
  const play = () => {
    if (!effects || raf.current) return;
    const start = performance.now();
    const tick = (now: number) => {
      setFrame(Math.floor((Math.max(0, now - start) / 1000) * FPS) % LENGTH);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  return (
    <button type="button" className={`cut-tile ${on ? 'on' : ''}`} aria-pressed={on} disabled={!shot} onClick={onPress}
      onPointerEnter={play} onPointerLeave={stop} onFocus={(e) => e.target.matches(':focus-visible') && play()} onBlur={stop}>
      <span className="cut-face" aria-hidden="true">
        {effects ? (
          <EffectLayer effects={effects} seed={name} frame={frame ?? STILL} frames={LENGTH} fps={FPS} width={TILE_W} height={TILE_H}>
            {shot ? <SourcePoster {...shot} /> : <i className="cut-first" />}
          </EffectLayer>
        ) : <IconNone size={20} />}
      </span>
      <span className="preset-name">{name}</span>
    </button>
  );
};

type Props = {
  project: string;
  edit: EditDoc;
  media: MediaInfo[];
  at: number; // the place of the shot they are for, -1 without one
  update: Update;
  endGroup: () => void;
  onPlay: (id: string) => void; // plays this shot once
  onShow: (id: string) => void; // the playhead goes to this shot, unless it is on it
};

export const EffectsPanel: React.FC<Props> = React.memo(function EffectsPanel({project, edit, media, at, update, endGroup, onPlay, onShow}) {
  const clip = edit.clips[at];
  const now = clip?.effects;
  const shot = clip && {project, src: clip.src, at: (clip.in + clip.out) / 2, media: media.find((m) => m.src === clip.src) ?? null};
  const active: {kind: EffectKind; type: string; amount: number}[] = (['look', 'move', 'over'] as const).flatMap((kind) =>
    [now?.[kind] ?? []].flat().map((one) => ({kind, type: one.type, amount: amountOf(one)})));

  const put = (effects: ClipEffects | undefined) => {
    if (!clip) return;
    update((e) => setEffects(e, effects, clip.id));
    if (effects?.move && effects.move.type !== now?.move?.type) onPlay(clip.id);
    else onShow(clip.id);
  };
  const tiles = (kind: EffectKind, types: readonly string[]) => (
    <div className="cut-grid">
      {types.map((type) => (
        <Tile key={type} name={NAMES[kind][type]} effects={readEffects({[kind]: {type}})} shot={shot} on={active.some((one) => one.kind === kind && one.type === type)}
          onPress={() => put(toggleEffect(now, kind, type))} />
      ))}
    </div>
  );

  return (
    <div className="presets" data-effects>
      <div className="cut-head">
        <h3>{clip ? `Shot ${at + 1}` : 'Effects'}</h3>
        {clip ? (
          <>
            <button type="button" className="icon-btn" aria-label="Play this shot" title="Play this shot" onClick={() => onPlay(clip.id)}><IconPlay size={14} /></button>
            <button type="button" className="cut-all" disabled={setEffects(edit, now) === edit} onClick={() => update((e) => setEffects(e, now))}
              title={now ? "This shot's effects on every shot of the video" : 'No effects on any shot of the video'}>Apply to all</button>
          </>
        ) : null}
      </div>
      {active.map(({kind, type, amount}) => (
        <div key={type} className="row fx-on" data-effect={type}>
          <Num label={NAMES[kind][type]} unit="%" value={Math.round(amount * 100)} step={5} min={0} max={100} slider={{min: 0, max: 100, step: 1}} onBlur={endGroup}
            onChange={(percent) => update((e) => setEffects(e, setAmount(now!, kind, type, percent / 100), clip.id), {group: `effect:${clip.id}:${type}`})} />
          <button type="button" className="icon-btn" aria-label={`Remove ${NAMES[kind][type]}`} title="Remove" onClick={() => put(toggleEffect(now, kind, type))}><IconClose size={14} /></button>
        </div>
      ))}
      {clip ? null : <p className="muted small">Effects go on a shot, so add one first.</p>}
      <h3>Recipes</h3>
      <div className="cut-grid">
        <Tile name="None" on={!!clip && !now} shot={shot} onPress={() => put(undefined)} />
        {RECIPES.map(({name, effects}) => <Tile key={name} name={name} effects={effects} shot={shot} on={sameEffects(now, effects)} onPress={() => put(effects)} />)}
      </div>
      <h3>Color</h3>
      {tiles('look', LOOK_TYPES)}
      <h3>Camera</h3>
      {tiles('move', MOVE_TYPES)}
      <h3>On top</h3>
      {tiles('over', OVER_TYPES)}
    </div>
  );
});
