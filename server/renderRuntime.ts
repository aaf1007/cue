import path from 'node:path';
import {RenderInternals, type ChromeMode} from '@remotion/renderer';
import {cachedBundle} from './bundle.ts';
import {DesktopResourceError, desktopResource} from './desktopResource.ts';
import {DESKTOP, STUDIO, renderOrigin} from './paths.ts';

export type RenderRuntime = {serveUrl: string; browserExecutable: string; chromeMode: ChromeMode};

export async function renderRuntime(): Promise<RenderRuntime> {
  return process.env.CUE_PREBUILT_TOOLS === '1' || DESKTOP ? {
    serveUrl: path.dirname(desktopResource('render/index.html', 'document')),
    browserExecutable: desktopResource('browser/chrome-headless-shell', 'executable'),
    chromeMode: 'headless-shell',
  } : {
    serveUrl: await cachedBundle(STUDIO),
    browserExecutable: process.env.STUDIO_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    chromeMode: 'chrome-for-testing',
  };
}

function redactMedia(message: string): string {
  const origin = renderOrigin();
  const token = new URL(origin).pathname.slice(1);
  return message.replaceAll(origin, '[Cue media]').replaceAll(token, '[redacted]');
}

// The compositor and browser log failed URLs before rejecting the render.
// Remotion's minimum log level is error. Filter its formatter once in the
// desktop utility process so overlapping exports share the same protection.
if (DESKTOP) {
  const {Log} = RenderInternals;
  const {formatLogs} = Log;
  Log.formatLogs = (level, options, args) => formatLogs(level, options, args).map(part => redactMedia(String(part)));
}

// A Remotion error can carry the media URL inside a proxy URL, stack, cause
// or other metadata. Keep only the message and the frame used to identify a shot.
export function redactRenderError(error: unknown): Error & {frame?: number} {
  const message = error instanceof Error ? error.message : String(error);
  if (!DESKTOP) return error instanceof Error ? error : new Error(message);
  if (error instanceof DesktopResourceError) return new DesktopResourceError(message);
  const safe = new Error(redactMedia(message));
  if (error instanceof Error && 'frame' in error && typeof error.frame === 'number') {
    return Object.assign(safe, {frame: error.frame});
  }
  return safe;
}
