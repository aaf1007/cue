import {
  checkReport, metricKeys, ReportError, type Metric, type VideoReport, type VideoStats,
} from '../../shared/creatorInsights.ts';

export const sources = {csv:'CSV', api:'API', paste:'Pasted table'} as const;
type Counts = Partial<Record<Metric,number>>;
export type PreviousNumbers = {importedAt:number; values:Map<string,Counts>};
const importTime = new Intl.DateTimeFormat(undefined,{month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit'});
export const reportDate = (timestamp:number): string => importTime.format(timestamp);
export type SavedReport = VideoReport & {
  source: keyof typeof sources;
  revision: string;
  importedAt: number;
  links: Map<string, string>;
  comparison?: PreviousNumbers;
};

// A link-only row uses its shortcode as the row key. Even an all-digit
// shortcode belongs to a different namespace from Instagram media IDs.
function matchingVideos(previous: SavedReport | undefined, next: VideoReport): Map<string,VideoStats> {
  const matches = new Map<string,VideoStats>();
  if (!previous || previous.platform !== next.platform) return matches;
  const byId = new Map<string,VideoStats>();
  const byCode = new Map<string,VideoStats>();
  for (const video of previous.videos) {
    if (video.id !== video.reelCode) byId.set(video.id,video);
    if (video.reelCode) byCode.set(video.reelCode,video);
  }
  const used = new Set<string>();
  for (const video of next.videos) {
    const hasMediaId = video.id !== video.reelCode;
    const mediaMatch = hasMediaId ? byId.get(video.id) : undefined;
    const codeMatch = video.reelCode ? byCode.get(video.reelCode) : undefined;
    const prior = mediaMatch ?? codeMatch;
    if (!prior || (mediaMatch && codeMatch && mediaMatch !== codeMatch)) continue;
    if (prior.reelCode && video.reelCode && prior.reelCode !== video.reelCode) continue;
    if (hasMediaId && prior.id !== prior.reelCode && prior.id !== video.id) continue;
    if (used.has(prior.id)) throw new ReportError('Two rows match the same Reel. Keep one row per video.');
    used.add(prior.id);
    matches.set(video.id,prior);
  }
  return matches;
}

export function compareSnapshot(previous: SavedReport, next: VideoReport): PreviousNumbers | undefined {
  const prior = matchingVideos(previous,next);
  const values = new Map<string,Counts>();
  for (const video of next.videos) {
    const before = prior.get(video.id);
    if (!before) continue;
    const numbers: Counts = {};
    for (const key of metricKeys) {
      if (before[key] !== undefined && video[key] !== undefined) numbers[key] = before[key];
    }
    if (Object.keys(numbers).length) values.set(video.id,numbers);
  }
  if (values.size) return {importedAt:previous.importedAt,values};
}

export function saveSnapshot(report: VideoReport, source: SavedReport['source'], previous?: SavedReport): SavedReport {
  checkReport(report);
  const {platform, skipped} = report;
  const links = new Map<string, string>();
  const matches = matchingVideos(previous,report);
  const videos = report.videos.map(row => {
    const {id, title, published} = row;
    const clean: VideoStats = {id, title, published};
    if (row.reelCode) clean.reelCode = row.reelCode;
    for (const key of metricKeys) if (row[key] !== undefined) clean[key] = row[key];
    const prior = matches.get(id);
    const edit = prior && previous?.links.get(prior.id);
    if (edit) links.set(id, edit);
    return clean;
  });
  return {platform, videos, skipped, source, links, importedAt:Date.now(), revision:crypto.randomUUID()};
}

export function setEditLink(report: SavedReport, post: string, edit: string): SavedReport {
  if (!report.videos.some(video => video.id === post)) throw new ReportError('Choose a video from this report.');
  const links = new Map(report.links);
  if (edit) links.set(post, edit);
  else links.delete(post);
  return {...report, links, revision:crypto.randomUUID()};
}

export function rankVideos(videos: VideoStats[], metric: Metric) {
  const records = [...videos].sort((a,b) => (b[metric] ?? -1) - (a[metric] ?? -1));
  const values = records.flatMap(video => video[metric] ?? []);
  const measured = values.length;
  const middle = Math.floor(measured / 2);
  const median = measured ? (values[middle] + values[Math.floor((measured-1)/2)]) / 2 : undefined;
  // Reached accounts can overlap. A per-video rate or average isn't a count.
  const sum = ['views','likes','comments','shares','saves'].includes(metric);
  const total = sum && measured && measured === records.length ? values.reduce((a,b) => a+b, 0) : undefined;
  return {records, measured, median, total};
}
