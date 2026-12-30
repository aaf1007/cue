import React from 'react';
import {IconChat, IconPen, IconScissors, IconSkills} from '../components/icons.tsx';
import type {SampleShot} from './WelcomeArtwork.tsx';
import './welcomeTools.css';

const tools = [
  {name: 'Skills', Icon: IconSkills}, {name: 'Direct', Icon: IconChat},
  {name: 'Trim', Icon: IconScissors}, {name: 'Draw', Icon: IconPen},
] as const;
export type PracticeTool = typeof tools[number]['name'];

export function ToolPicker({tool, onSelect}: {tool: PracticeTool; onSelect: (tool: PracticeTool) => void}): React.ReactElement {
  return <div role="group" aria-label="Practice tools" className="welcome-picker">
    {tools.map(({name, Icon}) => <button key={name} data-tool={name} aria-pressed={name === tool}
      onClick={() => onSelect(name)}>
      <Icon size={22} weight={name === 'Draw' ? 'fill' : undefined}/>{name}
    </button>)}
  </div>;
}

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
    <p>Skills give Cue reusable editing instructions. This sample adds a handwritten title to each shot.</p>
    <button type="button" className="welcome-skill" aria-label="Postcard sample Skill" aria-pressed={applied} onClick={onToggle}>
      {applied ? 'Remove Postcard' : 'Try Postcard'}
    </button>
    <small aria-live="polite">{applied ? 'In your own edit, pick a Skill or let Auto match one to your message.' :
      'Open Skills to review and add a Skill from GitHub or a local folder.'}</small>
  </>;
}

export function SampleDirection({wave, zoomed, onToggle}: {
  wave: boolean; zoomed: boolean; onToggle: () => void;
}): React.ReactElement {
  return <>
    <p>Tell Cue what to change in plain words. Try this example without sending a message.</p>
    <button type="button" className="welcome-direct" onClick={onToggle}>
      {zoomed ? 'Undo zoom' : wave ? '“Zoom in on the wave”' : '“Zoom in on the sun”'}
    </button>
    <small>Quick draft makes a rough cut. Direct with me asks one question at a time.</small>
  </>;
}

export function SampleTrim({shot, seconds, onTrim}: {
  shot: SampleShot; seconds: number; onTrim: (seconds: number) => void;
}): React.ReactElement {
  return <>
    <p>Pick a shot below the player. Drag the slider to change how long it lasts.</p>
    <label className="welcome-trim">
      <span>{shot}</span><output>{seconds}s</output>
      <input type="range" min={.5} max={2} step={.25} value={seconds} aria-label={shot + ' duration'}
        aria-valuetext={seconds + (seconds === 1 ? ' second' : ' seconds')}
        style={{'--at': (seconds - .5) / 1.5} as React.CSSProperties}
        onChange={event => onTrim(event.currentTarget.valueAsNumber)}/>
    </label>
    <small>In the editor, open Show tracks and drag the edge of a clip to trim it.</small>
  </>;
}
