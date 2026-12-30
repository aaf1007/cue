import React, {useEffect, useRef, useState} from 'react';
import {Icon} from './art.tsx';
import {shots} from '../project.ts';

const colors = {White: '#fff', Yellow: '#fff13f', Pink: '#ff398e', Blue: '#2268fa'};
type Stroke = {ink: string; path: Path2D; length: number};

function sample(ink: string, d: string): Stroke {
  const curve = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  curve.setAttribute('d', d);
  return {ink, path: new Path2D(d), length: curve.getTotalLength()};
}

function point(event: React.PointerEvent<HTMLCanvasElement>): [number, number] {
  const canvas = event.currentTarget;
  const box = canvas.getBoundingClientRect();
  return [(event.clientX - box.left) / box.width * canvas.width, (event.clientY - box.top) / box.height * canvas.height];
}

export function Drawing({active}: {active: boolean}): React.ReactElement {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const pointer = useRef<{id: number; x: number; y: number} | null>(null);
  const [ink, setInk] = useState(colors.White);
  const [empty, setEmpty] = useState(false);
  const [replaying, setReplaying] = useState(false);
  const shot = shots[2];

  function draw(progress = strokes.current.length): void {
    const surface = canvas.current!;
    const context = surface.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, surface.width, surface.height);
    context.lineWidth = 9;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    for (const [index, stroke] of strokes.current.entries()) {
      if (progress <= index) break;
      // One growing dash traces the current stroke. Completed strokes stay intact.
      const fraction = progress - index;
      context.setLineDash(fraction < 1 ? [fraction * stroke.length, stroke.length + 1] : []);
      context.strokeStyle = stroke.ink;
      context.stroke(stroke.path);
    }
  }

  useEffect(() => {
    strokes.current = [
      sample(colors.White, 'M130 787C27 711 224 607 373 621S428 765 216 796C67 813 61 705 237 652'),
      sample(colors.Yellow, 'M410 573l8-55M455 590l45-46M479 631l56-13'),
    ];
    draw();
  }, []);

  useEffect(() => {
    if (!replaying || !active) {
      if (!active) setReplaying(false);
      draw();
      return;
    }
    const started = performance.now();
    const count = strokes.current.length;
    const duration = Math.min(4500, count * 560);
    let request: number;
    function advance(now: number): void {
      if (now - started >= duration) {
        setReplaying(false);
        return;
      }
      draw(count * (now - started) / duration);
      request = requestAnimationFrame(advance);
    }
    request = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(request);
  }, [active, replaying]);

  function begin(event: React.PointerEvent<HTMLCanvasElement>): void {
    if (event.button !== 0 || pointer.current !== null) return;
    setReplaying(false);
    event.currentTarget.setPointerCapture(event.pointerId);
    const path = new Path2D();
    const [x, y] = point(event);
    pointer.current = {id: event.pointerId, x, y};
    path.moveTo(x, y);
    path.lineTo(x + .1, y);
    strokes.current.push({ink, path, length: .1});
    setEmpty(false);
    draw();
  }

  return <>
    <div className="canvas-frame relative overflow-hidden">
      <img src={shot.src} alt={shot.description} width="344" height="608" loading="lazy" className="h-auto w-full" />
      <canvas ref={canvas} width="688" height="1216" aria-label="Try drawing on the surfer photo with a pointer"
        className="absolute inset-0 size-full cursor-crosshair touch-none" onPointerDown={begin}
        onPointerMove={event => {
          const previous = pointer.current;
          if (event.pointerId !== previous?.id) return;
          const [x, y] = point(event);
          const stroke = strokes.current.at(-1)!;
          stroke.length += Math.hypot(x - previous.x, y - previous.y);
          stroke.path.lineTo(x, y);
          pointer.current = {id: event.pointerId, x, y};
          draw();
        }}
        onLostPointerCapture={() => {pointer.current = null;}} />
    </div>
    <div className="pencils relative mx-auto flex w-fit items-center rounded-full bg-white px-2 py-1" role="group" aria-label="Drawing tools">
      {Object.entries(colors).map(([name, color]) =>
        <button type="button" key={name} aria-label={name + ' ink'} aria-pressed={color === ink}
          data-ink={name} onClick={() => setInk(color)}>
          <span className="aspect-square w-3/5 rounded-full border border-black/15" style={{backgroundColor: color}} />
        </button>)}
      <button type="button" aria-label="Undo last stroke" disabled={empty || replaying} className="undo" onClick={() => {
        if (pointer.current !== null) return;
        strokes.current.pop();
        setEmpty(!strokes.current.length);
        draw();
      }}><Icon name="undo" /></button>
      <button type="button" aria-label={replaying ? 'Stop replay' : 'Replay drawing'} disabled={empty}
        className="text-cue" onClick={() => {if (!pointer.current) setReplaying(!replaying);}}>
        <Icon name={replaying ? 'stop' : 'play'} />
      </button>
    </div>
    <p className="hint">Draw, then press play</p>
  </>;
}
