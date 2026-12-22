import React, {useMemo} from 'react';
import {Player, type PlayerRef} from '@remotion/player';
import {Vlog} from '../../remotion/Vlog.tsx';
import {totalFrames, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import {SoundtrackAlert} from './SoundtrackPanel.tsx';

type Props = {
  project: string;
  edit: EditDoc;
  media: MediaInfo[];
  start: number;
  player: React.Ref<PlayerRef>;
};

// Both comparison dialogs use the export composition with preview-quality media.
// The editor's selection, playhead and undo stack stay untouched while reviewing.
export function CutPlayer({project, edit, media, start, player}: Props): React.ReactElement {
  const input = useMemo(() => {
    const proxies = new Map(media.map(m => [m.src, m.proxy]));
    const urls = Object.fromEntries(edit.clips.map(c => [c.src, mediaUrl(project, proxies.get(c.src) || c.src)]));
    if (edit.soundtrack) urls[edit.soundtrack.src] = mediaUrl(project, edit.soundtrack.src);
    return {edit, urls};
  }, [edit, media, project]);
  if (!edit.clips.length) return <span>Empty sequence</span>;
  const duration = totalFrames(edit);
  return (
    <>
      <Player ref={player} component={Vlog} inputProps={input} durationInFrames={duration}
        initialFrame={Math.max(0, Math.min(start, duration - 1))}
        compositionWidth={edit.width} compositionHeight={edit.height} fps={edit.fps} controls
        style={{height: '100%', maxWidth: '100%', aspectRatio: edit.width + '/' + edit.height}}
        errorFallback={({error}) => <div className="msg error">{error.message}</div>}
        acknowledgeRemotionLicense />
      <SoundtrackAlert project={project} edit={edit} />
    </>
  );
}
