import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {checkBuildInput, DesktopBuildError} from './desktopBuild.ts';

export type SamplePhotos = Record<'Arrival' | 'Paddle' | 'Swell', string>;

// Same two public examples and portrait crop as Cue's site. Decode only known bytes, in the
// temporary build directory. The app needs neither the originals nor a network connection.
export async function samplePhotos(root: string, work: string,
  download: (url: string) => Promise<Response> = url => fetch(url, {signal: AbortSignal.timeout(30000)}),
): Promise<SamplePhotos> {
  const sources = {
    'Cue-edit.mp4': '7102c61801fc7987ef5396d7de44bd55593030e77f7e18e20e12de9ada363842',
    'agent-light.png': '84c08cf0069fbbf2d11ddfa2bacdc27b57be937f1a5894ede91e4bae2ab74f0d',
  };
  for (const [name, digest] of Object.entries(sources)) {
    const response = await download('https://github.com/aaf1007/cue/releases/download/pr-assets/' + name);
    if (!response.ok) throw new DesktopBuildError('Cannot fetch Cue sample ' + name + ' (' + response.status + ')');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== digest) {
      throw new DesktopBuildError('Unexpected contents in Cue sample ' + name);
    }
    writeFileSync(path.join(work, name), bytes, {flag: 'wx'});
  }

  const ffmpeg = checkBuildInput(root, 'node_modules/@seankit/ffmpeg-darwin-arm64/bin/ffmpeg');
  function photo(name: keyof typeof sources, at?: string): string {
    const bytes = execFileSync(ffmpeg, ['-nostdin', '-v', 'error', ...(at ? ['-ss', at] : []),
      '-i', path.join(work, name), '-frames:v', '1', '-vf', 'crop=344:608:492:122:exact=1',
      '-c:v', 'libwebp', '-quality', '94', '-f', 'image2pipe', '-']);
    if (!bytes.length) throw new DesktopBuildError('No frame in Cue sample ' + name);
    return 'data:image/webp;base64,' + bytes.toString('base64');
  }
  return {Arrival: photo('Cue-edit.mp4', '0.4'), Paddle: photo('Cue-edit.mp4', '1.5'), Swell: photo('agent-light.png')};
}
