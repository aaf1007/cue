import React, {useEffect, useRef, useState} from 'react';
import type {InkStroke} from '../../shared/freehand.ts';
import {DrawingTools, PracticeInk} from './PracticeInk.tsx';
import {IconPause, IconPlay, IconPlus, IconRefresh} from '../components/icons.tsx';
import {PhotoWindow, ShotPhoto} from './WelcomeArtwork.tsx';
import {CameraGuide, WelcomeTitle} from './WelcomeGuide.tsx';
import {Postcard, SampleDirection, SampleSkill, SampleTrim, ToolPicker, type PracticeTool} from './WelcomeTools.tsx';
import './welcomePractice.css';

export type Ending = 'Swell' | 'Sunset';
type PickProps = {onChoose: (ending: Ending) => void};
type Drag = {x: number; y: number; id: number; moved: boolean};

export function PickEnding({onChoose}: PickProps): React.ReactElement {
  const deck = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>(null);
  const [over, setOver] = useState(false);
  const [missed, setMissed] = useState(false);

  function hit(event: React.PointerEvent): boolean {
    const box = strip.current!.getBoundingClientRect();
    return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
  }
  function start(event: React.PointerEvent<HTMLButtonElement>): void {
    if (!event.isPrimary || event.button !== 0) return;
    drag.current = {x: event.clientX, y: event.clientY, id: event.pointerId, moved: false};
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: React.PointerEvent<HTMLButtonElement>): void {
    const point = drag.current;
    if (!point || point.id !== event.pointerId || !event.currentTarget.hasPointerCapture(point.id)) return;
    const x = event.clientX - point.x, y = event.clientY - point.y;
    if (!point.moved && Math.hypot(x, y) < 5) return;
    point.moved = true;
    event.currentTarget.dataset.drag = 'true';
    event.currentTarget.style.translate = x + 'px ' + y + 'px';
    setOver(hit(event));
  }
  function release(event: React.PointerEvent<HTMLButtonElement>): void {
    delete event.currentTarget.dataset.drag;
    event.currentTarget.style.removeProperty('translate');
    setOver(false);
  }

  return <>
    <WelcomeTitle mark="ending.">Pick your</WelcomeTitle>
    <CameraGuide key={over ? 'over' : missed ? 'missed' : 'pick'} celebrate={over}
      hint="The wave makes a big finish. Go with the sunset for a quieter one.">
      {over ? 'Right there! Let go to play your three shots.' :
        missed ? 'Try the yellow box, or click either photo to play your cut.' :
          'Drag a photo into the last shot, or just click your favorite.'}
    </CameraGuide>
    <div className="welcome-deck" ref={deck}>
      <div className="welcome-note" aria-hidden="true">You’re the<br/>director!
        <svg viewBox="0 0 88 35" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 5c12 28 62 14 37 3-16-7-10 20 39 19M69 18l13 9-15 5"/>
        </svg>
      </div>
      {(['Swell', 'Sunset'] as const).map(ending => <button type="button" key={ending}
        aria-label={ending === 'Swell' ? 'End on the wave' : 'End at sunset'} data-shot={ending} className="welcome-pick"
        onPointerDown={start} onPointerMove={move} onLostPointerCapture={release} onPointerCancel={release}
        onPointerUp={event => {
          if (drag.current?.id !== event.pointerId || !drag.current.moved) return;
          if (hit(event)) onChoose(ending);
          else setMissed(true);
        }}
        onClick={event => {
          // Pointer capture can deliver a click on the original photo even after a missed drop.
          if (!event.detail || !drag.current?.moved) onChoose(ending);
        }}>
        <PhotoWindow shot={ending}/>
      </button>)}
    </div>
    <div className="welcome-strip" ref={strip} aria-label="Practice edit">
      <small>Pacific Coast</small><small>Practice edit</small>
      {(['Arrival','Paddle'] as const).map(shot => <div key={shot} className="welcome-cell">
        <ShotPhoto shot={shot}/><span>{shot} · 1s</span>
      </div>)}
      <button type="button" className="welcome-target" data-over={over}
        onClick={() => deck.current?.querySelector('button')?.focus()}><IconPlus size={16}/> Last shot</button>
    </div>
  </>;
}

export function PracticePlayback({ending, reduced = false}: {ending: Ending; reduced?: boolean}): React.ReactElement {
  const shots = ['Arrival', 'Paddle', ending] as const;
  const [tool, setTool] = useState<PracticeTool>('Skills');
  const [postcard, setPostcard] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [lengths, setLengths] = useState([1, 1, 1]);
  const [drawings, setDrawings] = useState<InkStroke[][]>([[], [], []]);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(() => !reduced && !matchMedia('(prefers-reduced-motion: reduce)').matches);
  const finished = frame === shots.length;
  const index = Math.min(frame, shots.length - 1);
  const seconds = lengths[index];
  const tips: Record<PracticeTool, string> = {
    Skills: postcard ? 'Pick another shot to see its title.' :
      (ending === 'Swell' ? 'Big finish.' : 'A quiet ending.') + ' Try a Skill. Nothing gets installed or sent.',
    Direct: zoomed ? 'Closer! Undo the zoom to see the wide shot again.' : 'What if we got a little closer for the ending?',
    Trim: 'Hold a shot longer, then play your cut.',
    Draw: 'Press Play to bring your drawing to life.',
  };
  const seek = (target: number): void => {
    setPlaying(false);
    setFrame(target);
  };
  const onDraw = (strokes: InkStroke[]): void => {
    setPlaying(false);
    setDrawings(drawings.map((old, i) => i === index ? strokes : old));
  };
  useEffect(() => {
    if (!playing || finished) return;
    const timer = setTimeout(() => setFrame(value => value + 1), seconds * 1000);
    return () => clearTimeout(timer);
  }, [frame, playing, finished, seconds]);

  return <>
    <WelcomeTitle mark="cut!">That’s a</WelcomeTitle>
    <CameraGuide key={tool} celebrate hint={tool === 'Skills' ?
      'Some Skills draw graphics on your Mac. You review the engine separately before it runs.' :
      'Use the playback button in the corner. Pick a thumbnail to jump to that shot.'}>
      {tips[tool]}
    </CameraGuide>
    <section className="welcome-editor" aria-label="Practice editor">
      <div className="welcome-monitor">
        <button type="button" className="welcome-playback" data-zoomed={zoomed && shots[index] === ending ? ending : undefined}
          aria-label={(finished ? 'Replay' : playing ? 'Pause' : 'Play') + ' practice edit'}
          onClick={() => {
            if (finished) setFrame(0);
            setPlaying(finished || !playing);
          }}>
          <ShotPhoto shot={shots[index]}/>
          {postcard && <Postcard shot={shots[index]}/>}
          <PracticeInk key={index} active={tool === 'Draw' && (!playing || finished)}
            animate={playing && !finished && !reduced} seconds={seconds} strokes={drawings[index]} onChange={onDraw}/>
          <span data-current={shots[index]}>
            {finished ? <IconRefresh size={14}/> : playing ? <IconPause size={14}/> : <IconPlay size={14}/>}
            {finished ? 'Replay  ·  ' + lengths.reduce((sum, n) => sum + n) + 's' :
              (index + 1) + ' / 3  ·  ' + shots[index]}
          </span>
        </button>
        <div className="welcome-track" role="group" aria-label="Jump to a shot">
          {shots.map((shot, i) => <button key={shot} aria-pressed={index === i} data-seek={shot}
            aria-label={shot + ' · ' + lengths[i] + 's'} style={{flexGrow: lengths[i]}} onClick={() => seek(i)}>
            <ShotPhoto shot={shot}/><span><span>{shot} · </span>{lengths[i]}s</span>
          </button>)}
        </div>
      </div>
      <div className="welcome-tools">
        <ToolPicker tool={tool} onSelect={next => {
          if (next === 'Trim' || next === 'Draw') setPlaying(false);
          setTool(next);
        }}/>
        {tool === 'Skills' && <SampleSkill applied={postcard} onToggle={() => setPostcard(!postcard)}/>}
        {tool === 'Direct' && <SampleDirection wave={ending === 'Swell'} zoomed={zoomed} onToggle={() => {
          seek(shots.length - 1);
          setZoomed(!zoomed);
        }}/>}
        {tool === 'Trim' && <SampleTrim shot={shots[index]} seconds={seconds} onTrim={length => {
          seek(index);
          setLengths(lengths.map((n, i) => i === index ? length : n));
        }}/>}
        {tool === 'Draw' && <DrawingTools strokes={drawings[index]} onChange={onDraw}/>}
      </div>
    </section>
  </>;
}
