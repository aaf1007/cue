// What the editor's Player shows: the Vlog composition with the text and blur box overlays on top. Root.tsx
// registers Vlog alone and nothing under remotion/ imports from src/, so outlines and handles can
// never reach a render. Editor state (selection, typing, playback) comes from CanvasUIContext, a
// context around the Player, so changing the selection re-renders the overlay but not the video.
import React, {useContext, useEffect} from 'react';
import {AbsoluteFill, Internals} from 'remotion';
import {Vlog, type VlogProps} from '../../remotion/Vlog.tsx';
import {CanvasUIContext, useCanvasUI} from './canvasUI.ts';
import {MaskOverlay} from './MaskOverlay.tsx';
import {TextOverlay} from './TextOverlay.tsx';

// Keeps the video playing if the overlay throws, and tells the editor, which then ends any typing and
// stops offering it (the typing box lives in the overlay).
class OverlayBoundary extends React.Component<{children: React.ReactNode}, {failed: boolean}> {
  static contextType = CanvasUIContext;
  declare context: React.ContextType<typeof CanvasUIContext>;
  state = {failed: false};
  static getDerivedStateFromError() {
    return {failed: true};
  }
  componentDidCatch(e: unknown) {
    console.error('text overlay failed', e);
    this.context.overlayFailed();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// Hands the editor the Player's audio context (a Remotion internal of the pinned 4.0.548), so a play can wait until
// it runs: see EditView's togglePlay.
const AudioContextReporter: React.FC = () => {
  const shared = useContext(Internals.SharedAudioContext);
  const {onAudioContext} = useCanvasUI();
  const ac = shared?.audioContext ?? null;
  useEffect(() => {
    onAudioContext(ac);
    return () => onAudioContext(null);
  }, [ac, onAudioContext]);
  return null;
};

// The Player lets the overlay reach past the frame (overflowVisible), so outlines and handles of a text
// off the edge still show and can be grabbed. The video and its texts are clipped to the frame, as the
// render cuts them.
export const EditorCanvas: React.FC<VlogProps> = (props) => (
  <AbsoluteFill>
    <AbsoluteFill style={{overflow: 'hidden'}}>
      <Vlog {...props} />
    </AbsoluteFill>
    <OverlayBoundary>
      <TextOverlay edit={props.edit} />
      <MaskOverlay edit={props.edit} />
    </OverlayBoundary>
    <AudioContextReporter />
  </AbsoluteFill>
);
