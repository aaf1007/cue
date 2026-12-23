import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Player, type PlayerRef} from '@remotion/player';
import {totalFrames, type EditDoc, type MediaInfo, type StyleName} from '../shared/types.ts';
import {api, mediaUrl} from './api.ts';
import {EditorCanvas} from './components/EditorCanvas.tsx';

// Test page: the editor's player at 100% (1080x1920) on one frame, with the app's CSS loaded and the
// same component the editor shows (EditorCanvas: Vlog plus the text overlay, which draws nothing here),
// so scripts/preview-check.mjs and check-transition-render.mjs can compare it pixel by pixel with renderStill.
// /__test/preview?project=<name>&frame=<n>[&style=<look>], then __previewSeek(n) for another frame of it.
const params = new URLSearchParams(location.search);
const raf = () => new Promise((r) => requestAnimationFrame(() => r(null)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Every video on the page shows the picture it was sent to.
async function videosSettled() {
  const waiting = () => [...document.querySelectorAll('video')].some((video) => video.seeking || video.readyState < 2);
  for (let i = 0; i < 400 && waiting(); i++) await sleep(20);
  await raf();
  await raf();
}

async function fontsSettled() {
  await document.fonts.ready;
  let size = -1;
  for (let i = 0; i < 40 && size !== document.fonts.size; i++) {
    size = document.fonts.size;
    await sleep(150);
    await document.fonts.ready;
  }
}

export const PreviewTest: React.FC = () => {
  const project = params.get('project') ?? '';
  const frame = Number(params.get('frame') ?? 0);
  const style = params.get('style') as StyleName | null;
  const [data, setData] = useState<{edit: EditDoc; media: MediaInfo[]} | null>(null);
  const [error, setError] = useState<string | null>(null);
  const player = useRef<PlayerRef>(null);

  useEffect(() => {
    api.project(project).then(
      (d) => setData({edit: style ? {...d.edit, style} : d.edit, media: d.media}),
      (e) => setError(String(e.message || e)),
    );
  }, [project, style]);

  const urls = useMemo(() => {
    const u: Record<string, string> = {};
    for (const c of data?.edit.clips ?? []) {
      const m = data?.media.find((x) => x.src === c.src);
      u[c.src] = mediaUrl(project, m?.proxy || c.src);
    }
    return u;
  }, [data, project]);

  useEffect(() => {
    if (!data) return;
    (async () => {
      await fontsSettled();
      await raf();
      await raf();
      await sleep(400);
      await videosSettled();
      const page = window as unknown as {__previewReady: boolean; __previewSeek: (frame: number) => Promise<void>};
      page.__previewSeek = async (at) => {
        player.current!.seekTo(at);
        await raf();
        await raf();
        await sleep(30);
        await videosSettled();
      };
      page.__previewReady = true;
    })();
  }, [data]);

  if (error) return <div id="preview-error">{error}</div>;
  if (!data) return null;
  const {edit} = data;
  return (
    <div className="preview-test" style={{width: edit.width, height: edit.height}}>
      <Player
        ref={player}
        component={EditorCanvas}
        inputProps={{edit, urls, paused: true}}
        durationInFrames={totalFrames(edit)}
        compositionWidth={edit.width}
        compositionHeight={edit.height}
        fps={edit.fps}
        initialFrame={frame}
        controls={false}
        clickToPlay={false}
        doubleClickToFullscreen={false}
        spaceKeyToPlayOrPause={false}
        overflowVisible
        acknowledgeRemotionLicense
        style={{width: edit.width, height: edit.height}}
      />
    </div>
  );
};
