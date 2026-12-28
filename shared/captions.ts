// Captions made from what is said in the cut: which files to listen to, which words are heard and when, and the captions
// they become.
import {isStudioSound, playedSounds} from './sounds.ts';
import {LOOK_KEYS, orderText} from './texts.ts';
import {clipAtFrame, clipSpans, secondsFor} from './timing.ts';
import {clipSpeed, timelineFrames, type EditDoc, type TextFollow, type TextItem} from './types.ts';

export type SpokenWord = {from: number; to: number; text: string}; // seconds into its file
export type Heard = Record<string, SpokenWord[]>; // by file

// How they read. The last three keep each word's time, or show one word at once.
export const CAPTION_WAYS = ['lines', 'highlight', 'build', 'single'] as const;
export type CaptionWay = (typeof CAPTION_WAYS)[number];

const MOST = {letters: 24, words: 6}; // on one caption
const PAUSE = 0.5; // seconds of silence that end one
const LINGER = 0.3; // seconds one stays after its last word

const audible = ({muted, volume = 1}: {muted?: boolean; volume?: number}): boolean => !muted && volume > 0;

// The files whose words can be heard in the cut, in order.
export function spokenSources(edit: EditDoc): string[] {
  const clips = edit.clips.filter(audible).map(({src}) => src);
  const sounds = playedSounds(edit).map(({sound}) => sound.src).filter((src) => !isStudioSound(src));
  return [...new Set([...clips, ...sounds])];
}

type Placed = {from: number; to: number; text: string; clip?: string; until: number}; // frames of the video, not whole ones yet

// The words one part of a file plays, on the video's frames. A word counts where its middle is.
function placed(words: SpokenWord[] = [], part: {in: number; out: number; speed: number}, at: number, frames: number, fps: number, clip?: string): Placed[] {
  const frame = (seconds: number): number => at + Math.min(frames, Math.max(0, ((seconds - part.in) / part.speed) * fps));
  return words.flatMap(({from, to, text}) => {
    const middle = (from + to) / 2;
    return middle >= part.in && middle < part.out ? [{from: frame(from), to: frame(to), text, clip, until: at + frames}] : [];
  });
}

const letters = (words: Placed[]): number => words.reduce((n, {text}) => n + text.length + 1, -1);

// Phrases end at a pause, a full stop or a cut. A long one becomes lines of about the same length.
function lines(words: Placed[], fps: number): Placed[][] {
  const phrases: Placed[][] = [];
  words.forEach((word, i) => {
    const last = words[i - 1];
    if (!last || word.clip !== last.clip || word.from - last.to > PAUSE * fps || /[.?!…]["”’)]?$/.test(last.text)) phrases.push([]);
    phrases.at(-1)!.push(word);
  });
  return phrases.flatMap((phrase) => {
    const count = Math.max(Math.ceil(letters(phrase) / MOST.letters), Math.ceil(phrase.length / MOST.words));
    const each = letters(phrase) / count;
    const out: Placed[][] = [[]];
    let before = 0;
    for (const word of phrase) {
      // A word goes on the line its middle falls on.
      if (out.at(-1)!.length && out.length < count && before + word.text.length / 2 > each * out.length) out.push([]);
      out.at(-1)!.push(word);
      before += word.text.length + 1;
    }
    return out;
  });
}

const tidy = (text: string): string => text.replace(/\*/g, '').replace(/([^.])[.,]$/, '$1'); // stars would mark a highlight

// The captions made for this cut are replaced and keep their place and colours. Speech over other speech (a voiceover on
// top of a shot) is captioned once: the voiceover.
export function withAutoCaptions(edit: EditDoc, heard: Heard, way: CaptionWay, newId: () => string): EditDoc {
  const {fps} = edit;
  const total = timelineFrames(edit);
  const before = edit.texts.filter((text) => text.auto);
  const look = before.length ? Object.fromEntries(LOOK_KEYS.filter((key) => key !== 'scale').map((key) => [key, before[0][key]])) : {};
  const cut = (words: Placed[]): Placed[][] => (way === 'single' ? words.map((word) => [word]) : lines(words, fps));
  const voices = playedSounds(edit).flatMap(({sound, from, part}) =>
    isStudioSound(sound.src) ? [] : cut(placed(heard[sound.src], {in: part.in, out: part.out, speed: 1}, from, total - from, fps)));
  const camera = clipSpans(edit).flatMap(({clip, from, len}) =>
    audible(clip) ? cut(placed(heard[clip.src], {in: clip.in, out: clip.out, speed: clipSpeed(clip)}, from, len, fps, clip.id)) : []);
  const over = (line: Placed[]): boolean => voices.some((voice) => voice[0].from < line.at(-1)!.to && line[0].from < voice.at(-1)!.to);
  const all = [...voices, ...camera.filter((line) => !over(line))].sort((a, b) => a[0].from - b[0].from);

  const texts = all.flatMap((words, i): TextItem[] => {
    const from = Math.round(words[0].from);
    const next = all[i + 1] ? Math.round(all[i + 1][0].from) : total;
    const end = words.at(-1)!.to;
    // It stays until the next one when that comes soon, and never over another shot than the one it is said in.
    const close = next - end <= PAUSE * fps;
    const to = Math.min(words[0].until, total, next, close ? next : Math.round(end + LINGER * fps));
    const text = words.map((word) => word.text).join(' ');
    if (to <= from || !tidy(text)) return [];
    const at = clipAtFrame(edit, from);
    const offset = from - (at?.from ?? 0);
    const follow: TextFollow | undefined = way === 'highlight' || way === 'build'
      ? {type: way, at: words.map((word) => Math.max(0, Math.round(((word.from - from) / fps) * 100) / 100))} : undefined;
    return [orderText({
      ...look, id: newId(), kind: 'caption', text: tidy(text), auto: true, follow, scale: way === 'single' ? 1.5 : undefined,
      clip: at?.clip.id, start: offset ? secondsFor(offset, fps) : undefined, dur: secondsFor(to - from, fps),
    })];
  });
  return {...edit, texts: [...texts, ...edit.texts.filter((text) => !text.auto)]};
}

// Which way the captions already there read, or null without any.
export function captionWay(edit: EditDoc): CaptionWay | null {
  const made = edit.texts.filter((text) => text.auto);
  if (!made.length) return null;
  return made.find((text) => text.follow)?.follow!.type ?? (made.every((text) => !/\s/.test(text.text)) ? 'single' : 'lines');
}
export const withoutAutoCaptions = (edit: EditDoc): EditDoc =>
  edit.texts.some((text) => text.auto) ? {...edit, texts: edit.texts.filter((text) => !text.auto)} : edit;
