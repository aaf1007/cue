import React, {useEffect, useRef} from 'react';
import {cueMark} from '../../shared/cueMark.ts';
import {PixelGarden} from './PixelArt.tsx';
import {paintClouds} from './welcomeClouds.ts';
import './welcomeArtwork.css';

function Sparkles(): React.ReactElement {
  return <svg aria-hidden="true" className="welcome-sparks" viewBox="0 0 96 76" fill="currentColor">
    <path d="M31 8c4 25 6 29 29 34-23 4-26 7-29 33C27 51 24 46 3 42 23 37 27 34 31 8Z" />
    <path d="M74 0c2 12 5 16 18 18-13 2-16 5-18 19-3-14-5-16-18-19C69 16 72 13 74 0Z" />
  </svg>;
}

function Folder(): React.ReactElement {
  return <svg viewBox="0 0 104 87" aria-hidden="true">
    <defs>
      <linearGradient id="welcome-folder-front" x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#b4ecff"/><stop offset=".07" stopColor="#82d9ff"/><stop offset="1" stopColor="#27a5ef"/>
      </linearGradient>
      <linearGradient id="welcome-folder-back" x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#4cc5ff"/><stop offset="1" stopColor="#0469c1"/>
      </linearGradient>
    </defs>
    <path d="M3 16q0-5 5-5h25c6 0 6 6 12 6h50q6 0 6 6v49q0 7-7 7H10q-7 0-7-7Z" fill="url(#welcome-folder-back)" stroke="#006cb3"/>
    <rect x="9" y="21" width="86" height="45" rx="3" fill="#dcdee5" stroke="#499bc3"/>
    <rect x="10" y="23" width="84" height="48" rx="2" fill="white"/>
    <path d="M2 32q0-5 5-5h90q5 0 5 5l-1 42q0 6-6 6H9q-6 0-6-6Z" fill="url(#welcome-folder-front)" stroke="#0479c7" />
    <path d="M3 33q0-5 5-5h88q5 0 5 5" fill="none" stroke="#c6faff" strokeWidth="2"/>
    <path d="M4 73q0 6 6 6h84q6 0 6-6" fill="none" stroke="#61c7ff"/>
  </svg>;
}

// The folded plane and its print shadow come from the "Hold the wave" shot.
function Plane(): React.ReactElement {
  return <svg className="welcome-plane" aria-hidden="true" viewBox="0 0 275 177" fill="none">
    <defs>
      <pattern id="welcome-fold" x="0" y="0" width="3" height="3" patternUnits="userSpaceOnUse">
        <circle cx="1" cy="1" r=".7" fill="#1b448a"/>
      </pattern>
    </defs>
    <path className="welcome-flight" d="M3 158c47 17 131-2 121-41-6-23-54-13-34 13 22 30 82-2 100-44" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="5 7"/>
    <g className="welcome-paper">
      <path fill="#b1ccff" d="m188 87 74-81-44 89-18-13Z" />
      <path fill="url(#welcome-fold)" d="m167 66 95-60-74 81Z"/>
      <path fill="#1a419b" d="m188 87 3-22 71-59Z"/>
      <path fill="white" d="M140 44 262 6l-71 59Z"/>
      <path fill="#f9fbff" d="M199 73 262 6l-32 91Z"/>
    </g>
  </svg>;
}

function Daisy(): React.ReactElement {
  return <svg className="welcome-daisy" aria-hidden="true" viewBox="-50 -50 100 100">
    {Array.from({length: 12}, (_, i) =>
      <ellipse key={i} rx="8.5" ry="24" cy="-23" fill="#fffdf6" transform={`rotate(${30 * i})`} />)}
    <circle r="18" fill="#ffce1c" />
    <path d="M-7-6v4M5-6v4M-8 5q8 9 16-1" stroke="#28231b" strokeWidth="2.6" strokeLinecap="round" fill="none" />
  </svg>;
}

export type SampleShot = 'Arrival' | 'Paddle' | 'Swell' | 'Sunset';
declare const __CUE_SAMPLE_PHOTOS__: Partial<Record<SampleShot, string>>;
const photos = typeof __CUE_SAMPLE_PHOTOS__ === 'undefined' ? {} : __CUE_SAMPLE_PHOTOS__;

function Sunset(): React.ReactElement {
  return <svg viewBox="0 0 160 96" preserveAspectRatio="xMidYMid slice" shapeRendering="crispEdges" aria-hidden="true">
    <path fill="#f4bce8" d="M0 0h160v96H0z"/>
    <path fill="#ffcee4" d="M0 11h24v2h20v-2h31v2h16v-2h36v2h12v-2h21v85H0z"/>
    <path fill="#ffe5ca" d="M0 30h14v2h23v-2h33v2h43v-2h32v2h15v64H0z"/>
    <path fill="#fff5c2" d="M0 50h12v-2h18v2h51v-2h48v2h31v46H0z"/>
    <path fill="#ef744e" d="M46 70V40h2v-6h4v-7h5v-5h6v-4h8v-3h18v3h8v4h6v5h5v7h4v6h2v30z"/>
    <path fill="#ffb777" d="M51 68V40h3v-6h4v-6h7v-4h8v-3h14v3h8v4h7v6h4v6h3v28z"/>
    <path fill="#c8fc44" d="M0 82h6v-4h8v-4h7v-4h8v-3h10v-3h10v-2h13v-2h13v-1h16v2h13v2h14v3h12v4h10v4h10v4h10v18H0z"/>
    <path transform="translate(69 38) scale(.8)" d={cueMark} fill="white"/>
  </svg>;
}

// The practice reel always has an offline set of shots, even when developing without sample photos.
function Coast({shot}: {shot: SampleShot}): React.ReactElement {
  if (shot === 'Sunset') return <Sunset/>;
  if (shot === 'Paddle') return <svg viewBox="0 0 160 96" preserveAspectRatio="xMidYMid slice" shapeRendering="crispEdges" aria-hidden="true">
    <path fill="#086d7b" d="M0 0h160v96H0z"/>
    {Array.from({length: 75}, (_, i) => <path key={i} fill={i % 3 ? '#057c85' : '#148e95'}
      transform={'translate(' + (i * 47 % 160) + ' ' + (i * 13 % 96) + ')'} d="M0 0h4v-1h5v2H6v1H0z"/>)}
    <path fill="#76dfe1" d="M0 46h12v4h12v6h12v9h18v3h25v9h16v6h15v-3h22v-7h16v-8h12v31H0z"/>
    <path fill="#fff8ee" d="M0 51h11v7h15v8h14v4h17v7h19v8h25v4h14v-4h23v-9h16v-6h6v26H0z"/>
    <g transform="rotate(31 79 45)">
      <path fill="#fff" d="M78 19h4v3h3v5h2v34H73V27h2v-5h3Z"/>
      <path fill="#123451" d="M76 33h8v7h3v2h6v-8h3v12h-11v9H75v-8h-7v7h-4V44h10v-4h2z"/>
    </g>
  </svg>;
  return <svg viewBox="0 0 160 96" preserveAspectRatio="xMidYMid slice" shapeRendering="crispEdges" aria-hidden="true">
    <path fill="#ff9965" d="M0 0h160v96H0z"/>
    <path fill="#ffd29e" d="M0 9h32v4h14v3H0zM91 17h28v-4h30v3h11v6H91z"/>
    <path fill="#ffed9a" d="M97 28h4v-6h7v-3h12v3h7v6h4v22H97z"/>
    <path fill="#144a62" d="M0 42h160v54H0z"/>
    <path fill="#65dbea" d="M0 64h44v-3h8v-4h9v-3h8v-3h23v2h13v5h16v3h26v-4h13v39H0z"/>
    <path fill="#fff3cc" d="M0 64h39v-3h9v-4h10v-4h9v-4h8v-3h21v3h10v4H86v-2H72v3H62v4H51v5h-8v4H0z"/>
    {shot === 'Arrival' ? <g fill="#342231">
      <path d="M0 80h24v-2h50v3h40v2h46v13H0zM43 28h9v3h3v11h-3v4h4v5h3v26h-6v10h-5V74h-4v13h-6V51h3v-5h5v-3h-5V31h2z"/>
      <path transform="rotate(-9 54 63)" d="M10 60h4v-3h7v-2h11v-2h34v1h13v2h10v2h7v2h5v2h-5v3h-9v2H74v2H29v-1H14v-2h-4z"/>
    </g> : <g fill="#112945" transform="rotate(-12 78 50)">
      <path d="M64 32h8v9h-8zM51 46h8v-4h21v3h8v-3h7v5H84v3h-6v4h6v7h8v4H80v-7H70v4h-6v5h-6v-8h5v-4h6v-6H59v2H46v-3h5z"/>
      <path fill="#fff" d="M48 66h49v-4h6v5h-7v3H52z"/>
    </g>}
  </svg>;
}

export function ShotPhoto({shot}: {shot: SampleShot}): React.ReactElement {
  return <span className="welcome-photo" aria-hidden="true">
    {photos[shot] ? <img src={photos[shot]} alt="" draggable={false}/> : <Coast shot={shot}/>}
  </span>;
}

export function PhotoWindow({shot}: {shot: SampleShot | 'Garden'}): React.ReactElement {
  return <span className="welcome-window" aria-hidden="true">
    <span className="welcome-file">{shot}{shot !== 'Garden' && photos[shot] ? '.jpg' : '.png'}</span>
    {shot === 'Garden' ? <PixelGarden/> : <ShotPhoto shot={shot}/>}
    {shot === 'Arrival' || shot === 'Swell' ? <Daisy/> : <Sparkles/>}
  </span>;
}

export function WelcomeArtwork({practice}: {practice: boolean}): React.ReactElement {
  const clouds = useRef<HTMLCanvasElement>(null);
  useEffect(() => { paintClouds(clouds.current!); }, []);
  return <div className="welcome-sky" aria-hidden="true">
    <canvas ref={clouds} width="2800" height="1600"/>
    {!practice && <>
      <div className="welcome-arrival"><PhotoWindow shot="Arrival"/></div>
      <div className="welcome-garden"><PhotoWindow shot="Garden"/></div>
      <div className="welcome-folder"><Folder/>Footage</div>
    </>}
    <Plane/>
  </div>;
}
