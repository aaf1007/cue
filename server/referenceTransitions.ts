import {LONGEST_TRANSITION, SHORTEST_TRANSITION} from '../shared/transitions.ts';
import type {Transition} from '../shared/types.ts';
import {side} from './referenceMotion.ts';

// Sixteen regions are enough to check whether the whole picture is blending
// into a different one. Their colors are discarded with the analysis frames.
export function regions(rgb: Buffer): Uint8Array {
  const cells = new Uint8Array(4 * 4 * 3);
  let at = 0;
  for (let y = 0; y < side; y += side / 4) {
    for (let x = 0; x < side; x += side / 4) {
      let r = 0, g = 0, b = 0;
      for (let row = y + 1; row < y + side / 4; row += 3) {
        for (let col = x + 1; col < x + side / 4; col += 3) {
          const i = 3 * (row * side + col);
          r += rgb[i];
          g += rgb[i + 1];
          b += rgb[i + 2];
        }
      }
      cells[at++] = r / 16;
      cells[at++] = g / 16;
      cells[at++] = b / 16;
    }
  }
  return cells;
}

export const distance = (a: Uint8Array, b: Uint8Array): number => {
  let error = 0;
  for (let i = 0; i < a.length; i++) error += Math.abs(a[i] - b[i]);
  return error / a.length;
};

type Frame = {brightness:number; chroma:number; regions:Uint8Array};
const blank = ({brightness, chroma}: Frame): boolean => chroma <= 15 && (brightness <= 9 || brightness >= 246);

function blendProgress(a:Uint8Array, middle:Uint8Array, b:Uint8Array, total:number):number | undefined {
  if (total < 35) return;
  const progress = distance(a,middle) / total;
  let error = 0;
  for (let j = 0; j < middle.length; j++) error += Math.abs((1-progress)*a[j] + progress*b[j] - middle[j]);
  if (error / middle.length <= Math.max(5,total*.14)) return progress;
}

export function intermediateFrame(a:Frame, middle:Frame, b:Frame):boolean {
  const progress = blendProgress(a.regions,middle.regions,b.regions,distance(a.regions,b.regions));
  return progress !== undefined && progress > .1 && progress < .9;
}

// Each interior frame must be close to a blend of the two endpoints, with
// progress in one direction. This rules out most camera moves and wipes.
function blends(frames: Frame[], first: number, last: number): boolean {
  const a = frames[first].regions, b = frames[last].regions;
  const total = distance(a, b);
  if (total < 35 || last - first < 2) return false;
  let previous = 0;
  for (let i = first + 1; i < last; i++) {
    const p = blendProgress(a,frames[i].regions,b,total);
    if (p === undefined || p < previous - .04 || p - previous > .7) return false;
    previous = p;
  }
  return previous >= .3;
}

function classify(frames: Frame[], first: number, last: number): Transition['type'] | undefined {
  const a = frames[first].regions, b = frames[last].regions;
  if (blank(frames[first]) || blank(frames[last]) || distance(a, b) < 35) return;
  for (let i = first + 2; i <= last - 2; i++) {
    if (!blank(frames[i])) continue;
    if (blends(frames, first, i) && blends(frames, i, last)) return frames[i].brightness < 10 ? 'dip-black' : 'dip-white';
  }
  // A simple change of exposure has much the same delta in every region.
  let different = false;
  for (let i = 3; i < a.length; i++) {
    if (Math.abs((b[i] - a[i]) - (b[i % 3] - a[i % 3])) > 45) different = true;
  }
  if (different && blends(frames, first, last)) return 'dissolve';
}

export function measuredTransitions(frames: Frame[], fps: number, cuts: number[]): Map<number, Required<Transition>> {
  const found = new Map<number, Required<Transition>>();
  const change = frames.map(({regions}, i) => i ? distance(frames[i - 1].regions, regions) : 0);
  const gap = Math.max(1, Math.round(.15 * fps));
  for (let i = 1; i < change.length; i++) {
    if (change[i] < 3.5) continue;
    const start = i;
    let steps = 1;
    while (i + 1 < change.length) {
      // Allow a duplicated frame or the brief hold at the center of a dip.
      let next = i + 1;
      if (blank(frames[i])) {
        while (next < i + gap && change[next] < 3.5 && blank(frames[next])) next++;
      } else if (change[next] < .8) next++;
      if (next >= change.length || change[next] < 3.5) break;
      i = next;
      steps++;
    }
    const seconds = (i - start + 1) / fps;
    if (steps < 5 || seconds < SHORTEST_TRANSITION || seconds > LONGEST_TRANSITION ||
        cuts.some(cut => cut !== start && cut > start - gap && cut < i + gap)) continue;
    const type = classify(frames, start - 1, i);
    if (type) found.set(start, {type, dur:Number(seconds.toFixed(3))});
  }
  return found;
}
