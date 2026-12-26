type Clip = {id: string; in: number; out: number};
type Plan = {seconds: number; clips: Clip[]; frames: number[]; targets: number[]};
type Capture = {at: number; source: number | null; black?: boolean};
type Seek = {at: number; target: number; expected: number};

// Visibility events still arrive when a covered Mac window stops getting animation frames.
// Keep the unadjusted scores so an interruption cannot silently improve a measurement.
type Visibility = {at: number; hidden: boolean};
type HiddenInterval = {fromMs: number; toMs: number};
export function hiddenIntervals(
  events: readonly Visibility[], {start, end}: {start: number; end: number},
): HiddenInterval[] {
  if (!events.length || events[0].at > start) throw new Error('Missing initial visibility reading');
  const intervals: HiddenInterval[] = [];
  let since: number | undefined;
  for (const {at, hidden} of events) {
    if (at >= end) break;
    if (hidden) {
      since ??= Math.max(start, at);
    } else if (since !== undefined) {
      if (at > since) intervals.push({fromMs:since - start, toMs:at - start});
      since = undefined;
    }
  }
  if (since !== undefined) intervals.push({fromMs:since - start, toMs:end - start});
  return intervals;
}

// The compositor timestamps each picture before JPEG encoding. A slow encode
// can deliver an earlier picture after a later one.
function byPaintTime(captures: Capture[]): Capture[] {
  return captures.toSorted((left, right) => left.at - right.at);
}

export function playbackPlan({smoke, fourK}: {smoke?: boolean; fourK?: boolean}): Plan {
  const seconds = smoke ? 12 : fourK ? 90 : 42 * 60;
  const duration = smoke ? 2 : 10;
  const starts = smoke ? [0, 10, 5] : [0, 5, 2, 4, 1, 3].map(i => i * (seconds - duration) / 5);
  const clips = starts.map((start, i) => ({id:'shot' + i, in:start, out:start + duration}));
  const frames = clips.flatMap(clip => Array.from({length:duration * 30}, (_, i) => clip.in * 30 + i));
  // Put both sides of each boundary in the sample. Start away from the launch frame.
  const seeks = new Set<number>();
  for (let end = duration * 30; end <= frames.length; end += duration * 30) {
    seeks.add(end - 1);
    seeks.add(end % frames.length);
  }
  // 733 is coprime to both cut lengths.
  for (let i = 1; seeks.size < (smoke ? 8 : 100); i++) seeks.add(i * 733 % frames.length);
  return {seconds, clips, frames, targets: [...seeks]};
}

// A white / black lead-in and a white stop cell distinguish zero from a blank picture.
export function decodeMarker(row: Uint8Array): number | null {
  if (row.length !== 20 || row[0] < 180 || row[1] > 75 || row[19] < 180) return null;
  let frame = 0;
  for (let bit = 0; bit < 17; bit++) {
    const value = row[bit+2];
    if (value > 75 && value < 180) return null;
    if (value >= 180) frame += 2 ** bit;
  }
  return frame;
}

export function scoreSeeks(seeks: Seek[], captures: Capture[], windowMs: number) {
  const ordered = byPaintTime(captures);
  const results = seeks.map(({at, expected, target}, i) => {
    const end = Math.min(at + windowMs, seeks[i+1]?.at ?? Infinity);
    const samples = ordered.filter(sample => sample.at >= at && sample.at < end);
    const hit = samples.find(sample => sample.source === expected);
    return {target, expected, samples:samples.length, last:samples.at(-1)?.source ?? null,
      latencyMs: hit ? hit.at - at : null};
  });
  const times = results.flatMap(row => row.latencyMs ?? []).sort((a,b) => a-b);
  // Nearest rank over all attempts. A percentile in the censored tail has no measured value.
  const rank = (p: number): number | null => times[Math.ceil(results.length * p) - 1] ?? null;
  return {attempts:results.length, correctWithin100ms:times.filter(ms => ms <= 100).length,
    p50Ms:rank(.5), p95Ms:rank(.95), misses:results.length - times.length, windowMs, results};
}

export function scorePlayback(frames: number[], samples: Capture[], durationMs: number) {
  const index = new Map(frames.map((source, frame) => [source, frame]));
  const seen = new Set<number>();
  const outsideCutExamples: Capture[] = [];
  let unreadable = 0, outsideCut = 0, reversals = 0, longestHoldMs = 0, changed = 0, previous = -1;
  let longestGap = 0, lastSample = 0;
  for (const {at, source} of byPaintTime(samples)) {
    longestGap = Math.max(longestGap, at - lastSample);
    lastSample = at;
    if (source === null) {
      unreadable++;
      continue;
    }
    const frame = index.get(source);
    if (frame === undefined) {
      outsideCut++;
      if (outsideCutExamples.length < 20) outsideCutExamples.push({at,source});
      continue;
    }
    if (frame === previous) continue;
    if (frame < previous) reversals++;
    seen.add(frame);
    longestHoldMs = Math.max(longestHoldMs, at - changed);
    changed = at;
    previous = frame;
  }
  return {samples:samples.length, expected:frames.length, observed:seen.size, missing:frames.length - seen.size,
    observedFps:seen.size * 1000 / durationMs, durationMs, unreadable, outsideCut, outsideCutExamples, reversals,
    blackRows:samples.filter(sample => sample.black).length,
    longestCaptureGapMs:Math.max(longestGap, durationMs - lastSample),
    longestHoldMs:Math.max(longestHoldMs, durationMs - changed)};
}

// The player can advance while the compositor misses a picture. Keep the
// timeline counter separate from the marker decoded from the screen.
export function scoreClock(length: number, ticks: {at: number; frame: number}[], durationMs: number) {
  const timeline = Array.from({length}, (_, index) => index);
  const samples = ticks.map(({at, frame}) => ({at, source:frame}));
  const {expected, observed, missing, observedFps, longestHoldMs, reversals} = scorePlayback(timeline, samples, durationMs);
  return {expected, observed, missing, framesPerSecond:observedFps, durationMs, longestHoldMs, reversals};
}

// Each whole source second carries one pulse halfway through. All trims are whole seconds.
type Pulse = {frame: number; at: number};
export function scoreAudio(frames: number[], pulses: Pulse[], samples: Capture[]) {
  const ordered = byPaintTime(samples);
  const offsetFrames = Array<number | null>(frames.length / 30).fill(null);
  const pictureOffsetFrames = [...offsetFrames];
  let extra = 0;
  for (const {frame, at} of pulses) {
    const second = Math.floor(frame / 30);
    if (offsetFrames[second] !== null) {
      extra++;
      continue;
    }
    const expected = second * 30 + 15;
    offsetFrames[second] = frame - expected;
    const picture = ordered.findLast(sample => sample.at <= at);
    if (picture?.source == null || at - picture.at > 100) continue;
    const shown = frames.indexOf(picture.source);
    if (shown >= 0) pictureOffsetFrames[second] = shown - expected;
  }
  const beyondOne = (value: number | null): boolean => value !== null && Math.abs(value) > 1;
  return {offsetFrames, pictureOffsetFrames, extra, missing:offsetFrames.filter(value => value === null).length,
    overOneFrame:offsetFrames.filter(beyondOne).length, pictureOverOneFrame:pictureOffsetFrames.filter(beyondOne).length};
}
