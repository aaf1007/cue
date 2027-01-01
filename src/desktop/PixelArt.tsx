import React from 'react';
import {cameraPaths} from '../../shared/pixelCamera.ts';
import type {LibraryTab} from '../workspace.ts';

// A 16-unit grid keeps the same silhouettes in the sidebar and the miniature theme previews.
const symbols = {
  teams: <>
    <path fill="light-dark(#e07129, #ff994f)" d="M5 7h10v1h1v5h-1v1h-2v2h-1v-1h-1v-1H5z"/>
    <path fill="light-dark(#4657cf, #8398ff)" d="M1 1h10v1h1v7h-1v1H5v1H4v1H3v-2H1V9H0V2h1Z"/>
    <path fill="white" d="M2 4h2v2H2zm3 0h2v2H5zm3 0h2v2H8z"/>
  </>,
  insights: <>
    <path fill="light-dark(#eb8221, #ffab51)" d="M1 9h4v6H1z" />
    <path fill="light-dark(#008c84, #31d6bb)" d="M6 5h4v10H6z" />
    <path fill="light-dark(#246ff2, #589cff)" d="M11 1h4v14h-4z" />
  </>,
  video: <>
    <path fill="light-dark(#226bea, #3888ff)" d="M0 1h4v3h2V1h4v3h2V1h3v4H0zM0 6h14v8h-1v1H1v-1H0z" />
    <path fill="white" d="M6 8h2v1h2v1h1v1H9v1H7v1H6z" />
  </>,
  library: <path fill="light-dark(#8054db, #a57bff)" d="M2 1h6v1h1v1h5v1h1v2H1V2h1zM2 7h14v4h-1v2h-1v1h-1v1H2v-1H1V8h1z" />,
  looks: <>
    <path fill="light-dark(#df357d, #fa529c)" d="M5 1h6v1h2v1h1v1h1v2h1v3h-1v1h-1v1H9v2h1v2H9v1H5v-1H3v-1H2v-1H1v-2H0V6h1V4h1V3h1V2h2z" />
    <path fill="white" d="M5 3h1v1h1v1H6v1H5V5H4V4h1zM10 4h1v1h1v1h-1v1h-1V6H9V5h1zM2 7h1v1h1v1H3v1H2V9H1V8h1zM4 12h1v1h1v1H5v1H4v-1H3v-1h1z" />
  </>,
  skills: <path fill="light-dark(#07864e, #26ce82)" d="M8 0h3v1h1v2h-1v1h4v4h-1V7h-2v1h-1v2h1v1h2v-1h1v5H4v-4H3v1H1v-1H0V8h1V7h2v1h1V4h4V3H7V1h1Z"/>,
  effects: <path fill="light-dark(#07864e, #26ce82)" d="M0 3h7v2H2v2h4v2H2v4H0ZM8 3h2v2h1v1h1V5h1V3h2v3h-1v1h-1v2h1v1h1v3h-2v-2h-1v-1h-1v1h-1v2H8v-3h1V9h1V7H9V6H8Z"/>,
  project: <path fill="light-dark(#cb680e, #ff993f)" fillRule="evenodd" d="M2 1h6v1h1v1h6v11h-1v1H2v-1H1V2h1zM2 6v7h12V6z" />,
  images: <path fill="light-dark(#8054db, #a57bff)" fillRule="evenodd" d="M2 2h12v1h1v11H1V3h1zM2 12l4-5 3 3 2-2 3 4zM10 4h2v2h-2z" />,
  sounds: <path fill="light-dark(#079458, #2bcf87)" d="M6 3h3V2h4V1h2v10h-1v1h-3v-1h-1V9h1V8h2V5H9v1H7v7H6v1H2v-1H1v-2h1v-1h3V3z" />,
  captions: <path fill="light-dark(#cb680e, #f99e40)" fillRule="evenodd" d="M1 2h14v11H6v1H4v1H3v-2H1ZM3 6h6v1H3zm7 0h3v1h-3zM3 9h3v1H3zm4 0h6v1H7z" />,
  text: <path fill="light-dark(#007fb7, #4fc8fd)" d="M1 2h14v4h-2V4H9v8h2v2H5v-2h2V4H3v2H1z" />,
  overlays: <path fill="light-dark(#dd3070, #ff659b)" fillRule="evenodd" d="M1 1h10v3H4v7H1zM5 5h10v10H5zM7 7h6v6H7z" />,
  transitions: <path fill="light-dark(#6c52db, #9c87ff)" d="M1 2h7v2H6v2H5v2H4v2H3v2H2v2H1zM15 2v12H6v-2h2v-2h1V8h1V6h1V4h2V2Z" />,
};

const tabIcons: Record<LibraryTab, keyof typeof symbols> = {
  media: 'video', images: 'images', sounds: 'sounds',
  captions: 'captions', text: 'text', overlays: 'overlays',
  effects: 'effects', transitions: 'transitions', styles: 'looks',
};

export function assetIcon(tab: LibraryTab): React.ReactElement {
  return <PixelIcon name={tabIcons[tab]} size={16} />;
}

export function PixelIcon({name, size = 25}: {name: keyof typeof symbols; size?: number}): React.ReactElement {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" stroke="none">
    {symbols[name]}
  </svg>;
}

export function PixelCamera({celebrate = false}: {celebrate?: boolean} = {}): React.ReactElement {
  return <svg aria-hidden="true" viewBox="0 0 25 22" shapeRendering="crispEdges" fill="none">
    <path fill="var(--camera-shadow, #162f91)" d={cameraPaths.shadow} />
    <path fill="var(--camera-body, #286df8)" d={cameraPaths.body} />
    <path fill="var(--camera-glass, #a5e3ff)" d={cameraPaths.glass} />
    <path className="camera-eyes" fill="white"
      d={celebrate ? 'M6 15v-2h1v-1h2v1h1v2H9v-1H7v1zM12 15v-2h1v-1h2v1h1v2h-1v-1h-2v1z' : cameraPaths.eyes} />
    <path fill="#183eb1" d={cameraPaths.base} />
  </svg>;
}

function CherryTree(): React.ReactElement {
  return <g>
    <path fill="#fff6be" d="M8 15h3v8H8z" />
    <path fill="#ffc1df" d="M7 0h3v1h3v1h2v1h2v2h1v2h1v6h-1v2h-2v2h-2v1h-2v1H6v-1H4v-1H3v-2H1v-2H0V7h1V5h2V3h2V2h2z" />
    <path fill="#ed83b7" d="M5 5h1v1H5zM11 2h1v1h-1zM16 6h1v1h-1zM2 12h1v2H2zM9 10h1v1H9zM12 14h1v1h-1zM5 16h1v1H5zM15 9h1v2h-1zM8 14h1v1H8z" />
    <path fill="#fff9c9" d="M6 3h1v1H6zM8 1h1v1H8zM14 5h1v1h-1zM10 7h1v1h-1zM4 9h1v1H4zM6 13h1v1H6zM13 11h1v1h-1zM15 13h1v1h-1zM10 16h1v1h-1z" />
  </g>;
}

export function PixelGarden(): React.ReactElement {
  return <svg aria-hidden="true" viewBox="0 0 128 56" shapeRendering="crispEdges">
    <rect width="128" height="56" fill="#05bbfe" />
    {['#45d3ff', '#7ae0ff', '#a7eafa'].map((color, i) =>
      <g fill={color} key={color} transform={`translate(${-i * 7} ${4 + i * 14})`}>
        <rect y="1" width="152" height="16" />
        {[0,32,64,96,128].map(x => <path key={x} transform={`translate(${x} 0)`}
          d="M0 0h5v1h2V0h6v1h2V0h6v1h2V0h3v1h2v-2h2v1h2v2H0zM13-1h2v1h-2zM24-1h1v1h-1z" />)}
      </g>)}
    <path fill="#fff3a4" d="M106 0h14v2h2v5h-1v2h-2v1h-2v1h-7v-1h-2V9h-2V7h-1V2h1z" />
    <path fill="#fffacc" d="M109 0h10v2h2v4h-2v2h-2v1h-7V8h-2V6h-1V2h2z" />
    <path fill="#caf43b" d="M0 46h2v-1h8v-1h6v-1h4v-1h5v-1h5v-1h7v-1h7v-1h6v-1h7v-1h19v1h8v1h10v1h7v1h5v1h6v1h5v1h5v1h5v1h2v12H0z" />
    <g transform="translate(0 23)"><CherryTree /></g>
    <g transform="translate(20 20) scale(.92)"><CherryTree /></g>
    <g transform="translate(102 21) scale(1.03)"><CherryTree /></g>
    <path fill="#98cb2e" d="M49 39.5h29v2H49z" />
    <svg className="nv-camera" x="45.25" y="9" width="37.5" height="33"><PixelCamera /></svg>
    <path fill="white" d="m44 11 1.3 2.6 2.4 1.4-2.4 1.2-1.3 2.5-1.2-2.5-2.4-1.2 2.4-1.4zM89 20l1 2 2 1-2 1-1 2-1-2-2-1 2-1z" />
  </svg>;
}
