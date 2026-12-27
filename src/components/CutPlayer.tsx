import React, {useMemo} from 'react';
import {Player, type PlayerRef} from '@remotion/player';
import {Vlog} from '../../remotion/Vlog.tsx';
import {hasContent, totalFrames, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {cutUrls} from '../api.ts';
import {SoundAlert} from './SoundtrackPanel.tsx';

type Props = {
  project: string;
  edit: EditDoc;
  media: MediaInfo[];
  start: number;
  player: React.Ref<PlayerRef>;
  loopRange?: {inFrame: number; outFrame: number};
  spaceKeyToPlayOrPause?: boolean; // when true, the player focuses its Play button on mount and on play or pause
};

// Both comparison dialogs use the export composition with preview-quality media.
// The editor's selection, playhead and undo stack stay untouched while reviewing.
export function CutPlayer({project, edit, media, start, player, loopRange, spaceKeyToPlayOrPause = true}: Props): React.ReactElement {
  const input = useMemo(() => ({edit, urls: cutUrls(project, edit, media)}), [edit, media, project]);
  if (!hasContent(edit)) return <span>Empty sequence</span>;
  const duration = totalFrames(edit);
  const preview = (
    <Player ref={player} component={Vlog} inputProps={input} durationInFrames={duration}
      loop={!!loopRange} inFrame={loopRange?.inFrame} outFrame={loopRange?.outFrame}
      spaceKeyToPlayOrPause={spaceKeyToPlayOrPause}
      initialFrame={Math.max(0, Math.min(start, duration - 1))}
      compositionWidth={edit.width} compositionHeight={edit.height} fps={edit.fps} controls
      style={{width: '100%', height: '100%'}}
      errorFallback={({error}) => <div className="msg error">{error.message}</div>}
      numberOfSharedAudioTags={0}
      acknowledgeRemotionLicense />
  );
  return (
    <>
      {preview}
      <div className="player-notices"><SoundAlert project={project} edit={edit} /></div>
    </>
  );
}
