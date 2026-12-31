import {
  checkReport, metricKeys, ReportError, type Metric, type VideoReport, type VideoStats,
} from '../../shared/creatorInsights.ts';

export const sources = {csv:'CSV', api:'API', paste:'Pasted table'} as const;
export type SavedReport = VideoReport & {
  source: keyof typeof sources;
  revision: string;
  importedAt: number;
  links: Map<string, string>;
};

export function saveSnapshot(report: VideoReport, source: SavedReport['source'], previous?: SavedReport): SavedReport {
  checkReport(report);
  const {platform, skipped} = report;
  const links = new Map<string, string>();
  const videos = report.videos.map(row => {
    const {id, title, published} = row;
    const clean: VideoStats = {id, title, published};
    for (const key of metricKeys) if (row[key] !== undefined) clean[key] = row[key];
    const edit = previous?.platform === platform && previous.links.get(id);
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
