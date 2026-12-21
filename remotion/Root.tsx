import React from 'react';
import {Composition} from 'remotion';
import {Vlog, type VlogProps} from './Vlog.tsx';
import {emptyEdit, totalFrames} from '../shared/types.ts';

const defaultProps: VlogProps = {edit: emptyEdit(), urls: {}};

export const Root: React.FC = () => (
  <Composition
    id="Vlog"
    component={Vlog}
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
