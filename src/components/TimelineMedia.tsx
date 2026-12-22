// The timeline's pictures and sound: a filmstrip inside each clip block (ClipFilm) and the camera audio's
// waveform on its own lane under the clips (AudioLane). The server makes one filmstrip sprite and one
// peaks file per source video (server/timelineMedia.ts); everything a clip changes (trim, speed, zoom,
// order, volume, fades, mute) is drawn from those here, without asking the server again.
//
// One store per project asks the server what is ready for every source a mounted ClipFilm or AudioLane
// wants, in one request, again with backoff while anything is still being made, and again when the
// window comes back into focus (a file replaced in Finder is made again). Sprites and peaks stay loaded
// for the session; a newer version replaces the old one only once it has loaded.
import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import type {PlayerRef} from '@remotion/player';
import {clipSpans} from '../../shared/texts.ts';
import {clipFadeIn, clipFadeOut, clipFrames, clipGainAt, clipHasGain, clipSpeed, clipVolume, type Clip, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import {IconMute} from './icons.tsx';
import '../timelineMedia.css';

// ---------- what the server says ----------
export type FilmInfo = {status: 'ready'; url: string; from: string; duration: number; step: number; cols: number; rows: number; cellW: number; cellH: number; pad: number; times: number[]};
export type PeaksInfo = {status: 'ready'; url: string; from: string; duration: number; rate: number; count: number; floorDb: number};
type KindStatus = FilmInfo | PeaksInfo | {status: 'pending' | 'skipped'} | {status: 'none'; reason: string} | {status: 'error'; error: string};
type SourceStatus = {src: string; status: 'ready' | 'pending' | 'missing' | 'error'; duration?: number; error?: string; film: KindStatus; peaks: KindStatus};

export type SourceMedia = {
  status?: SourceStatus; // the server's last answer
  film: FilmInfo | null; // the sprite last loaded
  peaks: {info: PeaksInfo; data: Uint8Array} | null; // the peaks last loaded
};

type Kind = 'film' | 'peaks';
type Store = {
  project: string;
  media: Map<string, SourceMedia>;
  wants: Map<string, Record<Kind, number>>; // mounted users per source
  asked: Map<string, Record<Kind, boolean>>; // what the last answer was asked for
  loading: Set<string>; // sprite and peaks URLs being fetched
  listeners: Set<() => void>;
  timer: ReturnType<typeof setTimeout> | null;
  due: number;
  busy: boolean;
  again: boolean;
  polls: number; // answers in a row with something pending
  stale: boolean; // ask about everything on the next request
};

const stores = new Map<string, Store>();
const EMPTY: SourceMedia = {film: null, peaks: null};

function storeFor(project: string): Store {
  let s = stores.get(project);
  if (!s) {
    s = {project, media: new Map(), wants: new Map(), asked: new Map(), loading: new Set(), listeners: new Set(), timer: null, due: 0, busy: false, again: false, polls: 0, stale: false};
    stores.set(project, s);
  }
  return s;
}

function set(s: Store, src: string, fn: (m: SourceMedia) => SourceMedia) {
  const prev = s.media.get(src) ?? EMPTY;
  const next = fn(prev);
  if (next === prev) return;
  s.media.set(src, next);
  s.listeners.forEach((l) => l());
}

function schedule(s: Store, delay: number) {
  const at = Date.now() + delay;
  if (s.timer && s.due <= at) return;
  if (s.timer) clearTimeout(s.timer);
  s.due = at;
  s.timer = setTimeout(() => {
    s.timer = null;
    void flush(s);
  }, delay);
}

// Whether a wanted source needs asking about: never asked, still being made, or asked for less.
function needs(s: Store, src: string, w: Record<Kind, number>): boolean {
  const st = s.media.get(src)?.status;
  const asked = s.asked.get(src);
  if (!st || !asked || s.stale) return true;
  return (['film', 'peaks'] as const).some((k) => w[k] > 0 && (!asked[k] || st[k].status === 'pending'));
}

async function flush(s: Store) {
  if (s.busy) {
    s.again = true;
    return;
  }
  const items = [...s.wants].filter(([src, w]) => needs(s, src, w)).map(([src, w]) => ({src, film: w.film > 0, peaks: w.peaks > 0}));
  s.stale = false;
  if (!items.length) return;
  s.busy = true;
  let retry: number | null = null;
  try {
    const r = await fetch(`/api/timeline/${encodeURIComponent(s.project)}/status`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({items})});
    if (!r.ok) throw new Error(`status ${r.status}`);
    const j = (await r.json()) as {sources: Record<string, SourceStatus>; retryMs: number | null};
    for (const it of items) {
      s.asked.set(it.src, {film: it.film, peaks: it.peaks});
      const st = j.sources[it.src];
      if (st) take(s, st);
    }
    s.polls = j.retryMs ? s.polls + 1 : 0;
    if (j.retryMs) retry = Math.min(4000, j.retryMs * 1.4 ** Math.min(s.polls, 6));
  } catch {
    // The server is restarting or this Studio has no timeline media yet: try again, slowly.
    s.polls++;
    retry = Math.min(15000, 1000 * 2 ** Math.min(s.polls, 4));
  } finally {
    s.busy = false;
  }
  if (s.again) {
    s.again = false;
    retry = 0;
  }
  if (retry != null && [...s.wants].some(([src, w]) => needs(s, src, w))) schedule(s, retry);
}

const readyUrl = (k: KindStatus | undefined) => (k?.status === 'ready' ? (k as FilmInfo | PeaksInfo).url : null);

// An answer in: keep it, and load a sprite or peaks file that is new (it replaces the one on screen once
// loaded, if the answer still names it).
function take(s: Store, st: SourceStatus) {
  const src = st.src;
  set(s, src, (m) => ({
    status: st,
    film: st.status === 'missing' || st.film.status === 'none' ? null : m.film,
    peaks: st.status === 'missing' || st.peaks.status === 'none' ? null : m.peaks,
  }));
  const film = st.film.status === 'ready' ? (st.film as FilmInfo) : null;
  const m = s.media.get(src)!;
  if (film && film.url !== m.film?.url && !s.loading.has(film.url)) {
    s.loading.add(film.url);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      s.loading.delete(film.url);
      set(s, src, (x) => (readyUrl(x.status?.film) === film.url ? {...x, film} : x));
    };
    img.onerror = () => {
      // Gone from the cache since (evicted): ask again, and the server makes it again.
      s.loading.delete(film.url);
      s.stale = true;
      schedule(s, 2000);
    };
    img.src = film.url;
  }
  const peaks = st.peaks.status === 'ready' ? (st.peaks as PeaksInfo) : null;
  if (peaks && peaks.url !== m.peaks?.info.url && !s.loading.has(peaks.url)) {
    s.loading.add(peaks.url);
    fetch(peaks.url)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: {data: string}) => {
        const bin = atob(j.data);
        const data = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
        set(s, src, (x) => (readyUrl(x.status?.peaks) === peaks.url ? {...x, peaks: {info: peaks, data}} : x));
      })
      .catch(() => {
        s.stale = true;
        schedule(s, 2000);
      })
      .finally(() => s.loading.delete(peaks.url));
  }
}

function want(s: Store, src: string, kind: Kind) {
  const w = s.wants.get(src) ?? {film: 0, peaks: 0};
  w[kind]++;
  s.wants.set(src, w);
  if (needs(s, src, w)) {
    s.polls = 0;
    schedule(s, 30);
  }
}

function unwant(s: Store, src: string, kind: Kind) {
  const w = s.wants.get(src);
  if (!w) return;
  w[kind] = Math.max(0, w[kind] - 1);
  if (!w.film && !w.peaks) s.wants.delete(src);
}

// Ask again about every source on screen (a file may have changed on disk). The window coming back
// into focus does this, at most every 5 s.
export function refreshTimelineMedia(project?: string) {
  for (const s of project ? [storeFor(project)] : stores.values()) {
    if (!s.wants.size) continue;
    s.stale = true;
    s.polls = 0;
    schedule(s, 0);
  }
}
let lastRefresh = 0;
const onFocus = () => {
  if (document.visibilityState !== 'visible' || Date.now() - lastRefresh < 5000) return;
  lastRefresh = Date.now();
  refreshTimelineMedia();
};
if (typeof window !== 'undefined') {
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onFocus);
}

function useSourceMedia(project: string, src: string, kind: Kind, visible = true): SourceMedia {
  const s = storeFor(project);
  useEffect(() => {
    if (!visible) return;
    want(s, src, kind);
    return () => unwant(s, src, kind);
  }, [s, src, kind, visible]);
  const subscribe = useCallback((fn: () => void) => {
    s.listeners.add(fn);
    return () => s.listeners.delete(fn);
  }, [s]);
  return useSyncExternalStore(subscribe, () => s.media.get(src) ?? EMPTY);
}

// The element's height, kept up to date.
function useHeight(ref: React.RefObject<HTMLElement | null>, initial: number): number {
  const [h, setH] = useState(initial);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setH(el.clientHeight || initial);
    const ro = new ResizeObserver(() => setH(el.clientHeight || initial));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, initial]);
  return h;
}

// ---------- the filmstrip ----------
const MAX_TILES = 240;

// The sprite cell whose frame time is nearest t.
export function nearestCell(times: readonly number[], t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && t - times[lo - 1] <= times[lo] - t ? lo - 1 : lo;
}

export type FilmTile = {left: number; width: number; cell: number; time: number; bx: number; by: number};

// The tiles across a clip block `width` px wide and `height` px tall. More tiles fit as the clip gets
// wider (zoom, a longer clip): square for upright footage, the frame's own shape (up to 16:9) for wide
// footage, sharing the width evenly. Tile i shows the frame nearest the source time under its middle,
// cover-fitted and cropped a little above centre (the prototype's 44%), cut from the sprite by
// background position: bx, by and the sprite's size, `size`, in px.
export function filmTiles(o: {inS: number; speed: number; pps: number; width: number; height: number; single?: boolean; film: Pick<FilmInfo, 'cols' | 'rows' | 'cellW' | 'cellH' | 'pad' | 'times'>}): {tiles: FilmTile[]; size: [number, number]} {
  const {film, width, height} = o;
  const shape = film.cellW / film.cellH;
  const target = height * Math.min(16 / 9, Math.max(1, shape));
  const n = o.single ? 1 : Math.max(1, Math.min(MAX_TILES, Math.round(width / Math.max(8, target))));
  const w = width / n;
  const scale = Math.max(w / film.cellW, height / film.cellH);
  const offX = (w - film.cellW * scale) / 2;
  const offY = (height - film.cellH * scale) * 0.44;
  const tiles: FilmTile[] = [];
  for (let i = 0; i < n; i++) {
    const time = o.inS + (((i + 0.5) * w) / o.pps) * o.speed;
    const cell = nearestCell(film.times, time);
    const col = cell % film.cols;
    const row = Math.floor(cell / film.cols);
    tiles.push({left: i * w, width: w, cell, time, bx: offX - col * (film.cellW + film.pad) * scale, by: offY - row * (film.cellH + film.pad) * scale});
  }
  const size: [number, number] = [(film.cols * film.cellW + (film.cols - 1) * film.pad) * scale, (film.rows * film.cellH + (film.rows - 1) * film.pad) * scale];
  return {tiles, size};
}

// Reuse the same cached frame in the bin and on suggestions. Older projects
// have no JPGs, and decoding every offscreen movie would slow down playback.
export function SourcePoster({project, src, at}: {project: string; src: string; at: number}): React.ReactElement {
  const box = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [{width, height}, setSize] = useState({width: 0, height: 0});
  const {film, status} = useSourceMedia(project, src, 'film', visible);
  useEffect(() => {
    const el = box.current!;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    const resize = new ResizeObserver(([entry]) => {
      const {width, height} = entry.contentRect;
      setSize({width, height});
    });
    observer.observe(el);
    resize.observe(el);
    return () => {observer.disconnect(); resize.disconnect();};
  }, []);
  const cell = film && width && height ? filmTiles({inS: at, speed: 0, pps: 1, width, height, single: true, film}) : null;
  const error = status?.film.status === 'error' ? status.film.error : status?.error;
  return <span ref={box} className="tm-poster" aria-hidden="true" title={error} data-ready={!!cell}
    style={cell && film ? {
      backgroundImage: `url("${film.url}")`,
      backgroundSize: `${cell.size[0]}px ${cell.size[1]}px`,
      backgroundPosition: `${cell.tiles[0].bx}px ${cell.tiles[0].by}px`,
    } : undefined}/>;
}

export type ClipFilmProps = {
  project: string;
  clip: Clip;
  fps: number;
  pps: number; // timeline pixels per second
  media?: MediaInfo; // its thumbnail shows until the filmstrip is ready (or if it can't be made)
  selected?: boolean;
  className?: string;
};

// Fills its clip block (absolutely positioned; the bottom leaves --tm-film-bottom, default 15px, for the
// block's audio strip). Draws nothing that takes the pointer, so reordering and trimming work through it.
export const ClipFilm: React.FC<ClipFilmProps> = React.memo(function ClipFilm({project, clip, fps, pps, media, selected, className}) {
  const ref = useRef<HTMLDivElement>(null);
  const height = useHeight(ref, 47);
  const m = useSourceMedia(project, clip.src, 'film');
  const width = (clipFrames(clip, fps) / fps) * pps;
  const film = m.film;
  const speed = clipSpeed(clip);
  const layout = useMemo(() => (film && height > 0 ? filmTiles({inS: clip.in, speed, pps, width, height, film}) : null), [film, clip.in, speed, pps, width, height]);
  const missing = m.status?.status === 'missing';
  const thumb = !film && !missing && media?.thumb ? mediaUrl(project, media.thumb, media.revision) : null;
  const state = missing ? 'missing' : layout ? 'strip' : thumb ? 'thumb' : 'none';
  return (
    <div
      ref={ref}
      className={`tm-film ${selected ? 'sel' : ''} ${missing ? 'missing' : ''} ${className ?? ''}`}
      data-film={state}
      aria-hidden="true"
      style={thumb ? {backgroundImage: `url(${thumb})`} : undefined}
    >
      {layout && film ? (
        <div className="tm-tiles" style={{'--tm-sprite': `url(${film.url})`, '--tm-sprite-size': `${layout.size[0]}px ${layout.size[1]}px`} as React.CSSProperties}>
          {layout.tiles.map((t, i) => (
            <div key={i} className="tm-tile" data-t={t.time.toFixed(3)} style={{left: t.left, width: t.width, backgroundPosition: `${t.bx}px ${t.by}px`}} />
          ))}
        </div>
      ) : null}
      {missing ? <span className="tm-film-note">missing</span> : null}
    </div>
  );
});

// ---------- the audio lane ----------
const BAR = 2; // px between bars

export type WaveDrawing = {bars: string; hot: string; shade: string; line: string};

// The waveform of a clip block `width` px wide, as SVG paths in a 0..width x 0..100 box: one bar per 2
// px, each the loudest peak under it, through the clip's gain (volume and fades, the curve the video
// plays), on the same dB scale the server measured (floorDb..0 dBFS, bottom to top). `hot`: bars the
// gain lifts past full scale (they would clip). `shade` and `line`: the gain envelope, where it is below
// full scale (fades, a lowered volume). Mute is not applied: a muted clip draws its waveform dimmed.
export function waveBars(o: {clip: Clip; fps: number; pps: number; width: number; data: Uint8Array; rate: number; floorDb: number}): WaveDrawing {
  const {clip, fps, pps, width, data, rate, floorDb} = o;
  const len = clipFrames(clip, fps) / fps;
  const speed = clipSpeed(clip);
  const step = Math.max(BAR, width / 3000);
  const level = (dB: number) => Math.max(0, Math.min(1, (dB - floorDb) / -floorDb));
  let bars = '';
  let hot = '';
  for (let x = 0; x < width - 0.5; x += step) {
    const t0 = x / pps;
    const t1 = Math.min(len, (x + step) / pps);
    const s0 = clip.in + t0 * speed;
    const s1 = clip.in + t1 * speed;
    const j0 = Math.max(0, Math.floor(s0 * rate));
    const j1 = Math.min(data.length, Math.max(j0 + 1, Math.ceil(s1 * rate)));
    let v = 0;
    for (let j = j0; j < j1; j++) if (data[j] > v) v = data[j];
    const g = clipGainAt(clip, fps, (t0 + t1) / 2);
    if (!v || g <= 0) continue;
    const dB = floorDb + (v / 255) * -floorDb + 20 * Math.log10(g);
    const h = level(dB);
    if (h <= 0) continue;
    const seg = `M${(x + step / 2).toFixed(1)} ${(50 - h * 46).toFixed(1)}v${Math.max(0.8, h * 92).toFixed(1)}`;
    if (dB > -0.5) hot += seg;
    else bars += seg;
  }
  let shade = '';
  let line = '';
  if (clipHasGain(clip)) {
    const env: [number, number][] = [];
    for (let x = 0; ; x = Math.min(width, x + 4)) {
      const g = clipGainAt(clip, fps, Math.min(len, x / pps));
      env.push([x, g > 0 ? level(20 * Math.log10(g)) : 0]);
      if (x >= width) break;
    }
    if (env.some(([, e]) => e < 0.995)) {
      const top = env.map(([x, e]) => `${x.toFixed(1)} ${(50 - e * 46).toFixed(1)}`);
      const bottom = env.map(([x, e]) => `${x.toFixed(1)} ${(50 + e * 46).toFixed(1)}`);
      shade = `M0 0L${top.join('L')}L${width.toFixed(1)} 0ZM0 100L${bottom.join('L')}L${width.toFixed(1)} 100Z`;
      line = `M${top.join('L')}M${bottom.join('L')}`;
    }
  }
  return {bars, hot, shade, line};
}

const dbText = (v: number) => (v === 0 ? 'silent' : `${v > 1 ? '+' : '−'}${Math.abs(20 * Math.log10(v)).toFixed(1)} dB`);

const WaveBlock: React.FC<{project: string; clip: Clip; fps: number; pps: number; left: number; width: number; selected: boolean; onSelect?: (id: string) => void}> = React.memo(function WaveBlock({project, clip, fps, pps, left, width, selected, onSelect}) {
  const m = useSourceMedia(project, clip.src, 'peaks');
  const st = m.status;
  const peaks = m.peaks;
  const drawing = useMemo(
    () => (peaks && width > 0 ? waveBars({clip, fps, pps, width, data: peaks.data, rate: peaks.info.rate, floorDb: peaks.info.floorDb}) : null),
    // The fields of the clip the drawing reads, not its identity (a text edit makes a new clip object).
    [peaks, clip.in, clip.out, clip.speed, clip.volume, clip.fadeIn, clip.fadeOut, fps, pps, width],
  );
  const state = st?.status === 'missing' ? 'missing' : st?.peaks.status === 'none' ? 'silent' : st?.peaks.status === 'error' || st?.status === 'error' ? 'error' : drawing ? 'wave' : 'loading';
  const note = state === 'missing' ? 'missing' : state === 'silent' ? 'no audio' : state === 'error' ? 'no waveform' : '';
  const vol = clipVolume(clip);
  const reason = st?.peaks.status === 'none' ? st.peaks.reason : st?.peaks.status === 'error' ? st.peaks.error : st?.error;
  const title = [
    `Camera audio · ${clip.src.replace(/^raw\//, '')}`,
    clip.muted ? 'muted' : vol !== 1 ? `volume ${Math.round(vol * 100)}% (${dbText(vol)})` : '',
    clipFadeIn(clip) ? `fade in ${clipFadeIn(clip)} s` : '',
    clipFadeOut(clip) ? `fade out ${clipFadeOut(clip)} s` : '',
    reason ?? '',
  ].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      aria-label={`Edit ${title}`}
      aria-pressed={selected}
      className={`tm-wave ${state} ${clip.muted ? 'muted' : ''} ${selected ? 'sel' : ''}`}
      data-wave={state}
      data-wave-id={clip.id}
      style={{left, width}}
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onSelect?.(clip.id);
      }}
    >
      <svg className="tm-wave-svg" viewBox={`0 0 ${Math.max(1, width).toFixed(1)} 100`} preserveAspectRatio="none" aria-hidden="true">
        <path className="tm-mid" d={`M0 50H${width.toFixed(1)}`} />
        {drawing?.shade ? <path className="tm-env" d={drawing.shade} /> : null}
        {drawing?.bars ? <path className="tm-bars" d={drawing.bars} /> : null}
        {drawing?.hot ? <path className="tm-bars tm-hot" d={drawing.hot} /> : null}
        {drawing?.line ? <path className="tm-env-line" d={drawing.line} /> : null}
      </svg>
      {clip.muted || vol !== 1 || note ? (
        <span className="tm-wave-tags">
          {clip.muted ? <span className="tm-wave-tag" aria-label="muted"><IconMute size={10} /></span> : null}
          {!clip.muted && vol !== 1 ? <span className={`tm-wave-tag ${vol > 1 ? 'up' : ''}`}>{dbText(vol)}</span> : null}
          {note && width >= (clip.muted || vol !== 1 ? 90 : 62) ? <span className="tm-wave-tag note">{note}</span> : null}
        </span>
      ) : null}
    </button>
  );
});

export type AudioLaneProps = {
  project: string;
  edit: EditDoc;
  pps: number; // timeline pixels per second, as the clip blocks
  pad?: number; // px before the first clip (the Timeline's PAD)
  selectedClipId?: string | null;
  playerMuted?: boolean; // the preview is muted: every waveform dims (the prototype's mute)
  onSelectClip?: (id: string) => void;
  className?: string;
  style?: React.CSSProperties;
};

// One block per clip, at the clip block's place and width (frames, as the Timeline lays them out).
export const AudioLane: React.FC<AudioLaneProps> = ({project, edit, pps, pad = 12, selectedClipId, playerMuted, onSelectClip, className, style}) => {
  const fps = edit.fps;
  return (
    <div className={`tm-audio-lane ${playerMuted ? 'off' : ''} ${className ?? ''}`} style={style} data-audio-lane>
      {clipSpans(edit).map(({clip, from, len}) => (
        <WaveBlock key={clip.id} project={project} clip={clip} fps={fps} pps={pps} left={pad + (from / fps) * pps} width={(len / fps) * pps} selected={selectedClipId === clip.id} onSelect={onSelectClip} />
      ))}
    </div>
  );
};

// Whether the Player is muted, for AudioLane's playerMuted.
export function usePlayerMuted(player: PlayerRef | null | undefined): boolean {
  const [muted, setMuted] = useState(() => !!player?.isMuted());
  useEffect(() => {
    if (!player) return;
    const fn = () => setMuted(player.isMuted());
    fn();
    player.addEventListener('mutechange', fn);
    return () => player.removeEventListener('mutechange', fn);
  }, [player]);
  return muted;
}
