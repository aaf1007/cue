// Small line icons for the editor's chrome (16 px grid, drawn in currentColor). Paths only, no text, so
// a button's textContent stays its label.
import React from 'react';

type P = {size?: number; className?: string};

export const IconHistory: React.FC<P> = props => (
  <Svg {...props}><path d="M2 2.8V6h3.2M2.3 6a6 6 0 1 1 .8 5M8 4.8V8l2.4 1.6" /></Svg>
);

const Svg: React.FC<P & {children: React.ReactNode; fill?: boolean}> = ({size = 16, className, children, fill}) => (
  <svg
    className={`icon ${className ?? ''}`}
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill={fill ? 'currentColor' : 'none'}
    stroke={fill ? 'none' : 'currentColor'}
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

export const IconPlay: React.FC<P> = (p) => <Svg {...p} fill><path d="M4.5 2.6v10.8c0 .5.5.8.9.5l8.3-5.4a.6.6 0 0 0 0-1L5.4 2.1c-.4-.3-.9 0-.9.5Z" /></Svg>;
export const IconPause: React.FC<P> = (p) => <Svg {...p} fill><rect x="3.5" y="2.5" width="3.2" height="11" rx="1" /><rect x="9.3" y="2.5" width="3.2" height="11" rx="1" /></Svg>;
export const IconVolume: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 6.2v3.6h2.6L8.5 12.5v-9L5.1 6.2Z" /><path d="M10.8 5.6a3.4 3.4 0 0 1 0 4.8M12.6 3.8a6 6 0 0 1 0 8.4" /></Svg>;
export const IconMute: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 6.2v3.6h2.6L8.5 12.5v-9L5.1 6.2Z" /><path d="m10.8 6 3.4 4M14.2 6l-3.4 4" /></Svg>;
export const IconUndo: React.FC<P> = (p) => <Svg {...p}><path d="M5.5 3.5 2.5 6.5l3 3" /><path d="M2.8 6.5h6.7a3.8 3.8 0 0 1 0 7.5H6.5" /></Svg>;
export const IconRedo: React.FC<P> = (p) => <Svg {...p}><path d="m10.5 3.5 3 3-3 3" /><path d="M13.2 6.5H6.5a3.8 3.8 0 0 0 0 7.5h3" /></Svg>;
export const IconSplit: React.FC<P> = (p) => <Svg {...p}><path d="M8 1.8v12.4" /><path d="M5.5 4.5H3.2c-.4 0-.7.3-.7.7v5.6c0 .4.3.7.7.7h2.3M10.5 4.5h2.3c.4 0 .7.3.7.7v5.6c0 .4-.3.7-.7.7h-2.3" /></Svg>;
export const IconTrash: React.FC<P> = (p) => <Svg {...p}><path d="M2.8 4.3h10.4M6.3 4.3V2.8h3.4v1.5M4.2 4.3l.6 8.6c0 .5.4.8.9.8h4.6c.5 0 .9-.3.9-.8l.6-8.6" /><path d="M6.7 6.8v4.4M9.3 6.8v4.4" /></Svg>;
export const IconCopy: React.FC<P> = (p) => <Svg {...p}><rect x="5.3" y="5.3" width="8.2" height="8.2" rx="1.4" /><path d="M10.7 5.3V3.9c0-.8-.6-1.4-1.4-1.4H3.9c-.8 0-1.4.6-1.4 1.4v5.4c0 .8.6 1.4 1.4 1.4h1.4" /></Svg>;
export const IconText: React.FC<P> = (p) => <Svg {...p}><path d="M3 3.8V2.6h10v1.2M8 2.6v10.8M6.2 13.4h3.6" /></Svg>;
export const IconMagnet: React.FC<P> = (p) => <Svg {...p}><path d="M3.2 2.5v5.3a4.8 4.8 0 0 0 9.6 0V2.5H9.7v5.3a1.7 1.7 0 0 1-3.4 0V2.5Z" /><path d="M3.2 5.3h3.1M9.7 5.3h3.1" /></Svg>;
export const IconZoomIn: React.FC<P> = (p) => <Svg {...p}><circle cx="7" cy="7" r="4.5" /><path d="m10.4 10.4 3.1 3.1M5 7h4M7 5v4" /></Svg>;
export const IconZoomOut: React.FC<P> = (p) => <Svg {...p}><circle cx="7" cy="7" r="4.5" /><path d="m10.4 10.4 3.1 3.1M5 7h4" /></Svg>;
export const IconFit: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 8h11M5 5.5 2.5 8 5 10.5M11 5.5 13.5 8 11 10.5" /></Svg>;
export const IconKeyboard: React.FC<P> = (p) => <Svg {...p}><rect x="1.6" y="3.8" width="12.8" height="8.4" rx="1.6" /><path d="M4.4 6.6h.01M6.8 6.6h.01M9.2 6.6h.01M11.6 6.6h.01M5.4 9.5h5.2" /></Svg>;
export const IconCursor: React.FC<P> = (p) => <Svg {...p}><path d="m3.5 2.5 9 4.2-3.9 1.2-1.4 4-3.7-9.4Z" /></Svg>;
export const IconFilm: React.FC<P> = (p) => <Svg {...p}><rect x="2" y="2.8" width="12" height="10.4" rx="1.6" /><path d="M5 2.8v10.4M11 2.8v10.4M2 6.2h3M2 9.8h3M11 6.2h3M11 9.8h3" /></Svg>;
export const IconMedia: React.FC<P> = (p) => <Svg {...p}><rect x="2" y="3" width="12" height="10" rx="1.6" /><path d="m2.5 11 3.3-3.2 2.6 2.4 1.8-1.6 3.3 2.9" /><circle cx="10.6" cy="5.9" r="1" /></Svg>;
export const IconCamera: React.FC<P> = (p) => <Svg {...p}><path d="M2 5.6c0-.7.5-1.2 1.2-1.2h1.9l1-1.6h3.8l1 1.6h1.9c.7 0 1.2.5 1.2 1.2v6c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2Z" /><circle cx="8" cy="8.4" r="2.3" /></Svg>;
export const IconStyle: React.FC<P> =(p) => <Svg {...p}><path d="m2.5 12.5 3-9h1l3 9M3.6 9.3h4.8" /><path d="M13.5 12.5V9.4c0-1.1-.8-1.9-1.9-1.9-.7 0-1.3.3-1.6.8M13.5 10.4h-1.7c-1 0-1.8.5-1.8 1.1s.6 1.1 1.4 1.1c1 0 2.1-.6 2.1-1.6" /></Svg>;
export const IconSparkle: React.FC<P> = (p) => <Svg {...p}><path d="M8 1.8c.4 2.9 1.6 4.1 4.6 4.6-3 .5-4.2 1.7-4.6 4.6-.4-2.9-1.6-4.1-4.6-4.6 3-.5 4.2-1.7 4.6-4.6Z" /><path d="M12.6 10.6c.2 1.2.7 1.7 1.9 1.9-1.2.2-1.7.7-1.9 1.9-.2-1.2-.7-1.7-1.9-1.9 1.2-.2 1.7-.7 1.9-1.9Z" /></Svg>;
export const IconExport: React.FC<P> = (p) => <Svg {...p}><path d="M8 10V2.5M5 5.4 8 2.5l3 2.9" /><path d="M3 8.5v3.8c0 .7.5 1.2 1.2 1.2h7.6c.7 0 1.2-.5 1.2-1.2V8.5" /></Svg>;
export const IconChevron: React.FC<P> = (p) => <Svg {...p}><path d="m4.5 6.2 3.5 3.6 3.5-3.6" /></Svg>;
export const IconPlus: React.FC<P> = (p) => <Svg {...p}><path d="M8 3.2v9.6M3.2 8h9.6" /></Svg>;
export const IconRefresh: React.FC<P> = (p) => <Svg {...p}><path d="M13 4.5V2.8M13 4.5h-1.8" /><path d="M13 4.4A5.5 5.5 0 1 0 13.5 9" /></Svg>;
export const IconSpeaker: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 6.2v3.6h2.6L8.5 12.5v-9L5.1 6.2Z" /><path d="M10.8 5.6a3.4 3.4 0 0 1 0 4.8" /></Svg>;
export const IconIdeas: React.FC<P> = (p) => <Svg {...p}><rect x="2" y="2.5" width="3.4" height="11" rx="1" /><rect x="6.3" y="2.5" width="3.4" height="7.5" rx="1" /><rect x="10.6" y="2.5" width="3.4" height="9.2" rx="1" /></Svg>;
export const IconFullscreen: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 6V3.6c0-.6.5-1.1 1.1-1.1H6M10 2.5h2.4c.6 0 1.1.5 1.1 1.1V6M13.5 10v2.4c0 .6-.5 1.1-1.1 1.1H10M6 13.5H3.6c-.6 0-1.1-.5-1.1-1.1V10" /></Svg>;
export const IconFolder: React.FC<P> = (p) => <Svg {...p}><path d="M2 4.6c0-.7.5-1.2 1.2-1.2h3l1.4 1.5h5.2c.7 0 1.2.5 1.2 1.2v5.7c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2Z" /></Svg>;
export const IconSend: React.FC<P> = (p) => <Svg {...p}><path d="M8 13V3.2M3.8 7.2 8 3l4.2 4.2" /></Svg>;
export const IconAlignLeft: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 3.5h11M2.5 6.5h7M2.5 9.5h11M2.5 12.5h7" /></Svg>;
export const IconAlignCenter: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 3.5h11M4.5 6.5h7M2.5 9.5h11M4.5 12.5h7" /></Svg>;
export const IconAlignRight: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 3.5h11M6.5 6.5h7M2.5 9.5h11M6.5 12.5h7" /></Svg>;
export const IconUp: React.FC<P> = (p) => <Svg {...p}><path d="M8 13V3.5M4 7.3 8 3.3l4 4" /></Svg>;
export const IconDown: React.FC<P> = (p) => <Svg {...p}><path d="M8 3v9.5M4 8.7l4 4 4-4" /></Svg>;
export const IconEdit: React.FC<P> = (p) => <Svg {...p}><rect x="2" y="2.5" width="12" height="7.5" rx="1.4" /><path d="M2 12.6h12M5 11.2v2.8" /></Svg>;

// The app's mark: a rounded frame with a play wedge and a text bar, in the accent colours.
export const Logo: React.FC<{size?: number}> = ({size = 22}) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <defs>
      <linearGradient id="studio-logo" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#3ee6f4" />
        <stop offset="1" stopColor="#7a6cff" />
      </linearGradient>
    </defs>
    <rect x="1.5" y="1.5" width="21" height="21" rx="6.5" fill="url(#studio-logo)" />
    <path d="M9.6 6.9v7.2c0 .5.5.8.9.5l5.6-3.6a.6.6 0 0 0 0-1l-5.6-3.6c-.4-.3-.9 0-.9.5Z" fill="#0b0b0d" />
    <rect x="6.5" y="17" width="11" height="2" rx="1" fill="#0b0b0d" opacity="0.75" />
  </svg>
);
