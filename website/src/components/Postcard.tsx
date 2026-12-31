import React, {useState} from 'react';
import {shots, type ShotName} from '../project.ts';
import {PixelCamera, PixelIcon} from './PixelArt.tsx';

// The tour in Cue uses these same titles for the three surf shots.
const titles: Record<ShotName, string> = {
  Arrival: 'Pacific Coast', Paddle: 'Paddle out', Swell: 'One more wave',
};

export function Postcard(): React.ReactElement {
  const [shot, setShot] = useState<typeof shots[number]>(shots[0]);
  const [applied, setApplied] = useState(true);

  return <>
    <div className="postcard-print">
      <div className="postcard-photo" role="status" aria-atomic="true">
        <img src={shot.src} alt={shot.description} width="344" height="608" loading="lazy" />
        {applied && <span className="postcard-title" key={shot.name}>{titles[shot.name]}
          <svg aria-hidden="true" viewBox="0 0 212 18" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round">
            <path d="M4 14Q101 -4 208 10M116 14Q143 9 179 14" />
          </svg>
        </span>}
      </div>
      <span className="postcard-stamp" aria-hidden="true"><PixelCamera /></span>
    </div>
    <div className="postcard-shots" role="group" aria-label="Preview a shot">
      {shots.map(item => <button type="button" key={item.name} aria-label={item.name} aria-pressed={shot === item}
        onClick={() => setShot(item)}>
        <img src={item.src} alt="" width="344" height="608" loading="lazy" />
        <span>{item.name}</span>
      </button>)}
    </div>
    <button type="button" role="switch" aria-label="Postcard Skill" aria-checked={applied}
      className="postcard-switch" onClick={() => setApplied(!applied)}>
      <PixelIcon name="skills" />Postcard<span aria-hidden="true" />
    </button>
  </>;
}
