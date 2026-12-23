// A project's cover: the video's first shot in a 9:16 frame, with its title in its own font, as the reel opens.
import React from 'react';
import {lookFor} from '../../remotion/styles.ts';
import {TextLook} from '../../remotion/text.tsx';
import type {ProjectSummary} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import {IconFilm} from './homeIcons.tsx';
import {clock} from './projectList.ts';
import {SourcePoster} from './TimelineMedia.tsx';

// A thumbnail drawn again keeps its path: its revision makes the browser fetch the new one.
export const coverUrl = (p: ProjectSummary, cover: string): string =>
  mediaUrl(p.name, cover) + (p.coverRevision ? `?v=${encodeURIComponent(p.coverRevision)}` : '');

export const ProjectCover: React.FC<{p: ProjectSummary; width: number}> = ({p, width}) => {
  const bare = !p.cover && !p.coverFrame;
  const title = p.clips ? p.coverTitle : null; // with nothing on the timeline it is the one every project starts with
  return (
    <div className={`pp-cover ${bare ? 'bare' : ''}`} style={{width, height: Math.round(width * 16 / 9), backgroundImage: p.cover ? `url("${coverUrl(p, p.cover)}")` : undefined}}>
      {p.coverFrame && <SourcePoster project={p.name} {...p.coverFrame}/>}
      {bare && !title ? <IconFilm size={20}/> : null}
      {title ? (
        // Drawn at the video's 1080 px and shrunk, as frame 0 shows it (the sub hasn't typed on yet).
        <div className="pp-frame" style={{transform: `scale(${width / 1080})`}}>
          <TextLook item={title} look={lookFor(p.style ?? undefined)} anim={{fade: 1, typed: {chars: 0, cursor: false}}} />
        </div>
      ) : null}
      {p.seconds ? <span className="pp-len">{clock(p.seconds)}</span> : null}
    </div>
  );
};
