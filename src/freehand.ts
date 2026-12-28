import {ANCHOR, lookFor, placementOf} from '../remotion/styles.ts';
import {inkBounds, type InkPoint, type InkStroke} from '../shared/freehand.ts';
import type {EditDoc, TextItem} from '../shared/types.ts';

// The drawing pad spans the whole frame. Existing marks stay in their original
// coordinates even when the overlay has since been moved, scaled or rotated.
export function drawingSurface(edit: EditDoc, item?: TextItem) {
  const {width, height} = edit;
  const at = item && placementOf(item, lookFor(edit.style), width, height);
  const bounds = item?.ink && inkBounds(item.ink.strokes);
  const anchor = at ? ANCHOR[at.align] : 0.5;
  const scale = at && bounds && at.w > 0 ? at.w * width / bounds.width : 1;
  const radians = (item?.turn ?? 0) * Math.PI / 180;
  const a = scale * Math.cos(radians);
  const b = scale * Math.sin(radians);
  const cx = bounds ? bounds.x + bounds.width / 2 : 0;
  const cy = bounds ? bounds.y + bounds.height / 2 : 0;
  const left = at && bounds ? (at.x + (0.5 - anchor) * at.w) * width - a * cx + b * cy : 0;
  const top = at && bounds ? at.y * height + bounds.height * scale / 2 - b * cx - a * cy : 0;
  const transform = `matrix(${a} ${b} ${-b} ${a} ${left} ${top})`;

  function point(x: number, y: number): InkPoint {
    const dx = x - left, dy = y - top;
    const local = (value: number): number => Math.round(value / (scale * scale) * 100) / 100;
    return [local(a * dx + b * dy), local(a * dy - b * dx)];
  }

  // Recenter the selection box around all marks without moving the ink under it.
  function placement(strokes: InkStroke[]): Pick<TextItem, 'x' | 'y' | 'w'> {
    const box = inkBounds(strokes);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const w = box.width * scale / width;
    return {
      x: (a * x - b * y + left) / width + (anchor - 0.5) * w,
      y: (b * x + a * y + top - box.height * scale / 2) / height,
      w,
    };
  }
  return {transform, scale, point, placement};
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
