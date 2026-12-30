import React from 'react';
import {PixelIcon} from './PixelArt.tsx';
import type {SampleShot} from './WelcomeArtwork.tsx';
import './welcomeTools.css';

const titles: Record<SampleShot, string> = {
  Arrival: 'Pacific Coast', Paddle: 'Paddle out', Swell: 'One more wave', Sunset: 'Golden hour',
};

// A fixed example, independent of the user's installed Skills and graphics engines.
export function Postcard({shot}: {shot: SampleShot}): React.ReactElement {
  return <span className="welcome-postcard" aria-hidden="true">
    <span>{titles[shot]}
      <svg viewBox="0 0 212 18" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round">
        <path d="M4 14Q101 -4 208 10M116 14Q143 9 179 14"/>
      </svg>
    </span>
  </span>;
}

export function SampleSkill({applied, onToggle}: {applied: boolean; onToggle: () => void}): React.ReactElement {
  return <>
    <strong><PixelIcon name="skills"/> Skills</strong>
    <p>Skills give Cue editing instructions you can reuse. This sample adds handwritten titles to all three shots.</p>
    <button type="button" className="welcome-skill" aria-label="Postcard sample Skill" aria-pressed={applied} onClick={onToggle}>
      {applied ? 'Remove Postcard' : 'Try Postcard'}
    </button>
    <small aria-live="polite">{applied ? 'Postcard is on. Jump between shots to see the titles.' :
      'Open Skills to review and add a Skill from GitHub or a local folder.'}</small>
  </>;
}
