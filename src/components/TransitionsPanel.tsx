// The library's transitions, each playing on two drawn pictures, and the one on the cut the creator is at.
import React, {useEffect, useRef, useState} from 'react';
import {transitionLook} from '../../remotion/transitionLook.ts';
import {TransitionLayer, TransitionLight} from '../../remotion/transitions.tsx';
import {LONGEST_TRANSITION, SHORTEST_TRANSITION, TRANSITIONS, TRANSITION_SECONDS, WAYS, choiceOf, setTransition, transitionSeconds, type TransitionChoice} from '../../shared/transitions.ts';
import {clipFrames, type EditDoc, type Transition, type TransitionType} from '../../shared/types.ts';
import type {Update} from './EditView.tsx';
import {Num} from './InspectorParts.tsx';
import {IconBack, IconNone, IconPlay} from './icons.tsx';
import '../transitions.css';

const TILE = 90; // px, about a tile's width: what the pictures' blur is measured by
const [LEAD, MOVE, REST] = [350, 750, 650]; // ms of the first picture, the way over (slower than in a video) and the second
// How far along a tile rests, where halfway wouldn't show what it does.
const STILL: Partial<Record<TransitionType, number>> = {flash: 0.22, 'dip-black': 0.3, 'dip-white': 0.3, spin: 0.4, 'zoom-in': 0.42, 'zoom-out': 0.32, circle: 0.4, split: 0.4};

const round = (seconds: number): number => Math.round(seconds * 100) / 100;

// `at` of the way (0 to 1) from the first picture into the second.
const Pictures: React.FC<{type: TransitionType; at: number}> = ({type, at}) => {
  const look = at > 0 && at < 1 ? transitionLook(type, at) : null;
  return (
    <>
      {at < 1 ? <TransitionLayer layer={look?.before} width={TILE}><i className="cut-first" /></TransitionLayer> : null}
      {at > 0 ? <TransitionLayer layer={look?.after} width={TILE}><i className="cut-second" /></TransitionLayer> : null}
      <TransitionLight over={look?.over} />
    </>
  );
};

// It plays while the pointer or the keyboard is on it.
const Tile: React.FC<{name: string; type?: TransitionType; on: boolean; disabled: boolean; onPress: () => void}> = ({name, type, on, disabled, onPress}) => {
  const [at, setAt] = useState<number | null>(null);
  const raf = useRef(0);
  const stop = () => {
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    setAt(null);
  };
  const play = () => {
    if (!type || raf.current) return;
    const start = performance.now();
    const tick = (now: number) => {
      setAt(Math.min(1, Math.max(0, (((now - start) % (LEAD + MOVE + REST)) - LEAD) / MOVE)));
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  return (
    <button type="button" className={`cut-tile ${on ? 'on' : ''}`} aria-pressed={on} disabled={disabled} onClick={onPress}
      onPointerEnter={play} onPointerLeave={stop} onFocus={(e) => e.target.matches(':focus-visible') && play()} onBlur={stop}>
      <span className="cut-face">{type ? <Pictures type={type} at={at ?? STILL[type] ?? 0.5} /> : <IconNone size={20} />}</span>
      <span className="preset-name">{name}</span>
    </button>
  );
};

type Props = {
  edit: EditDoc;
  cut: number; // the place of the shot the cut leads into, -1 without one
  update: Update;
  endGroup: () => void;
  onPlay: (id: string) => void; // the cut into this shot becomes the one picked, and plays
};

export const TransitionsPanel: React.FC<Props> = ({edit, cut, update, endGroup, onPlay}) => {
  const clip = cut > 0 ? edit.clips[cut] : undefined;
  const now = clip?.transition;
  const choice = now && choiceOf(now.type);
  const [lastWay, setLastWay] = useState(0); // a new one that moves goes the way the last did
  const ways = (choice?.types.length ?? 0) > 1;
  const way = ways ? choice!.types.indexOf(now!.type) : lastWay;
  const shot = clip ? clipFrames(clip, edit.fps) / edit.fps : 0; // it is over by the end of the shot it leads into
  const most = Math.max(SHORTEST_TRANSITION, Math.min(LONGEST_TRANSITION, shot));

  const use = (type: TransitionType) => {
    if (!clip) return;
    update((e) => setTransition(e, {...now, type}, clip.id));
    onPlay(clip.id);
  };
  const typeOf = ({types}: TransitionChoice): TransitionType => types[types.length > 1 ? way : 0];
  const setLength = (seconds: number) => {
    if (!clip || !now) return;
    const dur = round(Math.min(most, Math.max(SHORTEST_TRANSITION, seconds)));
    const next: Transition = dur === TRANSITION_SECONDS ? {type: now.type} : {type: now.type, dur};
    update((e) => setTransition(e, next, clip.id), {group: `transition:${clip.id}`});
  };

  return (
    <div className="presets" data-transitions>
      <div className="cut-head">
        <h3>{clip ? <span aria-label={`Shot ${cut} to ${cut + 1}`}>Shot {cut} → {cut + 1}</span> : 'Transitions'}</h3>
        {clip ? (
          <>
            <button type="button" className="icon-btn" aria-label="Play this cut" title="Play this cut" onClick={() => onPlay(clip.id)}><IconPlay size={14} /></button>
            <button type="button" className="cut-all" disabled={setTransition(edit, now) === edit} onClick={() => update((e) => setTransition(e, now))}
              title={`${choice?.name ?? 'No transition'} on every cut of the video`}>Apply to all</button>
          </>
        ) : null}
      </div>
      {clip ? (
        <div className="row">
          <Num label="Length" unit="s" field="transition" value={now ? round(Math.min(shot, transitionSeconds(now))) : TRANSITION_SECONDS} step={0.05} min={SHORTEST_TRANSITION} max={most}
            slider={{min: SHORTEST_TRANSITION, max: LONGEST_TRANSITION, step: 0.05}} disabled={!now} onChange={setLength} onBlur={endGroup} />
          <div className="field">
            <span id="cut-way">Direction</span>
            <div className="seg cut-ways" role="group" aria-labelledby="cut-way">
              {WAYS.map((name, i) => (
                <button key={name} type="button" className={`to-${name}`} aria-label={name} title={`Move ${name}`} aria-pressed={ways && way === i} disabled={!ways}
                  onClick={() => {
                    setLastWay(i);
                    use(choice!.types[i]);
                  }}><IconBack size={14} /></button>
              ))}
            </div>
          </div>
        </div>
      ) : <p className="muted small">A transition goes between two shots, so add another shot first.</p>}
      <div className="cut-grid">
        <Tile name="None" on={!!clip && !now} disabled={!clip} onPress={() => clip && update((e) => setTransition(e, undefined, clip.id))} />
        {TRANSITIONS.map((one) => <Tile key={one.name} name={one.name} type={typeOf(one)} on={one === choice} disabled={!clip} onPress={() => use(typeOf(one))} />)}
      </div>
    </div>
  );
};
