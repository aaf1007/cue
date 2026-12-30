// Coordinates are in the drawing's own viewBox. The timeline stores placement and
// timing separately, so moving the overlay never rewrites the pen samples.
export type InkPoint = [x: number, y: number];
export type InkStroke = {color: string; width: number; points: InkPoint[]};
export type Freehand = {strokes: InkStroke[]; seconds: number};

export const MAX_STROKES = 128;
export const MAX_INK_POINTS = 8192;
export const MAX_DRAW_SECONDS = 3;

export function validInk(value: unknown): value is Freehand {
  const ink = value as Freehand | null;
  if (!ink || !Number.isFinite(ink.seconds) || ink.seconds <= 0 || ink.seconds > MAX_DRAW_SECONDS) return false;
  if (!Array.isArray(ink.strokes) || !ink.strokes.length || ink.strokes.length > MAX_STROKES) return false;
  let count = 0;
  for (const stroke of ink.strokes) {
    if (typeof stroke?.color !== 'string' || !/^#[\da-f]{6}$/i.test(stroke.color)) return false;
    if (!Number.isFinite(stroke.width) || stroke.width < 0.01 || stroke.width > 32768) return false;
    if (!Array.isArray(stroke.points) || !stroke.points.length) return false;
    count += stroke.points.length;
    if (count > MAX_INK_POINTS) return false;
    for (const point of stroke.points) {
      if (!Array.isArray(point) || point.length !== 2 ||
        !point.every(v => Number.isFinite(v) && Math.abs(v) <= 1e6)) return false;
    }
  }
  return true;
}

export function inkBounds(strokes: InkStroke[]): {x: number; y: number; width: number; height: number} {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const stroke of strokes) {
    const radius = stroke.width / 2;
    for (const [px, py] of stroke.points) {
      x = Math.min(x, px - radius);
      y = Math.min(y, py - radius);
      right = Math.max(right, px + radius);
      bottom = Math.max(bottom, py + radius);
    }
  }
  return {x, y, width: right - x, height: bottom - y};
}

// Keep the rest of even a short overlay readable after the last stroke.
export function drawFrames(seconds: number, len: number, fps: number): number {
  return Math.max(1, Math.min(Math.round(seconds * fps), Math.floor(len * 0.6)));
}

// Repeated corners give the sparkle a sharp point on the same smoothed path as pen strokes.
export function starPoints(x: number, y: number, radius: number): InkPoint[] {
  const points: InkPoint[] = [];
  for (let i = 0; i < 8; i++) {
    const angle = i * Math.PI / 4;
    const r = radius * (i % 2 ? 0.31 : 1);
    const p: InkPoint = [x + r * Math.cos(angle), y + r * Math.sin(angle)];
    points.push(p);
    if (i % 2 === 0) points.push(p);
  }
  return [...points, points[0]];
}
