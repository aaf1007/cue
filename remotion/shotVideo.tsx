// The preview's video clock can run ahead of the playhead. Hold the last
// in-range picture over the video so its audio can continue until the cut.
// Exports already request each frame by number.
import React, {useEffect, useRef} from 'react';
import {OffthreadVideo, getRemotionEnvironment, useCurrentFrame} from 'remotion';

export type Ending = {
  frames: number; // the shot's length in output frames
  last: number; // seconds into the recording of its last picture
  step: number; // seconds of the recording one output frame moves on, at least one of its own frames
  still?: boolean; // the video is sent to its exact frame, so it shows itself
};

const READY = 8; // output frames before the cut that the canvas mounts, more than a video gets ahead
const HELD = 4; // how many of the last pictures are copied, so the page can be busy for the others
const LATE = 4; // ms: a first copy later than this could land over the next picture, a step back. The last one always goes on

const LastPicture: React.FC<{ending: Ending; style: React.CSSProperties}> = ({ending, style}) => {
  const canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef(ending);
  now.current = ending;
  useEffect(() => {
    const picture = canvas.current!;
    const video = picture.previousElementSibling;
    if (!(video instanceof HTMLVideoElement) || !video.requestVideoFrameCallback || typeof VideoFrame === 'undefined') return;
    const context = picture.getContext('2d');
    if (!context) return;
    // A blurred or blended copy doesn't cover the video under it, so that one is hidden meanwhile.
    const {filter, mixBlendMode} = getComputedStyle(picture);
    const seeThrough = filter !== 'none' || mixBlendMode !== 'normal';
    let request = 0;
    let covered = false;
    const cover = (on: boolean): void => {
      covered = on;
      if (seeThrough) video.style.visibility = on ? 'hidden' : '';
    };
    const presented = (_: number, {expectedDisplayTime}: VideoFrameCallbackMetadata): void => {
      request = video.requestVideoFrameCallback(presented);
      const {last, step, still} = now.current;
      // A seek can replace the decoded picture between scheduling this callback
      // and reading it. Use the frame's own time and wait for the next one if lost.
      let frame: VideoFrame;
      try {
        frame = new VideoFrame(video);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'InvalidStateError') return;
        throw error;
      }
      try {
        const left = (last - frame.timestamp / 1e6) / step;
        if (left < 0) return;
        if (still || left > HELD - 0.5) {
          context.clearRect(0, 0, picture.width, picture.height);
          cover(false);
          return;
        }
        if (!covered && left >= 1 && performance.now() >= expectedDisplayTime + LATE) return;
        if (picture.width !== frame.displayWidth) picture.width = frame.displayWidth;
        if (picture.height !== frame.displayHeight) picture.height = frame.displayHeight;
        context.drawImage(frame, 0, 0, picture.width, picture.height);
        cover(true);
      } finally {
        frame.close();
      }
    };
    request = video.requestVideoFrameCallback(presented);
    return () => {
      video.cancelVideoFrameCallback(request);
      cover(false);
    };
  }, []);
  return <canvas ref={canvas} style={{...style, position: 'absolute', inset: 0, pointerEvents: 'none'}} />;
};

export const ShotVideo: React.FC<React.ComponentProps<typeof OffthreadVideo> & {ending: Ending; style: React.CSSProperties}> = ({ending, ...video}) => {
  const near = useCurrentFrame() >= ending.frames - READY;
  return (
    <>
      <OffthreadVideo {...video} />
      {near && !getRemotionEnvironment().isRendering ? <LastPicture key={video.src} ending={ending} style={video.style} /> : null}
    </>
  );
};
