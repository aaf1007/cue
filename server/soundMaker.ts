// Makes the sounds Studio has (shared/sounds.ts names them and says how long each is). This repository holds text only, so
// they are worked out here instead of recorded: 48 kHz, 16 bit, stereo, and the same every time.
import {SOUNDS} from '../shared/sounds.ts';
import type {SoundName} from '../shared/types.ts';

const RATE = 48_000;
type Channel = Float64Array;
type Stereo = [left: Channel, right: Channel];
type Curve = (t: number) => number; // over the seconds of the sound

// ---------- the pieces ----------
const make = (seconds: number, at: Curve): Channel => Float64Array.from({length: Math.round(seconds * RATE)}, (_, i) => at(i / RATE));

// 0 to 1, in the same order for the same seed (mulberry32).
function dice(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
function noise(seconds: number, seed: number): Channel {
  const roll = dice(seed);
  return make(seconds, () => roll() * 2 - 1);
}
function tone(seconds: number, hz: Curve): Channel {
  let turns = 0;
  return make(seconds, (t) => Math.sin(2 * Math.PI * (turns += hz(t) / RATE)));
}

// Keeps what is around `hz` (band), or below or above it. The frequency may move from sample to sample (Simper's
// state-variable filter).
function filter(input: Channel, keep: 'low' | 'band' | 'high', hz: Curve, q = 0.7): Channel {
  let [one, two] = [0, 0];
  return input.map((x, i) => {
    const g = Math.tan((Math.PI * Math.min(hz(i / RATE), RATE * 0.45)) / RATE);
    const a = 1 / (1 + g * (g + 1 / q));
    const band = a * one + g * a * (x - two);
    const low = two + g * band;
    one = 2 * band - one;
    two = 2 * low - two;
    return keep === 'low' ? low : keep === 'band' ? band / q : x - band / q - low;
  });
}

const shape = (input: Channel, gain: Curve): Channel => input.map((x, i) => x * gain(i / RATE));
const dies = (seconds: number): Curve => (t) => Math.exp(-t / seconds); // to a third in this time
const swell = (seconds: number, peak: number, up: number, down: number): Curve => (t) => {
  const x = Math.min(1, t / seconds);
  return x < peak ? (x / peak) ** up : ((1 - x) / (1 - peak)) ** down;
};
const glide = (from: number, to: number, seconds: number): Curve => (t) => from * (to / from) ** Math.min(1, t / seconds);
const drive = (input: Channel, amount: number): Channel => input.map((x) => Math.tanh(x * amount) / Math.tanh(amount));

type Part = {sound: Channel; gain?: number; pan?: number; at?: number}; // pan: -1 left, 1 right. at: seconds
function mix(seconds: number, parts: Part[]): Stereo {
  const out: Stereo = [make(seconds, () => 0), make(seconds, () => 0)];
  for (const {sound, gain = 1, pan = 0, at = 0} of parts) {
    const sides = [Math.cos(((pan + 1) * Math.PI) / 4), Math.sin(((pan + 1) * Math.PI) / 4)];
    const first = Math.round(at * RATE);
    out.forEach((channel, side) => {
      for (let i = 0; i < sound.length && first + i < channel.length; i++) channel[first + i] += sound[i] * gain * sides[side] * Math.SQRT2;
    });
  }
  return out;
}

// The room around a sound: it rings on for `seconds`, `wet` as loud (Schroeder's: combs side by side, then two all-passes).
// The bass stays out of it, or it would swell after the hit.
function room(input: Stereo, seconds: number, wet: number): Stereo {
  const mono = filter(input[0].map((x, i) => (x + input[1][i]) / 2), 'high', () => 320);
  return input.map((dry, side) => {
    const sum = new Float64Array(dry.length);
    for (const delay of [1215, 1293, 1390, 1476, 1548, 1623]) {
      const line = new Float64Array(delay + side * 25);
      const back = 10 ** ((-3 * line.length) / (seconds * RATE));
      let soft = 0;
      mono.forEach((x, i) => {
        const at = i % line.length;
        soft += (line[at] - soft) * 0.6; // the walls take the highs first
        sum[i] += line[at];
        line[at] = x + soft * back;
      });
    }
    for (const delay of [605, 241]) {
      const line = new Float64Array(delay + side * 11);
      sum.forEach((x, i) => {
        const at = i % line.length;
        const late = line[at];
        line[at] = x + late * 0.5;
        sum[i] = late - x * 0.5;
      });
    }
    return dry.map((x, i) => x + sum[i] * wet * 0.4);
  }) as Stereo;
}

// ---------- the sounds ----------
// Air going past from left to right: a band of noise that rises to `high` and falls again.
type Air = {seed: number; low: number; high: number; q: number; peak: number; up: number; down: number; hiss: number; weight: number};
function air(seconds: number, {seed, low, high, q, peak, up, down, hiss, weight}: Air): Stereo {
  const loud = swell(seconds, peak, up, down);
  const near = swell(seconds, peak, 1.1, 1.1);
  const both = noise(seconds, seed);
  const side = (own: Channel, share: Curve): Channel => {
    const wind = both.map((x, i) => x * 0.6 + own[i] * 0.8);
    const body = filter(filter(wind, 'band', (t) => low * (high / low) ** near(t), q), 'low', (t) => 3 * low * (high / low) ** near(t));
    const top = filter(wind, 'high', () => 6500);
    const under = filter(wind, 'low', () => low);
    return body.map((x, i) => (x + top[i] * hiss * loud(i / RATE) + under[i] * weight) * loud(i / RATE) * share(i / RATE));
  };
  const turn: Curve = (t) => (Math.PI / 2) * (0.2 + 0.6 * Math.min(1, t / seconds));
  return [side(noise(seconds, seed + 1), (t) => Math.cos(turn(t))), side(noise(seconds, seed + 2), (t) => Math.sin(turn(t)))];
}

// A struck bell or bar: its partials as [times the note, how loud, seconds to die].
const struck = (seconds: number, hz: number, partials: [number, number, number][]): Channel => {
  const rings = partials.map(([times, loud, die]) => shape(tone(seconds, () => hz * times), (t) => loud * dies(die)(t)));
  return make(seconds, () => 0).map((_, i) => Math.min(1, i / (0.0015 * RATE)) * rings.reduce((sum, ring) => sum + ring[i], 0));
};
const BELL: [number, number, number][] = [[1, 1, 0.42], [2, 0.32, 0.26], [2.76, 0.22, 0.17], [5.4, 0.1, 0.06]];
const BAR: [number, number, number][] = [[1, 1, 0.24], [2, 0.12, 0.2], [3.93, 0.3, 0.07]];

const MAKERS: Record<SoundName, {peak: number; make: (seconds: number) => Stereo}> = {
  whoosh: {peak: 0.62, make: (s) => air(s, {seed: 11, low: 300, high: 2400, q: 1.7, peak: 0.46, up: 2.2, down: 1.9, hiss: 0.25, weight: 0.4})},
  swipe: {peak: 0.62, make: (s) => air(s, {seed: 23, low: 900, high: 4800, q: 1.8, peak: 0.36, up: 1.8, down: 2, hiss: 0.35, weight: 0.15})},
  'deep-whoosh': {peak: 0.7, make: (s) => air(s, {seed: 37, low: 110, high: 720, q: 1.4, peak: 0.5, up: 2.4, down: 2, hiss: 0.1, weight: 0.8})},
  riser: {
    peak: 0.45,
    make: (s) => {
      const up: Curve = (t) => (t / s) ** 2.2;
      const wind = (seed: number) => shape(filter(noise(s, seed), 'band', glide(300, 7000, s), 1.8), up);
      const beat = tone(s, glide(5, 16, s));
      const voice = (cents: number) => {
        const note = glide(110 * 2 ** (cents / 1200), 440 * 2 ** (cents / 1200), s);
        let turns = 0;
        const saw = make(s, (t) => {
          const angle = 2 * Math.PI * (turns += note(t) / RATE);
          return Math.sin(angle) + Math.sin(2 * angle) / 2 + Math.sin(3 * angle) / 3 + Math.sin(4 * angle) / 4 + Math.sin(5 * angle) / 5;
        });
        return saw.map((x, i) => x * (0.75 + 0.25 * beat[i]) * up(i / RATE));
      };
      return mix(s, [
        {sound: wind(41), pan: -0.7}, {sound: wind(42), pan: 0.7},
        {sound: voice(-7), pan: -0.5, gain: 0.16}, {sound: voice(7), pan: 0.5, gain: 0.16},
      ]);
    },
  },
  boom: {
    peak: 0.6,
    make: (s) => {
      // Driven, so a phone, which has no bass, still plays its overtones.
      const drop = drive(shape(tone(s, (t) => 38 + 120 * Math.exp(-t / 0.05)), (t) => Math.min(1, t / 0.003) * dies(0.42)(t)), 2.6);
      const hit = shape(filter(noise(s, 53), 'low', glide(3800, 160, 0.25)), dies(0.07));
      return room(mix(s, [{sound: drop}, {sound: hit, gain: 0.8}]), 1.6, 0.3);
    },
  },
  thud: {
    peak: 0.55,
    make: (s) => {
      const drop = drive(shape(tone(s, (t) => 58 + 150 * Math.exp(-t / 0.018)), (t) => Math.min(1, t / 0.0015) * dies(0.085)(t)), 2);
      const hit = shape(filter(noise(s, 59), 'low', () => 2600), dies(0.008));
      return room(mix(s, [{sound: drop}, {sound: hit, gain: 0.7}]), 0.3, 0.12);
    },
  },
  pop: {
    peak: 0.55,
    make: (s) => {
      const bubble = shape(tone(s, (t) => 400 + 850 * (1 - Math.exp(-t / 0.02))), (t) => Math.min(1, t / 0.0015) * dies(0.026)(t));
      return room(mix(s, [{sound: bubble}]), 0.18, 0.1);
    },
  },
  click: {
    peak: 0.6,
    make: (s) => {
      const tick = (seed: number, hz: number) => shape(filter(noise(s, seed), 'band', () => hz, 2.5), dies(0.0032));
      return mix(s, [
        {sound: tick(61, 2300)}, {sound: tick(62, 4700), gain: 0.6},
        {sound: tick(63, 3100), at: 0.062, gain: 0.45}, {sound: tick(64, 5600), at: 0.062, gain: 0.3},
      ]);
    },
  },
  // A single attack stays distinct on cuts just two or three frames apart.
  tick: {
    peak: 0.62,
    make: seconds => mix(seconds, [
      {sound: shape(filter(noise(seconds, 121), 'band', () => 3500, 2), dies(.0035))},
      {sound: shape(filter(noise(seconds, 122), 'band', () => 1200, 4), dies(.006)), gain: .8},
    ]),
  },
  glitch: {
    peak: 0.5,
    make: (s) => {
      const roll = dice(71);
      const parts: Part[] = [];
      let last: Channel | undefined;
      for (let at = 0; at < s - 0.03;) {
        const seconds = 0.018 + roll() * 0.045;
        const kind = roll();
        const hold = 6 + Math.floor(roll() * 40); // a value kept for this many samples: a sound with too few of them
        const hz = 110 * 2 ** Math.floor(roll() * 5);
        const roll2 = dice(Math.floor(roll() * 1e6));
        let value = 0;
        let i = 0;
        const slice = last && kind < 0.35 ? last : make(seconds, (t) => {
          if (i++ % hold === 0) value = kind < 0.7 ? Math.round(Math.sin(2 * Math.PI * hz * t) * 3) / 3 : roll2() * 2 - 1;
          return value;
        });
        const edge = 0.001 * RATE;
        const soft = slice.map((x, n) => x * Math.min(1, n / edge, (slice.length - n) / edge));
        if (kind < 0.88) parts.push({sound: soft, at, pan: roll() * 1.6 - 0.8, gain: 0.6 + roll() * 0.4});
        last = slice;
        at += slice.length / RATE + (roll() < 0.3 ? 0.012 : 0);
      }
      return mix(s, parts).map((channel) => filter(filter(channel, 'low', () => 8500), 'high', () => 120)) as Stereo;
    },
  },
  ding: {
    peak: 0.32,
    make: (s) => room(mix(s, [{sound: struck(s, 1568, BELL)}]), 1.3, 0.12),
  },
  chime: {
    peak: 0.42,
    make: (s) => room(mix(s, [{sound: struck(s, 880, BAR), pan: -0.2}, {sound: struck(s, 1318.5, BAR), pan: 0.2, at: 0.13}]), 0.9, 0.14),
  },
  sparkle: {
    peak: 0.32,
    make: (s) => {
      const roll = dice(83);
      const notes = [2093, 2349, 2637, 3136, 3520, 4186, 4699, 5274]; // C, D, E, G and A
      const parts = Array.from({length: 16}, (_, i): Part => ({
        sound: struck(0.6, notes[Math.min(notes.length - 1, Math.floor((i / 16) * 6 + roll() * 2.5))], [[1, 1, 0.12], [2.01, 0.2, 0.06]]),
        at: 0.055 * i + roll() * 0.025, pan: roll() * 1.8 - 0.9, gain: 0.45 + roll() * 0.55 - i * 0.015,
      }));
      return room(mix(s, parts), 1.2, 0.2);
    },
  },
};

// ---------- the file ----------
// No click at either end, and its loudest moment at `peak`.
function finish(channels: Stereo, peak: number): Stereo {
  const cut = channels.map((channel) => filter(channel, 'high', () => 28));
  const last = cut[0].length - 1;
  const eased = cut.map((channel) => channel.map((x, i) => x * Math.min(1, i / (0.0005 * RATE), (last - i) / (0.012 * RATE))));
  const loudest = eased.reduce((top, channel) => channel.reduce((most, x) => Math.max(most, Math.abs(x)), top), 0);
  return eased.map((channel) => channel.map((x) => (x / loudest) * peak)) as Stereo;
}

export function makeSound(name: SoundName): Buffer {
  const {make: recipe, peak} = MAKERS[name];
  const [left, right] = finish(recipe(SOUNDS[name].seconds), peak);
  const bytes = left.length * 4;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  left.forEach((x, i) => {
    wav.writeInt16LE(Math.round(x * 32767), 44 + i * 4);
    wav.writeInt16LE(Math.round(right[i] * 32767), 46 + i * 4);
  });
  return wav;
}
