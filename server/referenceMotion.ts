import {SMOOTH_MOVES, smoothMoveAt} from '../shared/effects.ts';
import type {Effect, MoveType} from '../shared/types.ts';

export const side = 48;
export const motionInterval = 3;
const edge = 6;
const samplesPerQuadrant = (side / 2 - edge) ** 2;
type SmoothMove = typeof SMOOTH_MOVES[number];
type Moment = {image: Uint8Array; progress: number};

// Compare the same places in both images after accounting for a possible
// camera move. Small translations need subpixel sampling even at full strength.
function difference(a: Moment, b: Moment, type: SmoothMove, amount: number): number[] {
  const start = smoothMoveAt(type, amount, a.progress);
  const end = smoothMoveAt(type, amount, b.progress);
  const scale = start.scale / end.scale;
  const center = (1 - scale) * (side - 1) / 2;
  const dx = center + (start.x - end.x * scale) * side;
  const dy = center + (start.y - end.y * scale) * side;
  const error = [0, 0, 0, 0];
  // Leave room at the edges for the largest possible displacement.
  for (let y = edge; y < side - edge; y++) {
    const py = y * scale + dy;
    const row = Math.floor(py);
    const fy = py - row;
    for (let x = edge; x < side - edge; x++) {
      const px = x * scale + dx;
      const column = Math.floor(px);
      const fx = px - column;
      const i = row * side + column;
      const top = a.image[i] * (1 - fx) + a.image[i + 1] * fx;
      const bottom = a.image[i + side] * (1 - fx) + a.image[i + side + 1] * fx;
      const intensity = top * (1 - fy) + bottom * fy;
      const quadrant = (x < side / 2 ? 0 : 1) + (y < side / 2 ? 0 : 2);
      // Stationary captions are fixed to the screen. Pixels that didn't
      // change offer no evidence about how the image behind them moved.
      const target = b.image[y * side + x];
      const raw = Math.abs(a.image[y * side + x] - target);
      error[quadrant] += Math.min(50, raw * 1.25, Math.abs(intensity - target));
    }
  }
  return error;
}

// Require the same move to explain both halves, across most of the image.
// A moving subject, a title appearing or a single jump is insufficient.
export function estimateMove(images: Uint8Array[], from: number, to: number): Effect<MoveType> | undefined {
  const length = to - from - 1;
  const first = Math.ceil((from + .05 * length) / motionInterval);
  const last = Math.floor((from + .95 * length) / motionInterval);
  if (last - first < 2) return;
  const [a, b, c] = [first, Math.round((first + last) / 2), last].map(i =>
    ({image:images[i], progress:(i * motionInterval - from) / length}));
  const halves = [[a,b], [b,c]].map(([start, end]) =>
    ({start, end, still:difference(start, end, 'push-in', 0)}));
  const enoughDetail = (error: number) => error > samplesPerQuadrant * 2;
  if (halves.some(part => part.still.filter(enoughDetail).length < 3)) return;
  let best: Effect<MoveType> | undefined;
  let high = 0;
  let runnerUp = 0;
  for (const type of SMOOTH_MOVES) {
    for (const amount of [.25, .5, .75, 1]) {
      let score = 0;
      for (const {start, end, still} of halves) {
        const moved = difference(start, end, type, amount);
        const gains = still.map((base, i) => enoughDetail(base) ? 1 - moved[i] / base : 0);
        if (gains.filter(gain => gain > .3).length < 3) {
          score = 0;
          break;
        }
        score += gains.reduce((sum, gain) => sum + gain, 0) / (gains.length * halves.length);
      }
      if (score > high) {
        if (best?.type !== type) runnerUp = high;
        high = score;
        best = {type, amount};
      } else if (best?.type !== type) runnerUp = Math.max(runnerUp, score);
    }
  }
  // Random grain can improve slightly under almost any resampling. Require
  // a substantial reduction in error and one clear direction of motion.
  return high > .45 && high - runnerUp > .08 ? best : undefined;
}
