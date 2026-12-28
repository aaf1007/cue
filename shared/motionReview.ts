import {allLayers, requireLocks, sceneSpans, updateLayer, validateTimeline, type ScheduledScene} from './motionTimeline.ts';
import {SceneError, scenePose, validateScene, type MotionScene, type SceneLayer} from './scene.ts';
import {timelineFrames, type EditDoc} from './types.ts';

export type MotionTargetPose = {
  scene: string; layer: string; frame: number; // absolute output frame
  x: number; y: number; scale?: number; // normalized visual center and optional width as a fraction of the canvas
};
export type MotionTargets = {cuts?: number[]; poses?: MotionTargetPose[]; frames?: number};
export type MotionReview = {after: EditDoc; unresolved: string[]; corrections: string[]; frames: number[]};
export type MotionSample = {scene: MotionScene; frame: number; local: number};
export type MeasuredLayer = {
  id: string;
  x: number; y: number; width: number; height: number;
  missing?: boolean;
  clipped?: boolean;
  // Inverse parent transform, mapping a normalized screen delta to design pixels.
  axes?: {xx: number; xy: number; yx: number; yy: number; originX: number; originY: number};
};
type Measure = (sample: MotionSample) => Promise<MeasuredLayer[]>;
type Patch = {t: number; dx: number; dy: number; factor: number; error: number};
type Drift = {scene: MotionScene; layer: SceneLayer; patches: Patch[]};
const tolerance = 0.005;

function locate(layers: SceneLayer[], id: string, protectedParent: boolean): {layer: SceneLayer; locked: boolean} | undefined {
  for (const layer of layers) {
    if (layer.hidden) continue;
    const locked = protectedParent || !!layer.locked;
    if (layer.id === id) return {layer, locked: locked || allLayers([layer]).some(child => child.locked)};
    if (layer.type === 'group') {
      const nested = locate(layer.layers, id, locked);
      if (nested) return nested;
    }
  }
}

function adjustment(scene: MotionScene, found: MeasuredLayer, goal: MotionTargetPose, t: number): Patch {
  const axes = found.axes ?? {
    xx: scene.width ?? 1920, xy: 0, yx: 0, yy: scene.height ?? 1080, originX: found.x, originY: found.y,
  };
  const error = Math.max(Math.abs(goal.x - found.x), Math.abs(goal.y - found.y), Math.abs((goal.scale ?? found.width) - found.width));
  const factor = goal.scale === undefined ? 1 : goal.scale / found.width;
  // An asymmetric mark rotates and scales around its local origin, which can
  // differ from the visible center. Account for that motion before translating.
  const dx = goal.x - found.x - (factor - 1) * (found.x - axes.originX);
  const dy = goal.y - found.y - (factor - 1) * (found.y - axes.originY);
  return {t, error, factor, dx: axes.xx * dx + axes.xy * dy, dy: axes.yx * dx + axes.yy * dy};
}

function corrected(layer: SceneLayer, patches: Patch[]): SceneLayer {
  const next = {...layer};
  const poses = patches.map(patch => ({...patch, current: scenePose(layer, patch.t)}));
  for (const channel of ['x', 'y', 'scale'] as const) {
    const isScale = channel === 'scale';
    const key = isScale ? 'factor' : channel === 'x' ? 'dx' : 'dy';
    const change = (amount: number, delta: number) => isScale ? amount * delta : amount + delta;
    const first = poses[0][key];
    if (poses.every(pose => Math.abs(pose[key] - (isScale ? 1 : 0)) < 1e-6)) continue;
    const samples = layer.samples?.[channel];
    if (poses.every(pose => Math.abs(pose[key] - first) < 1e-6)) {
      // A uniform offset preserves the entire original easing curve.
      if (samples) next.samples = {...next.samples, [channel]: samples.map(value => change(value, first))};
      else {
        next[channel] = change(layer[channel] ?? (isScale ? 1 : 0), first);
        if (next.keys) next.keys = next.keys.map(k => k[channel] === undefined ? k : {...k, [channel]: change(k[channel], first)});
      }
    } else if (samples) {
      const values = samples.slice();
      for (const pose of poses) {
        const frame = Math.round(pose.t * (samples.length - 1));
        values[frame] = change(samples[frame], pose[key]);
      }
      next.samples = {...next.samples, [channel]: values};
    } else {
      const keys = new Map(next.keys?.map(k => [k.at, k]));
      for (const pose of poses) {
        keys.set(pose.t, {...keys.get(pose.t), at: pose.t, [channel]: change(pose.current[channel], pose[key])});
      }
      next.keys = [...keys.values()].sort((a, b) => a.at - b.at);
    }
  }
  return next;
}

function sampleFrames(spans: ScheduledScene[], targets: MotionTargets, end: number): number[] {
  const frames = new Set<number>();
  const boundary = (at: number) => {
    if (at > 0 && at <= end) frames.add(at - 1);
    if (at >= 0 && at < end) frames.add(at);
  };
  for (const {from, len} of spans) {
    boundary(from);
    boundary(from + len);
    frames.add(from + Math.floor(len / 2));
  }
  for (const cut of targets.cuts ?? []) boundary(cut);
  for (const pose of targets.poses ?? []) if (pose.frame >= 0 && pose.frame < end) frames.add(pose.frame);
  return [...frames].sort((a, b) => a - b);
}

function timingIssues(edit: EditDoc, targets: MotionTargets, spans: ScheduledScene[], end: number): string[] {
  const issues: string[] = [];
  if (targets.frames !== undefined && targets.frames !== end) issues.push(`Expected ${targets.frames} frames and found ${end}.`);
  if (targets.cuts) {
    const actual = [...new Set(spans.filter(span => !span.scene.clip).map(span => span.from))].sort((a, b) => a - b);
    for (const expected of targets.cuts) {
      const index = actual.findIndex(at => Math.abs(at - expected) <= 1);
      if (index < 0) issues.push(`Missing cut near frame ${expected}.`);
      else actual.splice(index, 1);
    }
    for (const frame of actual) issues.push(`Unexpected cut at frame ${frame}.`);
  }
  for (const scene of edit.scenes ?? []) {
    const span = spans.find(item => item.scene.id === scene.id);
    if (!span) issues.push(`“${scene.name}” falls outside its clip.`);
    else if (span.len < scene.frames) issues.push(`“${scene.name}” ends ${scene.frames - span.len} frames early.`);
  }
  for (const pose of targets.poses ?? []) {
    if (!spans.some(({scene, from, len}) => scene.id === pose.scene && pose.frame >= from && pose.frame < from + len)) {
      issues.push(`“${pose.scene}” is absent at frame ${pose.frame}.`);
    }
  }
  return issues;
}

function checkPose(sample: MotionSample, goal: MotionTargetPose, actual: MeasuredLayer | undefined,
  issues: Set<string>, drifts: Map<string, Drift>): number {
  const {scene, frame, local} = sample;
  const label = `“${scene.name}” / ${goal.layer}`;
  const target = locate(scene.layers, goal.layer, !!scene.locked);
  if (!actual || !target || actual.missing || actual.width <= 0 || actual.height <= 0) {
    issues.add(`${label} is missing or hidden at frame ${frame}.`);
    return 1;
  }
  const patch = adjustment(scene, actual, goal, local / Math.max(1, scene.frames - 1));
  if (patch.error > tolerance) {
    const amount = (patch.error * 100).toFixed(1);
    issues.add(`${label} is ${amount}% off target at frame ${frame}.${target.locked ? ' Locked.' : ''}`);
  }
  if (!target.locked) {
    const key = scene.id + '/' + goal.layer;
    const drift = drifts.get(key) ?? {scene, layer: target.layer, patches: []};
    drift.patches.push(patch);
    drifts.set(key, drift);
  }
  return patch.error > tolerance ? patch.error : 0;
}

// The caller owns the proposal. No save, unlock, provider call or timeline
// change happens here. Only a measured pose with an explicit goal can move.
export async function reviewMotion({edit, targets, signal, measure}: {
  edit: EditDoc; targets: MotionTargets; signal: AbortSignal; measure: Measure;
}): Promise<MotionReview> {
  signal.throwIfAborted();
  validateTimeline(edit);
  const poses = targets.poses ?? [];
  if (poses.length > 2048 || (targets.cuts?.length ?? 0) > 1024 || poses.some(p =>
    !Number.isSafeInteger(p.frame) || !Number.isFinite(p.x) || !Number.isFinite(p.y) ||
    (p.scale !== undefined && (!Number.isFinite(p.scale) || p.scale <= 0)))) {
    throw new SceneError('Invalid motion review targets.');
  }
  const end = timelineFrames(edit);
  const initial = sceneSpans(edit);
  const frames = sampleFrames(initial, targets, end);
  const timing = timingIssues(edit, targets, initial, end);
  let after = edit;
  let best: MotionReview | undefined;
  let bestError = Infinity;
  const corrections = new Set<string>();
  for (let pass = 0; pass <= 2; pass++) {
    const issues = new Set(timing);
    const drifts = new Map<string, Drift>();
    const spans = sceneSpans(after);
    let error = 0;
    let rendered = 0;
    for (const frame of frames) {
      for (const {scene, from, len} of spans) {
        if (frame < from || frame >= from + len) continue;
        if (++rendered > 2048) throw new SceneError('Review a shorter section of this animation.');
        signal.throwIfAborted();
        const sample = {scene, frame, local: frame - from};
        const layers = await measure(sample);
        signal.throwIfAborted();
        for (const layer of layers) {
          if (layer.missing) issues.add(`“${scene.name}” needs a picture for ${layer.id}.`);
          if (layer.clipped) issues.add(`“${scene.name}” has clipped text on ${layer.id}.`);
        }
        for (const goal of poses) {
          if (goal.frame !== frame || goal.scene !== scene.id) continue;
          error += checkPose(sample, goal, layers.find(layer => layer.id === goal.layer), issues, drifts);
        }
      }
    }
    if (!best || error < bestError) {
      best = {after, frames, unresolved: [...issues], corrections: [...corrections]};
      bestError = error;
    }
    if (!error || pass === 2) break;
    const pending = new Map<string, MotionScene>();
    for (const {scene, layer, patches} of drifts.values()) {
      if (patches.every(patch => patch.error <= tolerance)) continue;
      const current = pending.get(scene.id) ?? scene;
      const layers = updateLayer(current.layers, layer.id, item => corrected(item, patches));
      try {
        pending.set(scene.id, validateScene({...current, layers}));
        corrections.add(`Adjusted ${layer.name ?? layer.id} in “${scene.name}” to match its measured pose.`);
      } catch (error) {
        if (!(error instanceof SceneError)) throw error;
        // An out-of-budget correction remains a reported discrepancy.
      }
    }
    if (!pending.size) break;
    after = {...after, scenes: after.scenes!.map(scene => pending.get(scene.id) ?? scene)};
    requireLocks(edit, after);
    validateTimeline(after);
  }
  signal.throwIfAborted();
  return best!;
}
