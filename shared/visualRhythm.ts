import {textWindow} from './texts.ts';
import {clipSpans, clipsTotal, spanMap} from './timing.ts';
import {transitionFrames} from './transitions.ts';
import type {Clip, EditDoc, MediaInfo} from './types.ts';
import {MAX_VISUALS_PER_CLIP, recordingSources, type Visual} from './visuals.ts';

export function scriptLines(edit:EditDoc) {
  const spans = spanMap(edit);
  const total = clipsTotal(edit);
  return edit.texts.flatMap(item => {
    if (item.kind !== 'caption' || item.hidden) return [];
    const line = textWindow(edit, item, spans);
    if (!line || line.from >= total) return [];
    return [{id:item.id, text:item.text, from:line.from, to:Math.min(total, line.from + line.len)}];
  }).sort((a,b) => a.from - b.from);
}

// One uninterrupted take can outlast the entire reference. Repeat its timing
// at the measured speed. Multi-shot edits still align their opener and ending.
// Use the same boundaries in the preview, including the last partial repetition.
export function referenceTimeline(edit: EditDoc, lengths: number[], referenceFps?: number) {
  const total = clipsTotal(edit);
  const sourceFrames = lengths.reduce((sum, frames) => sum + frames, 0);
  if (!sourceFrames || !total) return {cycle:total, beats:[]};
  let cycle = total;
  if (edit.clips.length === 1 && lengths.length > 1 && referenceFps && referenceFps > 0) {
    const native = sourceFrames * edit.fps / referenceFps;
    // Each accent takes a beat and leaves one at normal framing. Spread the
    // available accents across even a very long take without an unbounded loop.
    const maxPasses = Math.max(1, Math.floor(MAX_VISUALS_PER_CLIP / Math.floor(lengths.length / 2)));
    cycle = Math.min(total, Math.max(native, total / maxPasses));
  }
  return {cycle, beats:referenceBeats(lengths,total,cycle)};
}

// The preview, punch-ins and editable cuts must share the same frame grid.
export function referenceBeats(lengths:readonly number[], total:number, cycle=total) {
  const sourceFrames = lengths.reduce((sum,frames) => sum + frames,0);
  const beats: {index:number; from:number; len:number}[] = [];
  if (!sourceFrames || !total || !cycle) return beats;
  // Multiply before dividing so exact half-frame boundaries round up.
  for (let pass = 0; pass < Math.ceil(total / cycle); pass++) {
    let at = 0;
    for (const [index, length] of lengths.entries()) {
      const from = Math.round(pass * cycle + at * cycle / sourceFrames);
      if (from >= total) break;
      at += length;
      const to = Math.min(total, Math.round(pass * cycle + at * cycle / sourceFrames));
      if (to > from) beats.push({index, from, len:to - from});
    }
  }
  return beats;
}

type AccentOptions = {punch:boolean; overlays:boolean; media:MediaInfo[]};

function unusedRecordings(clips:Clip[], {overlays,media}:AccentOptions) {
  if (!overlays) return [];
  const used = recordingSources({clips});
  return media.filter(item => !used.has(item.src) && !item.missing && !item.protected && item.duration >= .5);
}

function accent(from:number, frames:number, src?:string, start=0):Visual {
  const window = {from,frames,auto:true as const};
  if (!src) return {...window,kind:'punch'};
  return {...window,kind:/screen|display|screencast/i.test(src) ? 'screen' : 'broll',src,in:start};
}

// First cuts already change shots on each beat. Let each new shot settle,
// then accent its interior without covering the incoming transition or cut.
export function montageVisuals(edit:EditDoc, windows:readonly {index:number;frames:number}[], options:AccentOptions):Clip[] {
  const gap = Math.max(1,Math.round(edit.fps * .45));
  const inserts = unusedRecordings(edit.clips,options).map(({src,duration}) =>
    ({src,at:0,end:Math.floor(duration * edit.fps)}));
  let count = 0, next = 0;
  return edit.clips.map((clip,i) => {
    if (!i || windows[i-1].index === windows[i].index) return clip;
    const from = Math.max(gap,transitionFrames(edit,i));
    const insert = !options.punch || count % 2 === 0 ? inserts[next] : undefined;
    if (!insert && !options.punch) return clip;
    const frames = Math.min(windows[i].frames - from - gap,
      insert ? Math.min(insert.end-insert.at,Math.round(edit.fps * 4)) : Math.round(edit.fps * 2.5));
    if (frames < gap) return clip;
    const visual = accent(from,frames,insert?.src,insert ? insert.at/edit.fps : 0);
    if (insert) {
      next++;
      // Cycle through unused takes, queuing only footage we haven't shown.
      if (insert.end-insert.at-frames >= gap) inserts.push({...insert,at:insert.at+frames});
    }
    count++;
    return {...clip,visuals:[visual]};
  });
}

export function visualRhythm(edit:EditDoc, lengths:number[], options:AccentOptions & {referenceFps:number}): Clip[] {
  // Regenerate only the requested kinds. Manual inserts and unselected
  // layers survive a new match, including when the new example has no cuts.
  const clips = edit.clips.map((clip): Clip => {
    const visuals = clip.visuals?.filter(v => !v.auto || !(v.kind === 'punch' ? options.punch : options.overlays));
    if (visuals?.length === clip.visuals?.length) return clip;
    const {visuals:_, ...rest} = clip;
    return visuals?.length ? {...rest,visuals} : rest;
  });
  const candidates = unusedRecordings(clips,options);
  if (lengths.length < 2 || (!options.punch && !candidates.length)) return clips;
  const {beats} = referenceTimeline(edit, lengths, options.referenceFps);
  const lines = scriptLines(edit);
  const gap = Math.max(1, Math.round(edit.fps * .45));
  const spans = clipSpans({...edit,clips});
  const byClip = new Map<Clip, Visual[]>();
  let shot = 0, line = 0, nextSlot = gap, insert = 0;
  for (let i = 1; i < beats.length; i++) {
    const {index,from:ideal,len:duration} = beats[i];
    if (!index) continue; // Restart on the speaker, without inventing a cut at the join.
    const tolerance = Math.min(Math.round(.5 * edit.fps), Math.floor(duration / 2));
    while (line < lines.length && lines[line].from < ideal - tolerance) line++;
    let frame = ideal, distance = tolerance + 1;
    for (let j = line; j < lines.length && lines[j].from <= ideal + tolerance; j++) {
      const delta = Math.abs(lines[j].from - ideal);
      if (delta < distance) {frame = lines[j].from; distance = delta;}
    }
    if (frame < nextSlot) continue;
    while (shot < spans.length && spans[shot].from + spans[shot].len <= frame) shot++;
    if (!spans[shot]) break;
    const {clip, from, len} = spans[shot];
    if (frame < from + gap) continue;
    const boundary = clip.visuals?.find(v => from + v.from + v.frames > frame);
    if (boundary && from + boundary.from <= frame) continue;
    const items = byClip.get(clip) ?? [];
    if (items.length + (clip.visuals?.length ?? 0) >= MAX_VISUALS_PER_CLIP) continue;
    // Combine rapid cuts into a readable accent instead of losing every beat
    // of a sequence whose individual shots are shorter than the minimum hold.
    let nextBeat = ideal + duration;
    for (let j = i+1; nextBeat - frame < gap && j < beats.length; j++) {
      nextBeat = beats[j].from + beats[j].len;
    }
    const media = candidates.length && (!options.punch || items.length % 2 === 0)
      ? candidates[insert % candidates.length] : undefined;
    const frames = Math.min(from + (boundary?.from ?? len) - frame, nextBeat - frame,
      Math.round(edit.fps * (media ? Math.min(media.duration, 4) : 2.5)));
    if (frames < gap) continue;
    items.push(accent(frame-from,frames,media?.src));
    if (media) insert++;
    byClip.set(clip, items);
    nextSlot = nextBeat + gap;
  }
  return clips.map(clip => {
    const added = byClip.get(clip);
    if (!added) return clip;
    return {...clip,visuals:[...clip.visuals ?? [],...added].sort((a,b) => a.from - b.from)};
  });
}
