// One finished MP4 for a phone on the same network. It gets a server of its own, which has that file and nothing else, at an
// address that can't be guessed, and stops when it is told to, after an hour, or with Studio. Studio's own server stays on
// this Mac only.
import {randomBytes, timingSafeEqual} from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import {networkInterfaces} from 'node:os';
import path from 'node:path';
import express from 'express';
import {exportName, type Share} from '../shared/exports.ts';
import {assertShareableExport} from './exports.ts';
import {macTool, type MacTool} from './macTool.ts';
import {DESKTOP, mediaOwner, projectPath} from './paths.ts';
import {onProtectionChange} from './sourcePrivacy.ts';

const LASTS = 60 * 60 * 1000;
export const QR: MacTool = {
  name: 'draw-qr',
  needs: 'macOS 14 or later',
  source: process.env.CUE_PREBUILT_TOOLS === '1' ? '' : `
import CoreImage
import Foundation

@main struct Main {
  static func main() {
    let filter = CIFilter(name: "CIQRCodeGenerator")!
    filter.setValue(Data(CommandLine.arguments[1].utf8), forKey: "inputMessage")
    filter.setValue("M", forKey: "inputCorrectionLevel")
    let image = filter.outputImage!
    let (w, h) = (Int(image.extent.width), Int(image.extent.height))
    var dots = [UInt8](repeating: 0, count: w * h * 4)
    CIContext().render(image, toBitmap: &dots, rowBytes: w * 4, bounds: image.extent, format: .RGBA8, colorSpace: CGColorSpace(name: CGColorSpace.sRGB))
    for y in 0..<h { print((0..<w).map { dots[(y * w + $0) * 4] < 128 ? "1" : "0" }.joined()) }
  }
}
`,
};

const isPrivate = (address: string): boolean => /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)|^(::1$|fe[89ab]|f[cd])/i.test(address.replace(/^::ffff:/i, ''));
// This Mac on its own network: Wi-Fi or a cable before anything else, a VPN last.
export function lanAddress(all = networkInterfaces()): string | undefined {
  const found = Object.entries(all).flatMap(([name, list]) => (list ?? []).filter(({family, internal, address}) => family === 'IPv4' && !internal && isPrivate(address) && !address.startsWith('169.254.')).map(({address}) => ({name, address})));
  return (found.find(({name}) => name.startsWith('en')) ?? found[0])?.address;
}

const escaped = (words: string): string => words.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (name: string): string => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escaped(name)}</title>
<style>:root{color-scheme:dark}body{margin:0;min-height:100svh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:20px;box-sizing:border-box;background:#18181b;color:#fafafa;font:16px/1.45 -apple-system,system-ui,sans-serif;text-align:center}
video{max-width:100%;max-height:68svh;border-radius:14px;background:#000}a{display:block;padding:14px 28px;border-radius:12px;background:#fafafa;color:#18181b;font-weight:600;text-decoration:none}p{margin:0;max-width:34ch;color:#a1a1aa;font-size:14px;overflow-wrap:anywhere}</style>
<video src="video.mp4" controls playsinline preload="metadata"></video><a href="video.mp4?save" download="${escaped(name)}">Save the video</a><p>On an iPhone it goes to Downloads in Files. Open it there, then Share, Save Video puts it in Photos.</p></html>`;

type Open = {share: Share; server: http.Server; timer: NodeJS.Timeout; unsubscribe?: () => void};
let open: Open | null = null;

export const currentShare = (): Share | null => open?.share ?? null;
export function stopShare(): void {
  if (!open) return;
  const {server, timer} = open;
  open.unsubscribe?.();
  open = null;
  clearTimeout(timer);
  server.close();
  server.closeAllConnections();
}

// host: where it listens, for the checks. lasts: ms.
export async function startShare(project: string, file: string, {host = lanAddress(), lasts = LASTS}: {host?: string; lasts?: number} = {}): Promise<Share> {
  const owner = DESKTOP ? mediaOwner(project) : undefined;
  await assertShareableExport(project, file);
  if (!host) throw new Error('This Mac is not on a network. Join the Wi-Fi your phone is on, then try again.');
  const token = randomBytes(18).toString('base64url');
  const name = exportName(file);
  const folder = path.dirname(await fs.realpath(projectPath(project, file)));
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const asked = Buffer.from(req.path.split('/')[1] ?? '');
    const known = Buffer.from(token);
    if (!isPrivate(req.socket.remoteAddress ?? '') || (req.method !== 'GET' && req.method !== 'HEAD') || asked.length !== known.length || !timingSafeEqual(asked, known)) return void res.status(404).end();
    res.set({'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff'});
    next();
  });
  app.get(`/${token}/`, (req, res) => {
    if (!req.path.endsWith('/')) return res.redirect(`/${token}/`); // its links are beside it
    res.set('Content-Security-Policy', "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'").type('html').send(page(name));
  });
  app.get(`/${token}/video.mp4`, async (req, res) => {
    try {
      await assertShareableExport(project, file);
    } catch {
      res.status(404).end();
      if (open?.server === server) stopShare();
      return;
    }
    if ('save' in req.query) res.attachment(name);
    res.sendFile(name, {root: folder, dotfiles: 'deny'}, (error) => {
      if (error && !res.headersSent) res.status(404).end();
    });
  });
  app.use((_req, res) => void res.status(404).end());
  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, host, resolve));
  const url = `http://${host}:${(server.address() as AddressInfo).port}/${token}/`;
  const qr = await macTool(QR, [url], {timeout: 30_000}).then((dots) => dots.trim().split('\n'), () => undefined); // without it, the link does
  try {
    await assertShareableExport(project, file);
  } catch (error) {
    server.close();
    server.closeAllConnections();
    throw error;
  }
  stopShare();
  // Even a range request authorized before a sibling save can still be streaming.
  const unsubscribe = owner ? onProtectionChange(changed => {
    if (changed === owner && open?.server === server) stopShare();
  }) : undefined;
  open = {share: {project, file, url, ...(qr ? {qr} : {}), until: Date.now() + lasts}, server,
    unsubscribe, timer: setTimeout(() => open?.server === server && stopShare(), lasts)};
  open.timer.unref();
  return open.share;
}
