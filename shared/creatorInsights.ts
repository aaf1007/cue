export const platforms = {instagram:'Instagram Reels', tiktok:'TikTok', youtube:'YouTube'} as const;
export type Platform = keyof typeof platforms;
export const metrics = {
  views:'Views', likes:'Likes', comments:'Comments', shares:'Shares', saves:'Saves', reach:'Reach',
  watchSeconds:'Avg. watch time', completion:'Watched in full',
};
export type Metric = keyof typeof metrics;
export const metricKeys = Object.keys(metrics) as Metric[];
export type VideoStats = {id:string; title:string; published?:string; reelCode?:string} & Partial<Record<Metric, number>>;
export type VideoReport = {platform:Platform; videos:VideoStats[]; skipped:number};

export class ReportError extends Error {}
export const maxVideos = 1500;

export function isPlatform(value: unknown): value is Platform {
  return typeof value === 'string' && Object.hasOwn(platforms, value);
}

export function reelCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  return /^https:\/\/(?:www\.)?instagram\.com\/reels?\/([\w-]{1,96})(?:[/?#]|$)/i.exec(value)?.[1];
}

export function validMetric(key: Metric, value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return false;
  if (key === 'completion') return value <= 100;
  if (key === 'watchSeconds') return value <= 86400;
  // Summing a full report must preserve individual counts exactly.
  return Number.isSafeInteger(value) && value <= Number.MAX_SAFE_INTEGER / maxVideos;
}

export function postTitle(text: string, id: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact ? Array.from(compact).slice(0, 160).join('') : 'Video ' + id;
}

export function checkReport(report: VideoReport): void {
  if (!isPlatform(report?.platform) || !Array.isArray(report.videos) || !Number.isSafeInteger(report.skipped) || report.skipped < 0) {
    throw new ReportError('Invalid video report.');
  }
  if (!report.videos.length) throw new ReportError('No matching videos. Choose a report with one row per video.');
  if (report.videos.length > maxVideos) throw new ReportError('Choose a report with up to 1,500 videos.');
  const seen = new Set<string>();
  const codes = new Set<string>();
  for (const video of report.videos) {
    if (typeof video?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(video.id)
      || typeof video.title !== 'string' || !video.title.trim() || video.title.length > 320
      || (video.published !== undefined && (typeof video.published !== 'string' || video.published.length > 80))) {
      throw new ReportError('Check the video IDs, titles and publish dates in this report.');
    }
    if (seen.has(video.id)) throw new ReportError('A video appears twice. Use a report with one row per video.');
    seen.add(video.id);
    if (video.reelCode !== undefined) {
      if (report.platform !== 'instagram' || typeof video.reelCode !== 'string'
        || !/^[\w-]{1,96}$/.test(video.reelCode) || codes.has(video.reelCode)) {
        throw new ReportError('Check that each Reel has its own valid permalink.');
      }
      codes.add(video.reelCode);
    }
    const present = metricKeys.filter(key => video[key] !== undefined);
    if (!present.length || present.some(key => !validMetric(key, video[key]))) {
      throw new ReportError('Each video needs at least one valid measurement.');
    }
  }
}
