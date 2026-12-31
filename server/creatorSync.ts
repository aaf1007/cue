import type {Express} from 'express';
import {checkReport, postTitle, ReportError, type VideoReport, type VideoStats} from '../shared/creatorInsights.ts';

const maxPosts = 20;
const graph = 'https://graph.instagram.com/v27.0/';
const list = 'https://open.tiktokapis.com/v2/video/list/';
const invalid = 'The platform returned an incomplete report. Try again or import a CSV.';
type Row = Record<string, unknown>;
type RequestData = (url: URL, body?: Row) => Promise<Row>;

function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ReportError(invalid);
  return value as Row;
}

function rows(value: unknown): Row[] {
  if (!Array.isArray(value) || value.length > maxPosts) throw new ReportError(invalid);
  return value.map(row);
}

function numericId(id: unknown): string {
  if (typeof id !== 'string' || !/^\d{1,40}$/.test(id)) throw new ReportError(invalid);
  return id;
}

async function responseData(response: Response): Promise<Row> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (response.status === 429) throw new ReportError('Too many requests. Wait a few minutes before trying again.');
    if ([400,401,403].includes(response.status)) {
      throw new ReportError('Check your access token, account type and read permissions, then try again.');
    }
    throw new ReportError('Couldn’t load your videos. Try again later.');
  }
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  let total = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.length;
    if (total > 512 * 1024) {
      await reader.cancel();
      throw new ReportError(invalid);
    }
    chunks.push(value);
  }
  const result = row(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (result.error && row(result.error).code !== 'ok') {
    throw new ReportError('The platform declined this request. Check the token and read permissions.');
  }
  return result;
}

const tiktokFields = {views:'view_count', likes:'like_count', comments:'comment_count', shares:'share_count'};

async function tiktok(request: RequestData): Promise<VideoReport> {
  const url = new URL(list);
  url.searchParams.set('fields',['id','title','create_time',...Object.values(tiktokFields)].join(','));
  const posts = new Map<string, VideoStats>();
  let cursor: number | undefined;
  for (let page = 0; page < 3; page++) {
    const {data} = await request(url,{max_count:maxPosts, cursor});
    const result = row(data);
    for (const video of rows(result.videos)) {
      const id = numericId(video.id);
      if (posts.has(id)) continue;
      const stats: VideoStats = {id, title:postTitle(typeof video.title === 'string' ? video.title : '', id)};
      if (typeof video.create_time === 'number') stats.published = new Date(video.create_time * 1000).toISOString().slice(0,10);
      for (const key of Object.keys(tiktokFields) as (keyof typeof tiktokFields)[]) {
        const count = video[tiktokFields[key]];
        if (count !== undefined && typeof count !== 'number') throw new ReportError(invalid);
        if (count !== undefined) stats[key] = count;
      }
      posts.set(id, stats);
      if (posts.size === maxPosts) break;
    }
    if (!result.has_more || posts.size === maxPosts) break;
    if (typeof result.cursor !== 'number' || !Number.isSafeInteger(result.cursor) || result.cursor === cursor) break;
    cursor = result.cursor;
  }
  return {platform:'tiktok', videos:[...posts.values()], skipped:0};
}

const reelMetrics = {views:'views', likes:'likes', comments:'comments', shares:'shares', saved:'saves', reach:'reach'} as const;

async function instagram(request: RequestData): Promise<VideoReport> {
  const account = await request(new URL(graph + 'me?fields=user_id'));
  const url = new URL(graph + numericId(account.user_id) + '/media');
  url.searchParams.set('fields','id,media_type,permalink,timestamp');
  url.searchParams.set('limit', String(maxPosts));
  const reels = new Map<string, VideoStats>();
  let skipped = 0;
  for (let page = 0; page < 3; page++) {
    const result = await request(url);
    for (const post of rows(result.data)) {
      // Instagram Login doesn't expose the Facebook Login media_product_type field.
      const code = typeof post.permalink === 'string' &&
        /^https:\/\/(?:www\.)?instagram\.com\/reels?\/([\w-]{1,96})(?:[/?#]|$)/i.exec(post.permalink)?.[1];
      if (!code || post.media_type !== 'VIDEO') { skipped++; continue; }
      const id = numericId(post.id);
      const video: VideoStats = {id, title:'Reel ' + code};
      if (typeof post.timestamp === 'string') video.published = post.timestamp.slice(0,10);
      reels.set(id,video);
      if (reels.size === maxPosts) break;
    }
    if (!result.paging || reels.size === maxPosts) break;
    const paging = row(result.paging);
    if (!paging.next || !paging.cursors) break;
    // Never send a credential to a response-provided URL, even for pagination.
    const {after} = row(paging.cursors);
    if (typeof after !== 'string' || !after || after.length > 1024 || after === url.searchParams.get('after')) break;
    url.searchParams.set('after',after);
  }
  const videos = [...reels.values()];
  for (let i = 0; i < videos.length; i += 4) {
    await Promise.all(videos.slice(i,i+4).map(async video => {
      const target = new URL(graph + video.id + '/insights');
      target.searchParams.set('metric', Object.keys(reelMetrics).join(','));
      const {data} = await request(target);
      for (const metric of rows(data)) {
        if (typeof metric.name !== 'string' || !Object.hasOwn(reelMetrics,metric.name)) continue;
        const key = reelMetrics[metric.name as keyof typeof reelMetrics];
        const entry = metric.total_value ?? (Array.isArray(metric.values) ? metric.values[0] : undefined);
        if (entry === undefined) continue;
        const {value} = row(entry);
        if (typeof value !== 'number') throw new ReportError(invalid);
        video[key] = value;
      }
    }));
  }
  return {platform:'instagram', videos, skipped};
}

export async function fetchCreatorReport(input: unknown, cancelled: AbortSignal): Promise<VideoReport> {
  const args = row(input);
  const {platform,accessToken} = args;
  if ((platform !== 'tiktok' && platform !== 'instagram') || Object.keys(args).length !== 2
    || typeof accessToken !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(accessToken)) {
    throw new ReportError('Choose Instagram or TikTok and enter an access token.');
  }
  const stop = new AbortController();
  const signal = AbortSignal.any([cancelled, stop.signal, AbortSignal.timeout(30_000)]);
  const request: RequestData = async (url, body) => {
    signal.throwIfAborted();
    const response = await fetch(url, {
      method:body ? 'POST' : 'GET', redirect:'error', signal, body:body && JSON.stringify(body),
      headers:{Authorization:'Bearer ' + accessToken, Accept:'application/json', ...(body && {'Content-Type':'application/json'})},
    });
    return responseData(response);
  };
  try {
    const report = await (platform === 'tiktok' ? tiktok(request) : instagram(request));
    signal.throwIfAborted();
    checkReport(report);
    return report;
  } catch (error) {
    if (error instanceof ReportError) throw error;
    throw new ReportError('Couldn’t load the report. Check your connection or import a CSV.');
  } finally {
    stop.abort();
  }
}

export function registerCreatorSync(app: Express): void {
  app.post('/api/desktop/insights', async (req,res) => {
    const cancel = new AbortController();
    res.once('close', () => cancel.abort());
    res.set('Cache-Control','no-store');
    try {
      const result = await fetchCreatorReport(req.body, cancel.signal);
      if (!res.destroyed) res.json(result);
    } catch (error) {
      if (!res.destroyed) res.status(400).json({error:error instanceof ReportError ? error.message : invalid});
    }
  });
}
