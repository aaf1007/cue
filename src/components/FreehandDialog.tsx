import React, {useEffectEvent, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Player} from '@remotion/player';
import {Ink} from '../../remotion/Ink.tsx';
import {Vlog} from '../../remotion/Vlog.tsx';
import {drawFrames, MAX_DRAW_SECONDS, MAX_INK_POINTS, MAX_STROKES, starPoints, validInk, type Freehand, type InkStroke} from '../../shared/freehand.ts';
import {secondsFor} from '../../shared/timing.ts';
import {totalFrames, type EditDoc, type TextItem} from '../../shared/types.ts';
import {drawingSurface} from '../freehand.ts';
import {IconEraser, IconPen, IconPlay, IconRedo, IconSpark, IconUndo} from './icons.tsx';
import {NumInput} from './NumInput.tsx';
import '../freehand.css';

export type DrawingPatch = Pick<TextItem, 'x' | 'y' | 'w' | 'dur' | 'enter'> & {ink: Freehand};
export type DrawingSession = {edit: EditDoc; item?: TextItem; frame: number; from: number; len: number};
type Props = {
  session: DrawingSession;
  urls: Record<string, string>;
  blocked?: string;
  close: () => void;
  apply: (patch: DrawingPatch | null) => void;
};
const FULL = 'Start a second drawing to add more strokes.';
const COLORS = [
  ['Yellow', '#FFDD43'], ['Coral', '#FF675D'], ['Blue', '#5DA6FF'], ['Mint', '#50E6A8'], ['White', '#FFFFFF'],
] as const;
const TOOLS = [
  ['Pen', IconPen, 'Drag on the video to draw.'],
  ['Star', IconSpark, 'Click to place a star.'],
  ['Eraser', IconEraser, 'Click a stroke to remove it.'],
] as const;
type Tool = typeof TOOLS[number][0];

// Keep the video paused at the chosen frame while pointer samples arrive.
const Still = React.memo(function Still({session, urls}: Pick<Props, 'session' | 'urls'>): React.ReactElement {
  const {edit, frame, item} = session;
  const background = item ? {...edit, texts: edit.texts.filter(t => t.id !== item.id)} : edit;
  return <Player component={Vlog} inputProps={{edit: background, urls, paused: true}}
    initialFrame={frame} durationInFrames={totalFrames(edit)} compositionWidth={edit.width} compositionHeight={edit.height} fps={edit.fps}
    initiallyMuted controls={false} clickToPlay={false} doubleClickToFullscreen={false} spaceKeyToPlayOrPause={false}
    style={{width: '100%', height: '100%'}} numberOfSharedAudioTags={0} acknowledgeRemotionLicense
    errorFallback={({error}) => <span>{error.message}</span>} />;
});

export function FreehandDialog({session, urls, blocked, close, apply}: Props): React.ReactPortal {
  const {edit, frame, item, from, len} = session;
  const {width, height, fps} = edit;
  const modal = useRef<HTMLDialogElement>(null);
  const surface = useMemo(() => drawingSurface(edit, item), [edit, item]);
  const [tool, setTool] = useState<Tool>('Pen');
  const [color, setColor] = useState<string>(item?.ink?.strokes.at(-1)?.color ?? COLORS[0][1]);
  const [size, setSize] = useState(12);
  const [seconds, setSeconds] = useState(item?.ink?.seconds ?? 0.8);
  const [animate, setAnimate] = useState(!item?.enter);
  const [frames, setFrames] = useState(len);
  const [history, setHistory] = useState<InkStroke[][]>(() => [item?.ink?.strokes ?? []]);
  const [step, setStep] = useState(0);
  const strokes = history[step];
  const [problem, setProblem] = useState('');
  const [progress, setProgress] = useState(1);
  const replay = useRef(0);
  const pointer = useRef<{id: number; stroke: InkStroke} | null>(null);
  const [live, setLive] = useState<InkStroke>();
  const remaining = MAX_INK_POINTS - strokes.reduce((n, stroke) => n + stroke.points.length, 0);
  const thickness = size * Math.min(width, height) / 1080 / surface.scale;
  const reveal = drawFrames(seconds, frames, fps);
  const maxReveal = drawFrames(MAX_DRAW_SECONDS, frames, fps);
  const last = totalFrames(edit) - from;
  const help = TOOLS.find(([name]) => name === tool)![2];

  // The editor releases focus after a mouse click, so a shortcut can target the
  // document even while this modal owns the keyboard.
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || e.isComposing) return;
    if (e.target instanceof HTMLInputElement && e.target.type === 'number') return;
    e.preventDefault();
    e.stopPropagation();
    go(step + (e.shiftKey ? 1 : -1));
  });
  useLayoutEffect(() => {
    const dialog = modal.current!;
    window.addEventListener('keydown', shortcut, true);
    dialog.showModal();
    return () => {
      window.removeEventListener('keydown', shortcut, true);
      cancelAnimationFrame(replay.current);
      dialog.close();
    };
  }, []);

  function stop(): void {
    cancelAnimationFrame(replay.current);
    setProgress(1);
  }

  function play(): void {
    stop();
    const start = performance.now();
    const draw = (now: number): void => {
      const played = Math.floor((now - start) * fps / 1000) + 1;
      setProgress(Math.min(1, played / reveal));
      if (played < reveal) replay.current = requestAnimationFrame(draw);
    };
    draw(start);
  }

  function go(next: number): void {
    if (pointer.current || next < 0 || next >= history.length) return;
    stop();
    setProblem('');
    setStep(next);
  }

  function change(next: InkStroke[]): void {
    stop();
    if (next.length && !validInk({strokes: next, seconds})) {
      setProblem(FULL);
      return;
    }
    setProblem('');
    const recent = history.slice(Math.max(0, step - MAX_STROKES + 1), step + 1);
    setHistory([...recent, next]);
    setStep(recent.length);
  }

  function sample(event: PointerEvent, box: DOMRect): [number, number] {
    return [Math.max(0, Math.min(width, (event.clientX - box.left) * width / box.width)),
      Math.max(0, Math.min(height, (event.clientY - box.top) * height / box.height))];
  }

  function begin(e: React.PointerEvent<SVGSVGElement>): void {
    if (pointer.current || e.button !== 0 || e.ctrlKey) return;
    e.preventDefault();
    e.currentTarget.focus({preventScroll: true});
    stop();
    if (tool === 'Eraser') {
      const mark = (e.target as Element).closest('[data-ink-stroke]');
      if (mark) change(strokes.filter((_, index) => index !== Number(mark.getAttribute('data-ink-stroke'))));
      return;
    }
    if (strokes.length >= MAX_STROKES || remaining < 1) {
      setProblem(FULL);
      return;
    }
    const [x, y] = sample(e.nativeEvent, e.currentTarget.getBoundingClientRect());
    if (tool === 'Star') {
      const points = starPoints(x, y, Math.min(width, height) * 0.065).map(([px, py]) => surface.point(px, py));
      change([...strokes, {color, width: thickness, points}]);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    const stroke = {color, width: thickness, points: [surface.point(x, y)]};
    pointer.current = {id: e.pointerId, stroke};
    setLive(stroke);
  }

  function move(e: React.PointerEvent<SVGSVGElement>): void {
    if (pointer.current?.id !== e.pointerId) return;
    const {stroke} = pointer.current;
    const box = e.currentTarget.getBoundingClientRect();
    const points = [...stroke.points];
    for (const event of [...(e.nativeEvent.getCoalescedEvents?.() ?? []), e.nativeEvent]) {
      const [x, y] = surface.point(...sample(event, box));
      const [px, py] = points[points.length - 1];
      if (Math.hypot(x - px, y - py) * surface.scale < Math.min(width, height) / 720) continue;
      if (points.length === remaining) break;
      points.push([x, y]);
    }
    pointer.current.stroke = {...stroke, points};
    setLive(pointer.current.stroke);
  }

  function finish(e: React.PointerEvent<SVGSVGElement>): void {
    if (pointer.current?.id !== e.pointerId) return;
    if (e.type === 'pointerup') move(e);
    const {stroke} = pointer.current;
    pointer.current = null;
    setLive(undefined);
    if (e.type === 'pointerup') {
      change([...strokes, stroke]);
      if (stroke.points.length === remaining) setProblem('Point limit reached. Finish this drawing to start another.');
    }
  }

  function save(): void {
    if (blocked || !strokes.length || pointer.current) return;
    apply({
      ...(strokes === item?.ink?.strokes ? {} : surface.placement(strokes)),
      ...(item && frames === len ? {} : {dur: secondsFor(frames, fps)}),
      enter: animate ? undefined : item?.enter ?? 'none',
      ink: {strokes, seconds},
    });
  }

  return createPortal(
    <dialog className="cut-review freehand" aria-label="Draw on video" ref={modal} onCancel={close} onKeyDown={e => e.stopPropagation()}>
      <header className="review-top">
        <IconPen size={18} /><b>{item ? 'Edit drawing' : 'Draw'}</b>
        <span className="ink-time">{(frame / fps).toFixed(2)} s</span>
        <button className="icon-btn" disabled={!step || !!live} aria-label="Undo stroke" title="Undo" onClick={() => go(step - 1)}><IconUndo /></button>
        <button className="icon-btn" disabled={step === history.length - 1 || !!live} aria-label="Redo stroke" title="Redo" onClick={() => go(step + 1)}><IconRedo /></button>
        <button className="ink-clear" disabled={!strokes.length || !!live} onClick={() => change([])}>Clear</button>
      </header>
      <div className="ink-body">
        <div className="review-player">
          {!blocked && <div className="ink-frame" style={{'--ratio': width / height} as React.CSSProperties}>
            <Still session={session} urls={urls} />
            <svg className="ink-pad" tabIndex={-1} viewBox={`0 0 ${width} ${height}`} aria-label="Drawing canvas" data-tool={tool}
              onPointerDown={begin} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
              <g transform={surface.transform}>
                <Ink strokes={strokes} progress={progress} />
                {live && <Ink strokes={[live]} />}
              </g>
            </svg>
          </div>}
        </div>
        <div className="ink-controls">
          <div className="seg" role="group" aria-label="Drawing tool">
            {TOOLS.map(([name, Icon]) => <button key={name} title={name} aria-label={name} aria-pressed={tool === name}
              onClick={() => {stop(); setTool(name);}}><Icon size={18} /></button>)}
          </div>
          <p aria-live="polite">{help}</p>
          <div className="ink-colors" role="group" aria-label="Ink color">
            {COLORS.map(([name, hex]) => <button key={name} style={{background: hex}} title={name} aria-label={name}
              aria-pressed={color === hex} onClick={() => {setColor(hex); if (tool === 'Eraser') setTool('Pen');}} />)}
            <input type="color" aria-label="Custom ink color" title="Custom color" value={color} onChange={e => {
              setColor(e.target.value.toUpperCase());
              if (tool === 'Eraser') setTool('Pen');
            }} />
          </div>
          <label className="ink-slider"><span>Brush size</span><output>{Math.round(thickness * surface.scale)} px</output>
            <input type="range" aria-label="Brush size" min={3} max={40} value={size} disabled={tool === 'Eraser'}
              onChange={e => setSize(e.target.valueAsNumber)} style={{'--at': (size - 3) / 37} as React.CSSProperties} />
          </label>
          <label className="ink-toggle">Animate strokes<input className="switch" type="checkbox" checked={animate}
            onChange={e => {stop(); setAnimate(e.target.checked);}} /></label>
          {animate && <label className="ink-slider"><span>Draw time</span><output>{(reveal / fps).toFixed(2)} s</output>
            <input type="range" aria-label="Draw time" aria-valuetext={`${(reveal / fps).toFixed(2)} seconds`}
              min={1} max={maxReveal} disabled={maxReveal === 1} value={reveal}
              onChange={e => {stop(); setSeconds(Math.min(MAX_DRAW_SECONDS, e.target.valueAsNumber / fps));}}
              style={{'--at': (reveal - 1) / Math.max(1, maxReveal - 1)} as React.CSSProperties} />
          </label>}
          <label className="ink-duration">On screen
            <NumInput label="On screen in seconds" min={1 / fps} max={last / fps} step={0.1} value={frames / fps}
              onValue={n => {stop(); if (n != null) setFrames(Math.max(1, Math.min(last, Math.round(n * fps))));}} /> s
          </label>
          <button className="big-add ink-open" disabled={!animate || !strokes.length || !!live} onClick={play}><IconPlay />Replay ink</button>
        </div>
      </div>
      <footer className="drawing-footer">
        {blocked || problem ? <span role="alert">{blocked || problem}</span> :
          <span>{strokes.length} {strokes.length === 1 ? 'stroke' : 'strokes'} · {(from / fps).toFixed(2)}–{((from + frames) / fps).toFixed(2)} s</span>}
        <div className="row">
          <button onClick={close}>Cancel</button>
          {item && !strokes.length && !live
            ? <button className="danger" onClick={() => apply(null)} disabled={!!blocked}>Remove drawing</button>
            : <button className="primary" onClick={save} disabled={!!blocked || !strokes.length || !!live}>Done</button>}
        </div>
      </footer>
    </dialog>, document.body,
  );
}
