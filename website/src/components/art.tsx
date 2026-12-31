import React from 'react';
import type {IconName} from './ControlIcons.tsx';
import {cueMark} from '../cueMark.ts';
import {PixelCamera} from './PixelArt.tsx';

export function Icon({name}: {name: IconName}): React.ReactElement {
  return <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
    <use href={'#control-' + name} />
  </svg>;
}

export function Wordmark(): React.ReactElement {
  return <a className="brand inline-flex items-center gap-[7px] font-[690] tracking-[-.071em]" href="#top" aria-label="Cue home">
    <svg viewBox="0 0 28 28" width="34" height="34" aria-hidden="true" fill="currentColor"><path d={cueMark} /></svg>
    Cue
  </a>;
}

export function Underline(): React.ReactElement {
  return <svg className="marker pointer-events-none absolute top-[92%] -left-[3%] w-[103%] -rotate-2 text-marker" aria-hidden="true" viewBox="0 0 258 33" fill="currentColor">
    <path d="M2 23C44 10 142-2 212 4c16 1 38 3 43 7 4 4 0 6-4 6C174 9 81 14 8 29c-8 2-10-3-6-6Z"/>
    <path d="M27 30C94 13 164 6 233 13c7 1 13 5 3 5-67-4-146 2-207 15-4 0-5-2-2-3Z"/>
  </svg>;
}

export function Sparkles(): React.ReactElement {
  return <svg aria-hidden="true" className="sparkles" viewBox="0 0 96 76" fill="currentColor">
    <path d="M31 8c4 25 6 29 29 34-23 4-26 7-29 33C27 51 24 46 3 42 23 37 27 34 31 8Z" />
    <path d="M74 0c2 12 5 16 18 18-13 2-16 5-18 19-3-14-5-16-18-19C69 16 72 13 74 0Z" />
  </svg>;
}

export function Folder(): React.ReactElement {
  return <svg viewBox="0 0 104 87" aria-hidden="true">
    <defs>
      <linearGradient id="folder-front" x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#b4ecff"/><stop offset=".07" stopColor="#82d9ff"/><stop offset="1" stopColor="#27a5ef"/>
      </linearGradient>
      <linearGradient id="folder-back" x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#4cc5ff"/><stop offset="1" stopColor="#0469c1"/>
      </linearGradient>
    </defs>
    <path d="M3 16q0-5 5-5h25c6 0 6 6 12 6h50q6 0 6 6v49q0 7-7 7H10q-7 0-7-7Z" fill="url(#folder-back)" stroke="#006cb3"/>
    <rect x="9" y="21" width="86" height="45" rx="3" fill="#dcdee5" stroke="#499bc3"/>
    <rect x="10" y="23" width="84" height="48" rx="2" fill="white"/>
    <path d="M2 32q0-5 5-5h90q5 0 5 5l-1 42q0 6-6 6H9q-6 0-6-6Z" fill="url(#folder-front)" stroke="#0479c7" />
    <path d="M3 33q0-5 5-5h88q5 0 5 5" fill="none" stroke="#c6faff" strokeWidth="2"/>
    <path d="M4 73q0 6 6 6h84q6 0 6-6" fill="none" stroke="#61c7ff"/>
  </svg>;
}

// The folded plane and its print shadow come from the "Hold the wave" shot.
export function Plane(): React.ReactElement {
  return <svg className="w-full overflow-visible" aria-hidden="true" viewBox="0 0 275 177" fill="none">
    <defs>
      <pattern id="fold" x="0" y="0" width="3" height="3" patternUnits="userSpaceOnUse">
        <circle cx="1" cy="1" r=".7" fill="#1b448a"/>
      </pattern>
    </defs>
    <path className="flight" d="M3 158c47 17 131-2 121-41-6-23-54-13-34 13 22 30 82-2 100-44" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="5 7"/>
    <g className="paper">
      <path fill="#b1ccff" d="m188 87 74-81-44 89-18-13Z" />
      <path fill="url(#fold)" d="m167 66 95-60-74 81Z"/>
      <path fill="#1a419b" d="m188 87 3-22 71-59Z"/>
      <path fill="white" d="M140 44 262 6l-71 59Z"/>
      <path fill="#f9fbff" d="M199 73 262 6l-32 91Z"/>
    </g>
  </svg>;
}

export function Daisy(): React.ReactElement {
  return <svg className="daisy" aria-hidden="true" viewBox="-50 -50 100 100">
    {Array.from({length: 12}, (_, i) =>
      <ellipse key={i} rx="8.5" ry="24" cy="-23" fill="#fffdf6" transform={`rotate(${30 * i})`} />)}
    <circle r="18" fill="#ffce1c" />
    <path d="M-7-6v4M5-6v4M-8 5q8 9 16-1" stroke="#28231b" strokeWidth="2.6" strokeLinecap="round" fill="none" />
  </svg>;
}

function Cherry({x, y, scale}: {x: number; y: number; scale: number}): React.ReactElement {
  return <g transform={`translate(${x} ${y}) scale(${scale})`}>
    <path fill="#fff3b8" d="M11 16h4v17h-4z"/>
    <path fill="#ffbbde" d="M8 1h10v1h3v2h2v2h2v4h1v9h-2v3h-3v2h-4v1H9v-1H5v-2H2v-4H0V9h1V6h2V4h2V2h3Z"/>
    {Array.from({length: 42}, (_, i) => {
      const angle = i * 2.4, radius = Math.sqrt(i) * 1.8;
      return <rect key={i} x={Math.round(12 + Math.sin(angle) * radius)} y={Math.round(12 + Math.cos(angle) * radius)}
        width="1" height="1" fill={i % 3 ? '#fff3bf' : '#ee75b1'}/>;
    })}
  </g>;
}

export function Meadow(): React.ReactElement {
  return <div className="meadow" aria-hidden="true">
    <svg viewBox="0 0 320 58" shapeRendering="crispEdges" preserveAspectRatio="none">
      <path fill="#a5eafa" d="M0 15h31v1h18v-1h30v1h16v-2h9v1h38v1h8v-1h81v1h29v-2h6v1h54v43H0z"/>
      <path fill="#fff6ca" d="M-2 24h15v-1h8v-2h3v-2h6v-2h3v-2h11v2h4v4h5v2h8v1h6v3H0zM246 19h7v-2h5v-2h4v-3h5V9h12v2h3v4h7v2h6v2h13v3h-62Z"/>
      <path fill="#a6df3d" d="M0 37h9v-2h10v-1h12v2h13v1h9v2h16v2h5v6h175v-9h8v-3h18v-2h17v-3h13v2h15v26H0z"/>
      {[[8,9,.91],[37,17,.75],[56,24,.64],[248,20,.69],[267,8,.9],[299,3,1.1]].map(([x,y,scale]) =>
        <Cherry key={x} x={x} y={y} scale={scale} />)}
      <path fill="#c5f746" d="M0 40h25v1h10v1h26v-2h15v-2h16v-1h14v-1h19v-1h18v-1h39v1h24v1h17v2h14v1h16v1h18v-1h16v-1h20v-1h13v21H0z"/>
      <path fill="#9bce24" d="M143 36h35v1h-35z"/>
      {Array.from({length: 54}, (_, i) =>
        <path key={i} transform={`translate(${i * 43 % 320} ${44 + (i * 23 % 14)})`}
          fill={i % 4 ? '#a4d82a' : '#fffbed'} d={i % 4 ? 'M0 0h1v1h2v1H1V1H0Z' : 'M1 0h1v1h1v1H2v1H1V2H0V1h1Z'}/>)}
    </svg>
    <div className="mascot"><PixelCamera /></div>
  </div>;
}
