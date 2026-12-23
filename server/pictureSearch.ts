// Pictures from Wikimedia Commons, which are free to use as long as the author is credited. Only the words searched for
// leave this Mac. The editor asks for one by its number, and its address is looked up here again, so nothing the page sends
// is ever an address to fetch.
import {Readable} from 'node:stream';
import type {ReadableStream} from 'node:stream/web';
import timers from 'node:timers/promises';
import type {FoundPicture, PictureFile} from '../shared/cards.ts';
import {importPicture} from './pictures.ts';

const API = 'https://commons.wikimedia.org/w/api.php';
const HEADERS = {'User-Agent': 'local-video-editor/1.0'};
const PAGE = 24;
const WIDE = {tile: 330, video: 1920}; // px, of the sizes Commons keeps
const TRIES = 4; // its search is often too busy for a moment

type Info = {width?: number; height?: number; url?: string; thumburl?: string; descriptionurl?: string; extmetadata?: Record<string, {value?: unknown} | undefined>};
type Page = {pageid?: number; title?: string; index?: number; imageinfo?: Info[]};
type Answer = {error?: {code?: string; info?: string}; query?: {pages?: Page[]}; continue?: {gsroffset?: number}};

const NAMED: Record<string, string> = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};
// What Commons writes about a file is HTML: its words.
export const plain = (html: unknown): string =>
  String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&(?:#(\d{1,6})|#x([\da-f]{1,5})|(\w+));/gi, (all, dec?: string, hex?: string, name?: string) =>
    (name ? NAMED[name.toLowerCase()] ?? all : String.fromCodePoint(parseInt(dec ?? hex!, dec ? 10 : 16)))).replace(/\s+/g, ' ').trim();

const onWikimedia = (address: unknown): URL | null => {
  const url = typeof address === 'string' ? URL.parse(address) : null;
  return url?.protocol === 'https:' && url.hostname.endsWith('.wikimedia.org') && !url.port ? url : null;
};

async function ask(params: Record<string, string>, signal: AbortSignal): Promise<Answer> {
  const url = API + '?' + new URLSearchParams({action: 'query', format: 'json', formatversion: '2', prop: 'imageinfo', iiprop: 'url|size|extmetadata', iiextmetadatafilter: 'Artist|LicenseShortName', ...params});
  for (let tried = 1; ; tried++) {
    const response = await fetch(url, {headers: HEADERS, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), redirect: 'error'}).catch((error: Error) => {
      signal.throwIfAborted();
      throw new Error(error.name === 'TimeoutError' ? 'Wikimedia Commons took too long to answer. Try again.' : 'Wikimedia Commons can’t be reached. Check your connection, then try again.');
    });
    const answer = await response.json().catch(() => ({error: {code: 'status-' + response.status}})) as Answer;
    if (!answer.error) return answer;
    if (tried === TRIES) throw new Error(/busy|status-(429|5)|maxlag/.test(answer.error.code ?? '') ? 'Wikimedia Commons is too busy to search right now. Try again in a minute.' : 'Wikimedia Commons could not answer that. Try other words.');
    await timers.setTimeout(tried * 1500, undefined, {signal});
  }
}

const nameOf = (title = ''): string => title.replace(/^File:/, '').replace(/\.\w+$/, '').replaceAll('_', ' ');

function read(page: Page): (FoundPicture & {credit: string; address: string}) | undefined {
  const info = page.imageinfo?.[0];
  const [thumb, link] = [onWikimedia(info?.thumburl), onWikimedia(info?.descriptionurl)];
  if (!page.pageid || !info?.width || !info.height || !thumb || !link) return undefined;
  const [by, license] = ['Artist', 'LicenseShortName'].map((key) => plain(info.extmetadata?.[key]?.value).slice(0, 120));
  const name = nameOf(page.title);
  return {
    id: page.pageid, name, by: by || 'unknown author', license: license || 'see its page', thumb: thumb.href, ratio: Math.round((info.width / info.height) * 10000) / 10000,
    credit: `“${name}” by ${by || 'an unknown author'}, ${license ? license + ', ' : ''}${link.hostname}${decodeURI(link.pathname)}`, address: thumb.href,
  };
}

export async function searchPictures(words: string, from: number, signal: AbortSignal): Promise<{found: FoundPicture[]; more?: number}> {
  const asked = words.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!asked) throw new Error('Type what to look for.');
  const answer = await ask({generator: 'search', gsrsearch: asked + ' filetype:bitmap', gsrnamespace: '6', gsrlimit: String(PAGE), gsroffset: String(from), iiurlwidth: String(WIDE.tile)}, signal);
  const pages = (answer.query?.pages ?? []).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const found = pages.flatMap((page) => read(page) ?? []).map(({credit: _credit, address: _address, ...picture}) => picture);
  return {found, more: answer.continue?.gsroffset};
}

// One of them into the project, with whom to credit.
export async function takePicture(project: string, id: number, signal: AbortSignal): Promise<PictureFile> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('That is not a picture on Wikimedia Commons.');
  const [page] = (await ask({pageids: String(id), iiurlwidth: String(WIDE.video)}, signal)).query?.pages ?? [];
  const picture = page && read(page);
  if (!picture) throw new Error('That picture is no longer on Wikimedia Commons.');
  const response = await fetch(picture.address, {headers: HEADERS, signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]), redirect: 'error'}).catch(() => null);
  signal.throwIfAborted();
  if (!response?.ok || !response.body) throw new Error('That picture could not be downloaded. Try again, or choose another.');
  return importPicture(project, picture.name + '.jpg', Readable.fromWeb(response.body as ReadableStream), {credit: picture.credit});
}
