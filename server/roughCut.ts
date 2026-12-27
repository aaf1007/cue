import {randomUUID} from 'node:crypto';
import type {EditDoc, MediaInfo} from '../shared/types.ts';
import {macTool} from './macTool.ts';
import {projectPath} from './paths.ts';
import {CAPTION_LAYOUT} from './referenceCaption.ts';

// Inspect eligible originals on this Mac. Only the winning source time can
// enter the clip list. A tie or an unreadable take needs no recommendation.
export async function firstCutMoments(project: string, media: MediaInfo[], signal: AbortSignal): Promise<Map<string, number>> {
  const moments = new Map<string, number>();
  const takes = media.filter(m => m.duration >= 5 && !m.missing && !m.protected)
    .sort((a,b) => b.duration - a.duration).slice(0,40);
  if (!takes.length || process.platform !== 'darwin') return moments;
  const budget = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const worker = async (): Promise<void> => {
    while (!budget.aborted) {
      const take = takes.shift();
      if (!take) return;
      const count = take.duration > 60 ? 7 : take.duration > 15 ? 5 : 3;
      const times = Array.from({length:count}, (_,i) => Number(((i + 0.5) * take.duration / count).toFixed(2)));
      try {
        const raw = await macTool(CAPTION_LAYOUT, [projectPath(project,take.src), '--quality', ...times.map(String)], {signal:budget});
        const scores: unknown = JSON.parse(raw);
        if (!Array.isArray(scores) || scores.length !== count) continue;
        const ranked = times.map((at,i) => ({at, score:scores[i]})).filter(x => Number.isFinite(x.score))
          .sort((a,b) => b.score - a.score);
        if (ranked.length > 1 && ranked[0].score - ranked.at(-1)!.score > 0.03) moments.set(take.src, ranked[0].at);
      } catch {
        // A missing Vision model or a timeout still leaves a timing-based cut.
        signal.throwIfAborted();
      }
    }
  };
  await Promise.all([worker(),worker()]);
  signal.throwIfAborted();
  return moments;
}

type CutSources = {edit: EditDoc; media: MediaInfo[]; moments?: ReadonlyMap<string, number>};
type AddClip = {op:'addClip'; id:string; src:string; in:number; out:number};

// Preserve the selected recording order, keep camera sound and avoid
// record/stop handles without inventing scenes or labels.
export function roughCut({edit, media, moments}: CutSources): AddClip[] {
  const sources = media.filter(m => !m.missing && !m.protected && Number.isFinite(m.duration) && m.duration >= 1 / edit.fps);
  const pace = edit.preset?.pacing;
  const beat = pace === 'Fast' ? 1.5 : pace === 'Relaxed' ? 3.5 : 2.5;
  const count = Math.min(sources.length, Math.ceil(90 / beat));
  return Array.from({length:count}, (_, i) => {
    const index = Math.round(i * (sources.length - 1) / Math.max(1, count - 1));
    const {src, duration} = sources[index];
    const seconds = count === 1 ? 12 : beat * (i === count - 1 ? 1.3 : i % 3 === 0 ? .8 : 1);
    const center = moments?.get(src) ?? duration / 2;
    const offset = Math.min(duration - seconds, center - seconds / 2);
    const start = Math.max(0, Math.floor(offset * edit.fps) / edit.fps);
    return {op:'addClip', id:randomUUID(), src, in:start, out:Math.min(duration, start + seconds)};
  });
}
