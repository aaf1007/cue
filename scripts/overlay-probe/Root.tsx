import React from 'react';
import {Composition} from 'remotion';
import type {VlogProps} from '../../remotion/Vlog.tsx';
import {emptyEdit, totalFrames} from '../../shared/types.ts';
import {EditorCanvas} from '../../src/components/EditorCanvas.tsx';
import {CanvasUIContext, type CanvasUI} from '../../src/components/canvasUI.ts';

type ProbeProps = VlogProps & {select: string};
const noop = () => {};

// The canvas as the editor shows it while paused with the text `select` selected: outline and handles.
const Probe: React.FC<ProbeProps> = ({select, ...props}) => {
  const ui: CanvasUI = {
    active: true, selection: {kind: 'text', id: select}, playing: false, typing: null,
    onSelect: noop, update: noop, endGroup: noop, pause: noop, onType: noop, finishTyping: noop, onGesture: noop, flash: new Set(), overlayFailed: noop, onAudioContext: noop,
  };
  return (
    <CanvasUIContext.Provider value={ui}>
      <EditorCanvas {...props} />
    </CanvasUIContext.Provider>
  );
};

const defaultProps: ProbeProps = {edit: emptyEdit(), urls: {}, select: ''};

export const ProbeRoot: React.FC = () => (
  <Composition
    id="OverlayProbe"
    component={Probe}
    width={1080}
    height={1920}
    fps={30}
    durationInFrames={30}
    defaultProps={defaultProps}
    calculateMetadata={({props}) => ({
      durationInFrames: totalFrames(props.edit),
      fps: props.edit.fps,
      width: props.edit.width,
      height: props.edit.height,
    })}
  />
);
