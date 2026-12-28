// Small line icons for the editor's chrome (16 px grid, drawn in currentColor). Paths only, no text, so
// a button's textContent stays its label.
import React from 'react';

type P = {size?: number; className?: string};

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

export const IconHistory: React.FC<P> = (p) => <Svg {...p}><path d="M2.4 3v3.1h3.1M2.6 6.1a5.7 5.7 0 1 1-.2 3M8 5v3.2l2.2 1.3" /></Svg>;
export const IconCompose: React.FC<P> = (p) => <Svg {...p}><path d="M8.4 2.4H4.2a1.8 1.8 0 0 0-1.8 1.8v7.6c0 1 .8 1.8 1.8 1.8h7.6c1 0 1.8-.8 1.8-1.8V7.6" /><path d="m6.3 9.7.5-2.2 5.2-5.2 1.7 1.7-5.2 5.2Z" /></Svg>;
export const IconClose: React.FC<P> = (p) => <Svg {...p}><path d="m4.2 4.2 7.6 7.6M11.8 4.2l-7.6 7.6" /></Svg>;
export const IconCheck: React.FC<P> = (p) => <Svg {...p}><path d="m3.4 8.4 3 3 6.2-6.6" /></Svg>;
export const IconSearch: React.FC<P> = (p) => <Svg {...p}><circle cx="7" cy="7" r="4.3" /><path d="m10.3 10.3 3 3" /></Svg>;
export const IconImport: React.FC<P> = (p) => <Svg {...p}><path d="M8 2.6v7.2M5 6.9l3 2.9 3-2.9" /><path d="M2.8 10.6v1.5c0 .7.5 1.2 1.2 1.2h8c.7 0 1.2-.5 1.2-1.2v-1.5" /></Svg>;
export const IconSystem: React.FC<P> = (p) => <Svg {...p}><circle cx="8" cy="8" r="5.4" /><path d="M8 2.6a5.4 5.4 0 0 1 0 10.8Z" fill="currentColor" /></Svg>;
export const IconSun: React.FC<P> = (p) => <Svg {...p}><circle cx="8" cy="8" r="2.7" /><path d="M8 1.7v1.2M8 13.1v1.2M1.7 8h1.2M13.1 8h1.2M3.5 3.5l.9.9M11.6 11.6l.9.9M12.5 3.5l-.9.9M4.4 11.6l-.9.9" /></Svg>;
export const IconMoon: React.FC<P> = (p) => <Svg {...p}><path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" /></Svg>;

export const IconLoop: React.FC<P> = (p) => <Svg {...p}><path d="M3 8.2V7a2.6 2.6 0 0 1 2.6-2.6h7M10.6 2.3l2.1 2.1-2.1 2.1" /><path d="M13 7.8V9a2.6 2.6 0 0 1-2.6 2.6h-7M5.4 13.7l-2.1-2.1 2.1-2.1" /></Svg>;
export const IconToStart: React.FC<P> = (p) => <Svg {...p}><path d="M3.4 3.4v9.2M12.8 8H6.2M9 5.1 6.1 8 9 10.9" /></Svg>;
export const IconToEnd: React.FC<P> = (p) => <Svg {...p}><path d="M12.6 3.4v9.2M3.2 8h6.6M7 5.1 9.9 8 7 10.9" /></Svg>;
export const IconPlay: React.FC<P> = (p) => <Svg {...p} fill><path d="M4.5 2.6v10.8c0 .5.5.8.9.5l8.3-5.4a.6.6 0 0 0 0-1L5.4 2.1c-.4-.3-.9 0-.9.5Z" /></Svg>;
export const IconPause: React.FC<P> = (p) => <Svg {...p} fill><rect x="3.5" y="2.5" width="3.2" height="11" rx="1" /><rect x="9.3" y="2.5" width="3.2" height="11" rx="1" /></Svg>;
export const IconVolume: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 6.2v3.6h2.6L8.5 12.5v-9L5.1 6.2Z" /><path d="M10.8 5.6a3.4 3.4 0 0 1 0 4.8M12.6 3.8a6 6 0 0 1 0 8.4" /></Svg>;
export const IconMute: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 6.2v3.6h2.6L8.5 12.5v-9L5.1 6.2Z" /><path d="m10.8 6 3.4 4M14.2 6l-3.4 4" /></Svg>;
export const IconPen: React.FC<P> = (p) => <Svg {...p}><path d="m2.1 13.9 1-3.8 8.1-8.2a1.2 1.2 0 0 1 1.7 0l1.2 1.2a1.2 1.2 0 0 1 0 1.7L6 12.9l-3.9 1Zm7.7-10.5 2.8 2.8" /></Svg>;
export const IconSpark: React.FC<P> = (p) => <Svg {...p}><path d="M8 1C7 6 6 7 1 8c5 1 6 2 7 7 1-5 2-6 7-7-5-1-6-2-7-7Z" /></Svg>;
export const IconEraser: React.FC<P> = (p) => <Svg {...p}><path d="M5.7 13.5 2 9.8a1.2 1.2 0 0 1 0-1.7L8.2 2a1.2 1.2 0 0 1 1.7 0l4 4a1.2 1.2 0 0 1 0 1.7l-5.8 5.8H5.7Zm-.9-8.1 5.6 5.6m-2.3 2.5h6" /></Svg>;
export const IconUndo: React.FC<P> = (p) => <Svg {...p}><path d="M5.5 3.5 2.5 6.5l3 3" /><path d="M2.8 6.5h6.7a3.8 3.8 0 0 1 0 7.5H6.5" /></Svg>;
export const IconRedo: React.FC<P> = (p) => <Svg {...p}><path d="m10.5 3.5 3 3-3 3" /><path d="M13.2 6.5H6.5a3.8 3.8 0 0 0 0 7.5h3" /></Svg>;
export const IconSplit: React.FC<P> = (p) => <Svg {...p}><path d="M8 1.8v12.4" /><path d="M5.5 4.5H3.2c-.4 0-.7.3-.7.7v5.6c0 .4.3.7.7.7h2.3M10.5 4.5h2.3c.4 0 .7.3.7.7v5.6c0 .4-.3.7-.7.7h-2.3" /></Svg>;
export const IconTrash: React.FC<P> = (p) => <Svg {...p} fill><path d="M6.2 1.7h3.6c.4 0 .7.3.7.7v.7h2.6c.4 0 .7.3.7.7s-.3.7-.7.7H2.9a.7.7 0 0 1 0-1.4h2.6v-.7c0-.4.3-.7.7-.7Z" /><path fillRule="evenodd" d="M3.7 5.6h8.6l-.6 7.2c-.1.9-.8 1.5-1.6 1.5H5.9c-.8 0-1.5-.6-1.6-1.5Zm2.5 1.8.3 4.8h1l-.2-4.8Zm3.6 0H8.7l-.2 4.8h1Z" /></Svg>;
export const IconCopy: React.FC<P> = (p) => <Svg {...p} fill><rect x="5.6" y="5.6" width="8.8" height="8.8" rx="2.1" /><path d="M10.6 4.3v-.5a2.2 2.2 0 0 0-2.2-2.2H3.8a2.2 2.2 0 0 0-2.2 2.2v4.6c0 1.2 1 2.2 2.2 2.2h.5V7.4c0-1.7 1.4-3.1 3.1-3.1Z" /></Svg>;
export const IconText: React.FC<P> = (p) => <Svg {...p}><path d="M3 3.8V2.6h10v1.2M8 2.6v10.8M6.2 13.4h3.6" /></Svg>;
export const IconMagnet: React.FC<P> = (p) => <Svg {...p}><path d="M3.2 2.5v5.3a4.8 4.8 0 0 0 9.6 0V2.5H9.7v5.3a1.7 1.7 0 0 1-3.4 0V2.5Z" /><path d="M3.2 5.3h3.1M9.7 5.3h3.1" /></Svg>;
export const IconZoomIn: React.FC<P> = (p) => <Svg {...p}><circle cx="7" cy="7" r="4.5" /><path d="m10.4 10.4 3.1 3.1M5 7h4M7 5v4" /></Svg>;
export const IconZoomOut: React.FC<P> = (p) => <Svg {...p}><circle cx="7" cy="7" r="4.5" /><path d="m10.4 10.4 3.1 3.1M5 7h4" /></Svg>;
export const IconFit: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 8h11M5 5.5 2.5 8 5 10.5M11 5.5 13.5 8 11 10.5" /></Svg>;
export const IconKeyboard: React.FC<P> = (p) => <Svg {...p}><rect x="1.6" y="3.8" width="12.8" height="8.4" rx="1.6" /><path d="M4.4 6.6h.01M6.8 6.6h.01M9.2 6.6h.01M11.6 6.6h.01M5.4 9.5h5.2" /></Svg>;
export const IconCursor: React.FC<P> = (p) => <Svg {...p}><path d="m3.5 2.5 9 4.2-3.9 1.2-1.4 4-3.7-9.4Z" /></Svg>;
export const IconCamera: React.FC<P> = (p) => <Svg {...p}><path d="M2 5.6c0-.7.5-1.2 1.2-1.2h1.9l1-1.6h3.8l1 1.6h1.9c.7 0 1.2.5 1.2 1.2v6c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2Z" /><circle cx="8" cy="8.4" r="2.3" /></Svg>;
export const IconExport: React.FC<P> = (p) => <Svg {...p}><path d="M8 10V2.5M5 5.4 8 2.5l3 2.9" /><path d="M3 8.5v3.8c0 .7.5 1.2 1.2 1.2h7.6c.7 0 1.2-.5 1.2-1.2V8.5" /></Svg>;
export const IconChevron: React.FC<P> = (p) => <Svg {...p}><path d="M4 6.1 8 10l4-3.9" /></Svg>;
export const IconPlus: React.FC<P> = (p) => <Svg {...p}><path d="M8 3.2v9.6M3.2 8h9.6" /></Svg>;
export const IconSwap: React.FC<P> = (p) => <Svg {...p}><path d="M2.8 5.4h9.6M9.8 2.8l2.7 2.6-2.7 2.6M13.2 10.6H3.6M6.2 8l-2.7 2.6L6.2 13.2" /></Svg>;
export const IconRefresh: React.FC<P> = (p) => <Svg {...p}><path d="M13 4.5V2.8M13 4.5h-1.8" /><path d="M13 4.4A5.5 5.5 0 1 0 13.5 9" /></Svg>;
export const IconSpeaker: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 6.2v3.6h2.6L8.5 12.5v-9L5.1 6.2Z" /><path d="M10.8 5.6a3.4 3.4 0 0 1 0 4.8" /></Svg>;
export const IconFullscreen: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 6V3.6c0-.6.5-1.1 1.1-1.1H6M10 2.5h2.4c.6 0 1.1.5 1.1 1.1V6M13.5 10v2.4c0 .6-.5 1.1-1.1 1.1H10M6 13.5H3.6c-.6 0-1.1-.5-1.1-1.1V10" /></Svg>;
export const IconStop: React.FC<P> = (p) => <Svg {...p} fill><rect x="4" y="4" width="8" height="8" rx="1.6" /></Svg>;
export const IconSend: React.FC<P> = (p) => <Svg {...p}><path d="M8 13V3.2M3.8 7.2 8 3l4.2 4.2" /></Svg>;
export const IconAlignLeft: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 3.5h11M2.5 6.5h7M2.5 9.5h11M2.5 12.5h7" /></Svg>;
export const IconAlignCenter: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 3.5h11M4.5 6.5h7M2.5 9.5h11M4.5 12.5h7" /></Svg>;
export const IconAlignRight: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 3.5h11M6.5 6.5h7M2.5 9.5h11M6.5 12.5h7" /></Svg>;
export const IconUp: React.FC<P> = (p) => <Svg {...p}><path d="M8 13V3.5M4 7.3 8 3.3l4 4" /></Svg>;
export const IconDown: React.FC<P> = (p) => <Svg {...p}><path d="M8 3v9.5M4 8.7l4 4 4-4" /></Svg>;

export const IconFrames: React.FC<P> = (p) => <Svg {...p}><rect x="2" y="4.6" width="9.4" height="8.6" rx="1.7" /><path d="M4.8 2.4h7.1c1 0 1.8.8 1.8 1.8v5.6" /></Svg>;

// The library's rail and the strip beside the video: filled shapes, so they hold their own at a glance.
const Solid: React.FC<P & {d: string}> = ({d, ...p}) => <Svg {...p} fill><path fillRule="evenodd" d={d} /></Svg>;
export const IconMedia: React.FC<P> = (p) => <Solid {...p} d="M3.8 2.6h8.4A2.3 2.3 0 0 1 14.5 4.9v6.2a2.3 2.3 0 0 1-2.3 2.3H3.8a2.3 2.3 0 0 1-2.3-2.3V4.9A2.3 2.3 0 0 1 3.8 2.6ZM6.5 5.9v4.2c0 .4.4.6.7.4l3.3-2.1c.3-.2.3-.6 0-.8L7.2 5.5c-.3-.2-.7 0-.7.4Z" />;
export const IconAddMedia: React.FC<P> = (p) => <Svg {...p} fill><path fillRule="evenodd" d="M4.4 3.6h4.3v1.5c0 1 .8 1.8 1.8 1.8h1.9v4.4a2.4 2.4 0 0 1-2.4 2.4H4.4A2.4 2.4 0 0 1 2 11.3V6a2.4 2.4 0 0 1 2.4-2.4Zm1.4 3.5v3.4c0 .4.4.6.7.4l2.7-1.7c.3-.2.3-.6 0-.8L6.5 6.7c-.3-.2-.7 0-.7.4Z" /><path d="M12.2 1.3v4.2M10.1 3.4h4.2" fill="none" stroke="currentColor" /></Svg>;
export const IconSounds: React.FC<P> = (p) => <Svg {...p} fill><circle cx="4.6" cy="11.7" r="2.2" /><circle cx="11.6" cy="10.2" r="2.2" /><path d="M5.5 4.5c0-.5.3-.9.8-1l6.3-1.5c.6-.1 1.2.3 1.2 1v7.2h-1.5V5.6L6.8 6.9v4.8H5.5Z" /></Svg>;
export const IconMic: React.FC<P> = (p) => <Svg {...p}><rect x="5.8" y="1.9" width="4.4" height="7.6" rx="2.2" /><path d="M3.4 7.6a4.6 4.6 0 0 0 9.2 0M8 12.2v2" /></Svg>;
export const IconSpeech: React.FC<P> = (p) => <Svg {...p}><path d="M2.2 12.6 5.4 4l3.2 8.6M3.4 9.6h4M10.9 6.3a3 3 0 0 1 0 3.8M13 4.6a5.6 5.6 0 0 1 0 7.2" /></Svg>;
export const IconCaptions: React.FC<P> = (p) => <Solid {...p} d="M4 3h8a2.5 2.5 0 0 1 2.5 2.5v5A2.5 2.5 0 0 1 12 13H4a2.5 2.5 0 0 1-2.5-2.5v-5A2.5 2.5 0 0 1 4 3Zm.4 3.5v1.3h3.5V6.5Zm4.9 0v1.3h2.3V6.5ZM4.4 9.1v1.3h2V9.1Zm3.4 0v1.3h3.8V9.1Z" />;
// Two pictures, the second coming in over the first.
export const IconTransition: React.FC<P> = (p) => <Svg {...p} fill><path d="M3.6 3h3.6v10H3.6a2.1 2.1 0 0 1-2.1-2.1V5.1A2.1 2.1 0 0 1 3.6 3Z" /><path d="M9.6 3.75h2.8c.75 0 1.35.6 1.35 1.35v5.8c0 .75-.6 1.35-1.35 1.35H9.6" fill="none" stroke="currentColor" /></Svg>;
export const IconImages: React.FC<P> = (p) => <Solid {...p} d="M4 2.4h8a2.4 2.4 0 0 1 2.4 2.4v6.4A2.4 2.4 0 0 1 12 13.6H4a2.4 2.4 0 0 1-2.4-2.4V4.8A2.4 2.4 0 0 1 4 2.4ZM5.4 5a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6ZM3.3 11.4h9.4L9.6 6.9c-.2-.3-.6-.3-.8 0L6.7 9.8 5.6 8.6c-.2-.2-.6-.2-.8.1Z" />;
export const IconOverlays: React.FC<P> = (p) => <Svg {...p}><rect x="2.2" y="2.2" width="8.4" height="8.4" rx="2" /><path d="M13.8 6.6v4.8a2.4 2.4 0 0 1-2.4 2.4H6.6" /><path d="M4.9 5.4h3M4.9 7.6h1.8" /></Svg>;
export const IconEffects: React.FC<P> = (p) => <Svg {...p}><circle cx="8" cy="5.7" r="3.6" /><circle cx="5.5" cy="10" r="3.6" /><circle cx="10.5" cy="10" r="3.6" /></Svg>;
export const IconNone: React.FC<P> = (p) => <Svg {...p}><circle cx="8" cy="8" r="5.4" /><path d="m4.3 4.3 7.4 7.4" /></Svg>;
export const IconStyle: React.FC<P> = (p) => <Solid {...p} d="M4.3 2h7.4A2.3 2.3 0 0 1 14 4.3v7.4a2.3 2.3 0 0 1-2.3 2.3H4.3A2.3 2.3 0 0 1 2 11.7V4.3A2.3 2.3 0 0 1 4.3 2Zm2.9 2.7-2.7 6.6h1.5l.5-1.4h3l.5 1.4h1.5L8.8 4.7ZM7 8.7l1-2.7 1 2.7Z" />;
export const IconComment: React.FC<P> = (p) => <Solid {...p} d="M8 1.9a6.1 6.1 0 0 1 0 12.2H2.7a.8.8 0 0 1-.8-.8V8A6.1 6.1 0 0 1 8 1.9ZM5 5.9v1.2h6V5.9Zm0 2.5v1.2h3.9V8.4Z" />;
export const IconPlace: React.FC<P> = (p) => <Svg {...p}><circle cx="8" cy="8" r="4.2" /><path d="M8 1.6v3M8 11.4v3M1.6 8h3M11.4 8h3" /></Svg>;
export const IconChat: React.FC<P> = (p) => <Solid {...p} d="M4 2.6h8a2.3 2.3 0 0 1 2.3 2.3v4.3a2.3 2.3 0 0 1-2.3 2.3H8.2l-2.9 2.3c-.4.3-1 0-1-.5v-1.8H4a2.3 2.3 0 0 1-2.3-2.3V4.9A2.3 2.3 0 0 1 4 2.6ZM4.9 5.3v1.2h6.2V5.3Zm0 2.4v1.2h3.8V7.7Z" />;
export const IconClip: React.FC<P> = (p) => <Svg {...p} fill><rect x="1.5" y="3.7" width="8.9" height="8.6" rx="2.1" /><path d="m11.4 7 2.2-1.6c.4-.3.9 0 .9.5v4.2c0 .5-.5.8-.9.5L11.4 9Z" /></Svg>;
export const IconNotes: React.FC<P> = (p) => <Solid {...p} d="M5 1.9h6a2 2 0 0 1 2 2v8.2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3.9a2 2 0 0 1 2-2Zm.5 3.2v1.2h5V5.1Zm0 2.5v1.2h5V7.6Zm0 2.5v1.2h2.8v-1.2Z" />;
export const IconPanel: React.FC<P> = (p) => <Svg {...p}><rect x="2.3" y="2.8" width="11.4" height="10.4" rx="2.6" /><path d="M9.7 2.8h1.4a2.6 2.6 0 0 1 2.6 2.6v5.2a2.6 2.6 0 0 1-2.6 2.6H9.7Z" fill="currentColor" /><path d="M5.2 6.4 6.8 8 5.2 9.6" /></Svg>;
export const IconTransform: React.FC<P> = (p) => <Svg {...p}><path d="M9.8 2.6h3.6v3.6M13.2 2.8 9.6 6.4M6.2 13.4H2.6V9.8M2.8 13.2l3.6-3.6" /></Svg>;
export const IconSpeed: React.FC<P> = (p) => <Svg {...p}><path d="M3.2 12.2a5.9 5.9 0 1 1 9.6 0" /><path d="m8 9.4 2.7-3.3" /></Svg>;
export const IconBlur: React.FC<P> = (p) => <Svg {...p}><rect x="2.4" y="2.4" width="11.2" height="11.2" rx="2.2" /><path d="M5.6 5.6h.01M8 5.6h.01M10.4 5.6h.01M5.6 8h.01M8 8h.01M10.4 8h.01M5.6 10.4h.01M8 10.4h.01M10.4 10.4h.01" /></Svg>;
export const IconWords: React.FC<P> = (p) => <Svg {...p}><path d="M2.6 4h10.8M2.6 8h6.6M2.6 12h9" /></Svg>;
export const IconFindText: React.FC<P> = (p) => <Svg {...p}><path d="M2.6 3.8h10.8M2.6 7.6h3.6M2.6 11.4h2.8" /><circle cx="10.2" cy="9.6" r="2.7" /><path d="m12.2 11.6 1.6 1.6" /></Svg>;
export const IconPosition: React.FC<P> = (p) => <Svg {...p}><path d="M8 2.2v11.6M2.2 8h11.6M6.3 3.9 8 2.2l1.7 1.7M6.3 12.1 8 13.8l1.7-1.7M3.9 6.3 2.2 8l1.7 1.7M12.1 6.3 13.8 8l-1.7 1.7" /></Svg>;
export const IconMotion: React.FC<P> = (p) => <Svg {...p}><circle cx="10.6" cy="8" r="3.2" /><path d="M2.6 5h3.6M1.8 8h3.6M2.6 11h3.6" /></Svg>;
export const IconMotionAuto: React.FC<P> = (p) => <Svg {...p}><path d="M3.9 12.8 8 3.2l4.1 9.6M5.3 9.6h5.4" /></Svg>;
export const IconMotionFade: React.FC<P> = (p) => <Svg {...p}><circle cx="6.3" cy="8" r="4.1" fill="currentColor" /><path d="M10.4 3.9a4.1 4.1 0 1 1 0 8.2" strokeDasharray="1.6 2.2" /></Svg>;
export const IconMotionSide: React.FC<P> = (p) => <Svg {...p}><path d="M3 8h9.6M8.6 3.9 12.7 8l-4.1 4.1" /></Svg>;
export const IconMotionDown: React.FC<P> = (p) => <Svg {...p}><path d="M8 3v9.6M3.9 8.6 8 12.7l4.1-4.1" /></Svg>;
export const IconMotionUp: React.FC<P> = (p) => <Svg {...p}><path d="M8 13V3.4M3.9 7.4 8 3.3l4.1 4.1" /></Svg>;
export const IconMotionPop: React.FC<P> = (p) => <Svg {...p} fill><path d="M7 2.8c.2-.6 1-.6 1.2 0l1 2.9c.1.2.2.3.4.4l2.9 1c.6.2.6 1 0 1.2l-2.9 1c-.2.1-.3.2-.4.4l-1 2.9c-.2.6-1 .6-1.2 0l-1-2.9a.7.7 0 0 0-.4-.4l-2.9-1c-.6-.2-.6-1 0-1.2l2.9-1c.2-.1.3-.2.4-.4Z" /><circle cx="12.6" cy="3.6" r="1.1" /><circle cx="12.9" cy="12.6" r="0.9" /></Svg>;
export const IconMotionType: React.FC<P> = (p) => <Svg {...p}><path d="M2.4 5.4V4.2h6.8v1.2M5.8 4.2v7.6M4.6 11.8H7M12.4 2.8v10.4M11.2 2.6h2.4M11.2 13.4h2.4" /></Svg>;
export const IconMotionWords: React.FC<P> = (p) => <Svg {...p}><path d="M2.6 5.2h4.2M9.2 5.2h4.2M2.6 8.6h6" /><path d="M11 8.6h2.4M2.6 12h3" opacity="0.4" /></Svg>;
export const IconTiming: React.FC<P> = (p) => <Svg {...p}><circle cx="8" cy="8" r="5.6" /><path d="M8 4.9V8l2.2 1.4" /></Svg>;
export const IconBack: React.FC<P> = (p) => <Svg {...p}><path d="M13 8H3.4M7.4 3.9 3.3 8l4.1 4.1" /></Svg>;
// The top bar.
export const IconSaved: React.FC<P> = (p) => <Solid {...p} d="M4.7 13a3.6 3.6 0 0 1-.9-7.1 4.6 4.6 0 0 1 8.8.8 3.2 3.2 0 0 1-.9 6.3Zm2.7-2.4 3.2-3.3-.9-.9-2.3 2.4-1-1-.9.9Z" />;
export const IconSafe: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 5.4V2.5h2.9M10.6 2.5h2.9v2.9M13.5 10.6v2.9h-2.9M5.4 13.5H2.5v-2.9" /><rect x="5.3" y="5.3" width="5.4" height="5.4" rx=".9" /></Svg>;
export const IconSettings: React.FC<P> = (p) => <Svg {...p}><path d="M2.8 4.6h4.4M10.6 4.6h2.6M2.8 11.4h1.8M8 11.4h5.2" /><circle cx="8.9" cy="4.6" r="1.6" /><circle cx="6.3" cy="11.4" r="1.6" /></Svg>;
export const IconFilter: React.FC<P> = (p) => <Solid {...p} d="M3.2 2.9h9.6c.9 0 1.4 1 .8 1.7L10 8.9v3.3c0 .4-.2.7-.6.9l-1.9.8c-.5.2-1.1-.2-1.1-.8V8.9L2.4 4.6c-.6-.7-.1-1.7.8-1.7Z" />;
export const IconScissors: React.FC<P> = (p) => <Svg {...p}><circle cx="4" cy="4.4" r="1.8" /><circle cx="4" cy="11.6" r="1.8" /><path d="m5.5 5.5 8 5.9M5.5 10.5l8-5.9" /></Svg>;

// The app's mark: a rounded frame with a play wedge and a text bar.
export const Logo: React.FC<{size?: number}> = ({size = 20}) => (
  <svg className="logo" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <rect x="1.5" y="1.5" width="21" height="21" rx="6" />
    <path d="M9.6 6.9v7.2c0 .5.5.8.9.5l5.6-3.6a.6.6 0 0 0 0-1l-5.6-3.6c-.4-.3-.9 0-.9.5Z" />
    <path d="M7.5 18h9" />
  </svg>
);
