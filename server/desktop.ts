import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {readFile, realpath} from 'node:fs/promises';
import type {Server} from 'node:http';
import path from 'node:path';
import express, {type Express} from 'express';
import {isRendering, type RenderStatus} from '../shared/types.ts';
import {HOST, STUDIO, VIDEOS, setDesktopMediaOrigin} from './paths.ts';

function matches(input: string, expected: string): boolean {
  const received = Buffer.from(input);
  const known = Buffer.from(expected);
  return received.length === known.length && timingSafeEqual(received, known);
}

function mediaRequest(route: string): boolean {
  if (/^\/api\/sounds\/[\w-]+\.flac$/.test(route)) return true;
  if (!/^\/media\/[a-z0-9][\w.-]*\/.+\.(?:mp4|mov|m4v|mkv|webm|wav|mp3|m4a|flac|png|jpe?g)$/i.test(route)) return false;
  try {
    return route.slice(1).split('/').every(part => !/^$|^\.|[\/\\\x00-\x1f]/.test(decodeURIComponent(part)));
  } catch {
    return false;
  }
}

// Reject links even within a project: a link named clip.mp4 could point at edit.json.
export async function desktopMediaAllowed(file: string): Promise<boolean> {
  const [root, actual] = await Promise.all([realpath(VIDEOS), realpath(file)]);
  return path.relative(root, actual).normalize() === path.relative(VIDEOS, file).normalize();
}

// Export progress is per job, even across project switches. Only count changes need to leave the server.
const exporting = new Set<string>();
export function reportDesktopExport(status: RenderStatus): void {
  const before = exporting.size;
  if (isRendering(status)) exporting.add(status.id);
  else exporting.delete(status.id);
  if (before !== exporting.size) process.parentPort.postMessage({activeExports: exporting.size});
}

// Authenticate before installing any parser, static directory or API. The two capabilities are
// generated here, never placed in the environment, command line or renderer session.
export function desktopHost(app: Express): (server: Server) => void {
  if (!process.parentPort) throw new Error('Cue Desktop requires its utility process.');
  const token = randomBytes(32).toString('hex');
  const prefix = '/' + randomBytes(32).toString('hex');
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const deny = (): void => { res.status(403).end(); };
    if (req.headers.host !== HOST + ':' + req.socket.localPort || !req.url.startsWith('/')) return deny();
    res.set({'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"});

    const origin = req.headers.origin;
    if (matches(req.headers.authorization ?? '', 'Bearer ' + token)) {
      if (origin !== undefined) return deny();
      delete req.headers.authorization;
    } else {
      if (!['GET', 'HEAD'].includes(req.method) || !matches(req.path.slice(0, prefix.length), prefix) ||
        !mediaRequest(req.path.slice(prefix.length))) return deny();
      if (origin) {
        if (!/^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(origin)) return deny();
        res.set('Access-Control-Allow-Origin', origin);
      }
      res.locals.render = true;
      req.originalUrl = req.url = req.url.slice(prefix.length);
    }
    if (req.path.toLowerCase().startsWith('/media/') && !mediaRequest(req.path)) return deny();
    next();
  });

  return server => {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No desktop listener.');
    setDesktopMediaOrigin(`http://${HOST}:${address.port}${prefix}`);
    process.parentPort.postMessage({port: address.port, token});
  };
}

export async function serveDesktopUI(app: Express): Promise<void> {
  const ui = path.join(STUDIO, 'ui');
  const page = (await readFile(path.join(ui, 'index.html'), 'utf8')).replace('<title>Studio</title>', '<title>Cue</title>');
  const html = process.platform === 'darwin' ? page.replace('<html', '<html data-desktop="mac"') : page;
  // Allow the bundled first-paint theme script by digest, without allowing arbitrary inline scripts.
  const hashes = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g),
    ([, script]) => "'sha256-" + createHash('sha256').update(script).digest('base64') + "'");
  const policy = [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    "script-src 'self' " + hashes.join(' '), "style-src 'self' 'unsafe-inline'",
    "connect-src 'self' blob:", "font-src 'self' data:", "media-src 'self' blob: data:",
    "img-src 'self' data: blob: https://upload.wikimedia.org", "worker-src 'self' blob:",
  ].join('; ');
  app.get(['/', '/index.html'], (_req, res) => {
    res.set({'Content-Security-Policy': policy, 'Cache-Control': 'no-store'}).type('html').send(html);
  });
  app.use('/assets', express.static(path.join(ui, 'assets'), {index: false, redirect: false}));
  app.use((_req, res) => { res.status(404).end(); });
}
