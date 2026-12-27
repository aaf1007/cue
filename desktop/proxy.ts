import http from 'node:http';
import {Readable} from 'node:stream';
import type {ReadableStream} from 'node:stream/web';
import {pipeline} from 'node:stream/promises';
import {isExportName} from '../shared/exports.ts';

export const editorURL = 'cue://app/';
export type Backend = {port: number; token: string};

export function isExportURL(url: string): boolean {
  const match = /^cue:\/\/app\/media\/[a-zA-Z0-9][\w.-]*\/out\/([^/?#]+)$/.exec(url);
  if (!match) return false;
  try {
    return isExportName(decodeURIComponent(match[1]));
  } catch {
    return false;
  }
}

// Chromium can stream cue: video in a media element but can't navigate directly to the movie.
function player(source: string): Response {
  if (!isExportURL(source)) return new Response(null, {status: 403});
  const src = new URL(source).pathname.replaceAll('&', '&amp;');
  return new Response(`<!doctype html><title>Cue</title>
    <style>body{margin:0;background:black}video{display:block;width:100%;height:100vh}</style>
    <video controls autoplay playsinline src="${src}"></video>`, {headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  }});
}

const requestHeaders = ['content-type', 'range', 'if-range', 'x-base-hash'];
const responseHeaders = [
  'accept-ranges', 'cache-control', 'content-disposition', 'content-length', 'content-range',
  'content-security-policy', 'content-type', 'etag', 'last-modified', 'referrer-policy', 'x-content-type-options',
];

// Use a fixed socket destination, never a target URL supplied by a page. Node streams keep imports,
// media seeks and live events out of both the Chromium cache and whole-file buffers in main.
export function proxyRequest(request: Request & {initiatorOrigin?: string}, backend: Backend): Promise<Response> {
  const {url, method, initiatorOrigin} = request;
  const origin = request.headers.get('origin');
  const target = new URL(url);
  if (!url.startsWith(editorURL) || target.pathname.startsWith('//') ||
      (initiatorOrigin !== undefined && initiatorOrigin !== 'cue://app') ||
      (origin !== null && origin !== 'cue://app') ||
      !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    return Promise.resolve(new Response(null, {status: 403}));
  }
  if (target.pathname === '/play' && method === 'GET') return Promise.resolve(player(target.searchParams.get('src') ?? ''));

  const headers: http.OutgoingHttpHeaders = {authorization: 'Bearer ' + backend.token};
  for (const name of requestHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  return new Promise<Response>(resolve => {
    const fail = (): void => resolve(new Response(null, {status: 502}));
    const upstream = http.request({
      host: '127.0.0.1', port: backend.port, path: target.pathname + target.search,
      method, headers, signal: request.signal,
    }, response => {
      const status = response.statusCode ?? 502;
      if (status >= 300 && status < 400) {
        response.destroy();
        fail();
        return;
      }

      const result = new Headers();
      for (const name of responseHeaders) {
        const value = response.headers[name];
        if (typeof value === 'string') result.set(name, value);
      }
      const empty = method === 'HEAD' || status === 204 || status === 205;
      if (empty) response.resume();
      resolve(new Response(empty ? null : Readable.toWeb(response) as BodyInit, {status, headers: result}));
    });
    upstream.on('error', fail);
    if (!request.body) return void upstream.end();
    void pipeline(Readable.fromWeb(request.body as ReadableStream<Uint8Array>), upstream).catch(fail);
  });
}
