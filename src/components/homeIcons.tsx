// Icons only Home needs, drawn as icons.tsx draws its own.
import React from 'react';

type P = {size?: number};
const Svg: React.FC<P & {children: React.ReactNode}> = ({size = 16, children}) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const IconHome: React.FC<P> = (p) => <Svg {...p}><path d="M2.6 7.2 8 2.7l5.4 4.5v5c0 .7-.5 1.2-1.2 1.2H3.8c-.7 0-1.2-.5-1.2-1.2Z" /><path d="M6.3 13.2V9.6h3.4v3.6" /></Svg>;
export const IconGrid: React.FC<P> = (p) => <Svg {...p}><rect x="2.6" y="2.6" width="4.4" height="4.4" rx="1.2" /><rect x="9" y="2.6" width="4.4" height="4.4" rx="1.2" /><rect x="2.6" y="9" width="4.4" height="4.4" rx="1.2" /><rect x="9" y="9" width="4.4" height="4.4" rx="1.2" /></Svg>;
export const IconRows: React.FC<P> = (p) => <Svg {...p}><path d="M6 4h7.4M6 8h7.4M6 12h7.4M2.8 4h.01M2.8 8h.01M2.8 12h.01" /></Svg>;
export const IconClock: React.FC<P> = (p) => <Svg {...p}><circle cx="8" cy="8" r="5.6" /><path d="M8 4.8V8l2.1 1.4" /></Svg>;
export const IconFolder: React.FC<P> = (p) => <Svg {...p}><path d="M2.4 4.6c0-.7.5-1.2 1.2-1.2h2.6l1.5 1.7h4.7c.7 0 1.2.5 1.2 1.2v5.1c0 .7-.5 1.2-1.2 1.2H3.6c-.7 0-1.2-.5-1.2-1.2Z" /></Svg>;
export const IconFilm: React.FC<P> = (p) => <Svg {...p}><rect x="2.4" y="3.2" width="11.2" height="9.6" rx="1.5" /><path d="M5.2 3.2v9.6M10.8 3.2v9.6M2.4 6.4h2.8M2.4 9.6h2.8M10.8 6.4h2.8M10.8 9.6h2.8" /></Svg>;
export const IconArrow: React.FC<P> = (p) => <Svg {...p}><path d="M3 8h9.6M8.8 4.2 12.6 8l-3.8 3.8" /></Svg>;
