import React, {useEffect, useState} from 'react';
import {Ink} from '../../remotion/Ink.tsx';
import {MAX_INK_POINTS, MAX_STROKES, starPoints, type InkPoint, type InkStroke} from '../../shared/freehand.ts';

type Props = {strokes: InkStroke[]; onChange: (next: InkStroke[]) => void};
type PenEvent = React.PointerEvent<SVGSVGElement>;
const pen = {width: 4, color: '#ffed5e'};

function sample(event: PenEvent): InkPoint {
  const box = event.currentTarget.getBoundingClientRect();
  return [400 * (event.clientX - box.x) / box.width, 220 * (event.clientY - box.y) / box.height];
}

function room(strokes: InkStroke[]): number {
  return strokes.length >= MAX_STROKES ? 0 : MAX_INK_POINTS - strokes.reduce((sum, s) => sum + s.points.length, 0);
}

export function PracticeInk({strokes, active, animate, seconds, onChange}: Props & {
  active: boolean; animate: boolean; seconds: number;
}): React.ReactElement {
  const [live, setLive] = useState<{id: number; points: InkPoint[]}>();
  const [progress, setProgress] = useState(0);
  const reveal = animate && strokes.length > 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    if (!reveal) return;
    const start = performance.now();
    const draw = (now: number): void => {
      const next = (now - start) / (seconds * 600);
      setProgress(next);
      if (next < 1) frame = requestAnimationFrame(draw);
    };
    let frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [reveal, seconds]);

  return <svg className="welcome-ink" data-active={active} viewBox="0 0 400 220" preserveAspectRatio="none" aria-hidden="true"
    onClick={event => event.stopPropagation()}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0 || !room(strokes)) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setLive({id: event.pointerId, points: [sample(event)]});
    }}
    onPointerMove={event => {
      if (live?.id !== event.pointerId || live.points.length >= room(strokes)) return;
      setLive({...live, points: [...live.points, sample(event)]});
    }}
    onPointerUp={event => {
      if (live?.id !== event.pointerId) return;
      const points = [...live.points, sample(event)].slice(0, room(strokes));
      if (points.length) onChange([...strokes, {...pen, points}]);
      setLive(undefined);
    }}
    onPointerCancel={() => setLive(undefined)} onLostPointerCapture={() => setLive(undefined)}>
    <Ink strokes={strokes} progress={reveal ? progress : 1}/>
    {live && <Ink strokes={[{...pen, points: live.points}]}/>}
  </svg>;
}

export function DrawingTools({strokes, onChange}: Props): React.ReactElement {
  const small = strokes.length % 2 === 1;
  const points = starPoints(343 - strokes.length % 8 * 41, small ? 31 : 44, small ? 13 : 22);
  return <>
    <p>Draw on the picture or stamp a star. Your marks stay on this shot.</p>
    <div className="welcome-pens">
      <button className="welcome-stamp" disabled={room(strokes) < points.length}
        onClick={() => onChange([...strokes, {...pen, points}])}>Stamp a star</button>
      <button className="welcome-erase" disabled={!strokes.length} onClick={() => onChange(strokes.slice(0, -1))}>Undo</button>
    </div>
    <small>{room(strokes) < points.length ? 'Undo a stroke to make more room.' :
      'In Cue, pause and choose Draw above the player. Play to watch your strokes appear.'}</small>
  </>;
}
