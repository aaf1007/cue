import {parse} from 'csv-parse/browser/esm/sync';
import {
  checkReport, maxVideos, metricKeys, metrics, platforms, postTitle, reelCode, ReportError, validMetric,
  type Metric, type Platform, type VideoReport, type VideoStats,
} from '../../shared/creatorInsights.ts';

export const csvByteLimit = 2 * 1024 * 1024;
const columns: Record<Metric, string[]> = {
  views:['views','plays','video views','total views','total video views'],
  likes:['likes','total likes','like count'], comments:['comments','total comments','comments added','comment count'],
  shares:['shares','total shares','share count'], saves:['saves','saved','favorites','total saves'],
  reach:['reach','accounts reached'], watchSeconds:['average watch time','average watch time (s)','average view duration'],
  completion:['watched full video','watched full video (%)','watched full video %'],
};

function readTable(input: string): string[][] {
  if (input.length > csvByteLimit || new TextEncoder().encode(input).length > csvByteLimit) {
    throw new ReportError('Choose a CSV under 2 MB.');
  }
  if (/[\0\uFFFD]/.test(input)) throw new ReportError('Save the report as UTF-8 CSV and try again.');
  const text = input.trimStart().replace(/^sep=[,;\t]\r?\n/i, '');
  const header = text.split(/[\r\n]/, 1)[0];
  if (header.length > 8192) throw new ReportError('Check the column names on the first line.');
  const delimiter = header.includes('\t') ? '\t' : header.includes(';') ? ';' : ',';
  try {
    return parse(text, {delimiter, trim:true, skip_empty_lines:true, max_record_size:65536, to:maxVideos + 3});
  } catch {
    throw new ReportError('Check the CSV quotes and column count. Export a fresh report if a row was split.');
  }
}

function postId(platform: Platform, value: string): string {
  const id = value.replace(/^'(?=\d+$)/,'').replace(/^="(\d+)"$/, '$1');
  if (platform === 'tiktok') return /^\d+$/.test(id) ? id :
    /^https:\/\/(?:www\.)?tiktok\.com\/@[^/?#]+\/video\/(\d+)(?:[/?#]|$)/i.exec(id)?.[1] ?? '';
  if (platform === 'instagram') return /^[\w-]+$/.test(id) ? id : reelCode(id) ?? '';
  if (/^[\w-]{11}$/.test(id)) return id;
  if (!URL.canParse(id)) return '';
  const url = new URL(id);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
  if (url.hostname === 'youtu.be') return /^\/([\w-]{11})\/?$/.exec(url.pathname)?.[1] ?? '';
  if (!/^(?:www\.|m\.)?youtube\.com$/.test(url.hostname)) return '';
  if (url.pathname === '/watch') {
    const values = url.searchParams.getAll('v');
    return values.length === 1 && /^[\w-]{11}$/.test(values[0]) ? values[0] : '';
  }
  return /^\/shorts\/([\w-]{11})\/?$/.exec(url.pathname)?.[1] ?? '';
}

function measurement(key: Metric, raw: string): number {
  if (key === 'watchSeconds') {
    const clock = /^(?:(\d+):)?(\d{1,2}):([0-5]\d(?:\.\d+)?)$/.exec(raw);
    if (clock && +clock[2] < 60) return +(clock[1] ?? 0) * 3600 + +clock[2] * 60 + +clock[3];
    return /^\d+(?:\.\d+)?\s*s?$/i.test(raw) ? Number(raw.replace(/s$/i,'')) : NaN;
  }
  if (key === 'completion') return /^\d+(?:\.\d+)?\s*%?$/.test(raw) ? Number(raw.replace('%','')) : NaN;
  return /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw) ? Number(raw.replaceAll(',','')) : NaN;
}

// Read only named report columns. Never evaluate spreadsheet cells or open a post URL.
export function parseReport(platform: Platform, input: string): VideoReport {
  const [header = [], ...rows] = readTable(input);
  const names = header.map(cell => cell.trim().toLowerCase());
  const index = (...keys: string[]): number => keys.map(key => names.indexOf(key)).find(i => i >= 0) ?? -1;
  const id = {instagram:index('post id','media id'), tiktok:index('video id'), youtube:index('content','video id')}[platform];
  const link = platform === 'instagram' ? index('permalink') : index('video link','video url');
  const title = index('video title','video name','description','caption','title');
  const date = index('publish time','post time','video publish time','date posted','published');
  const type = index('post type','media product type');
  const fields = metricKeys.flatMap(key => {
    const indices = names.flatMap((name, i) => columns[key].includes(name) ? [i] : []);
    if (indices.length > 1) throw new ReportError('Keep just one column for ' + metrics[key] + '.');
    return indices.map(i => ({key,i}));
  });
  if ((id < 0 && link < 0) || !fields.length) {
    throw new ReportError('Include the ' + platforms[platform] + ' post ID or link and at least one metric like Views.');
  }
  if (rows.length > maxVideos + 1) throw new ReportError('Choose a smaller report with up to 1,500 videos.');
  const videos: VideoStats[] = [];
  for (const [i,row] of rows.entries()) {
    if (platform === 'instagram' && type >= 0 && !/^(?:ig |instagram )?reels?$/i.test(row[type].trim())) continue;
    const primary = row[id]?.trim();
    const url = row[link]?.trim();
    if (platform === 'youtube' && primary?.toLowerCase() === 'total') continue;
    const key = postId(platform, primary || url || '');
    if (!key) throw new ReportError('Check the ' + platforms[platform] + ' ID or link in row ' + (i+2) + '.');
    // Instagram media IDs and permalink shortcodes use different identifiers.
    if (platform !== 'instagram' && primary && url && postId(platform,url) !== key) {
      throw new ReportError('The ID and link in row ' + (i+2) + ' don’t match. Keep one or correct the row.');
    }
    const video: VideoStats = {id:key, title:postTitle(row[title] ?? '', key)};
    if (platform === 'instagram') {
      const primaryCode = reelCode(primary);
      const code = reelCode(url) ?? primaryCode;
      if (primaryCode && code !== primaryCode) throw new ReportError('Check the two Reel links in row ' + (i+2) + '.');
      if (code) video.reelCode = code;
    }
    if (row[date]?.trim()) video.published = row[date].trim();
    for (const {key,i:column} of fields) {
      const raw = row[column].trim();
      if (/^(?:|--?|—|–|n\/a)$/i.test(raw)) continue;
      const value = measurement(key, raw);
      if (!validMetric(key, value)) throw new ReportError('Check ' + metrics[key] + ' in row ' + (i+2) + '.');
      video[key] = value;
    }
    videos.push(video);
  }
  const report = {platform, videos, skipped:rows.length - videos.length};
  checkReport(report);
  return report;
}
