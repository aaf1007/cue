import React, {useRef, useState} from 'react';
import {isStarter, type DesktopStyle} from '../../shared/desktopStyle.ts';
import {IconClose} from '../components/icons.tsx';

function City(): React.ReactElement {
  return <svg viewBox="0 0 240 120" preserveAspectRatio="none" shapeRendering="crispEdges">
    <circle cx="180" cy="67" r="26" fill="#ffca96"/>
    <path fill="#805397" d="M0 55h12v8h8v4h8v-8h8v10h21v-5h14v-6h12v8h7v-9h7v15h22v-6h8v4h12v-9h4v12h21v-6h15v7h22v-8h12v-6h9v-6h13v11h12v60H0z"/>
    {Array.from({length:24},(_,i) => <g key={i} transform={`translate(${10*i} ${Math.floor(81+13*Math.sin(i*1.74)+6*Math.cos(i*2.1))})`}>
      <rect width="11" height="60" fill="#282258"/>
      {Array.from({length:12},(_,j) => (i*7+j*3)%5<2 &&
        <rect key={j} width="2" height="2" x={2+j%2*4} y={4+Math.floor(j/2)*5} fill={(j+i)%3 ? '#a29aff':'#ffc8a1'}/>)}
    </g>)}
    <path fill="#fff2bc" d="M30 16h2v7h-2zM28 18h6v2h-6zM213 23h2v8h-2zM210 26h8v2h-8zM128 10h2v2h-2zM183 20h2v2h-2zM7 38h2v2H7zM65 9h2v2h-2z"/>
  </svg>;
}

function Cover({style}: {style:DesktopStyle}): React.ReactElement {
  if (!isStarter(style.id)) return <span className="style-art" data-art="personal" style={{fontFamily:style.font}}>
    <span style={{color:style.color,fontSize:`${style.scale*9}cqw`}}>Make it <b style={{color:style.highlight}}>yours.</b></span>
  </span>;
  return <span className="style-art" data-art={style.style}>
    {style.style === 'bold' && <span>ALL IN<em>.</em></span>}
    {style.style === 'clean' && <span>8:30 AM<small>a quiet morning</small></span>}
    {style.style === 'serif' && <>
      <svg viewBox="0 0 300 150" preserveAspectRatio="none">
        <path fill="#718389" d="M0 72 42 21 57 34 90 13 153 74 211 26 228 38 249 24 300 55V150H0Z"/>
        <path fill="#d4d6ca" d="M0 72 42 21 57 34 90 13 125 48 90 23 70 36 86 21 59 41 42 32ZM182 50 211 26 228 38 249 24 279 42 246 32 231 47 211 34Z"/>
        <path fill="#394a4d" d="M0 40 56 69 108 46 167 76 234 49 300 64V150H0Z"/>
        <path fill="#799d97" d="M0 92H300V150H0Z"/>
        <path fill="#273b36" d="M0 79Q106 96 63 103T240 150H0ZM300 70Q146 87 173 94T300 116Z"/>
      </svg><span>Somewhere</span>
    </>}
    {style.style === 'typewriter' && <span>field notes<em>.</em></span>}
    {style.style === 'pixel' && <><City/><span>LEVEL UP</span></>}
    {style.style === 'handwritten' && <span>hello, world
      <svg viewBox="0 0 32 32"><path d="M14 2Q17 15 29 14Q16 17 18 30Q14 18 3 20Q15 15 14 2Z"/></svg>
      <svg viewBox="0 0 184 16"><path d="M3 12Q70 -2 180 5Q98 5 18 14"/></svg>
    </span>}
  </span>;
}

type GalleryProps = {
  styles: DesktopStyle[];
  videos?:import('../../shared/desktopLibrary.ts').DesktopVideo[];
  query: string;
  clear: () => void;
  customize: (style: DesktopStyle) => void;
  duplicate: (style: DesktopStyle) => void;
  compare: (style: DesktopStyle) => void;
};

export function StyleGallery({styles, videos = [], query, clear, customize, duplicate, compare}: GalleryProps): React.ReactElement {
  const [selected, setSelected] = useState<DesktopStyle>();
  const dialog = useRef<HTMLDialogElement>(null);
  const filtered = styles.filter(s => [s.title, s.font, s.instructions].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const personal = filtered.filter(s => !isStarter(s.id));
  const groups = [personal, filtered.filter(s => isStarter(s.id))];
  return <div className="style-gallery">
    {!filtered.length && <div className="style-empty"><h2>No styles found</h2><button className="cue-pill" onClick={clear}>Clear search</button></div>}
    {groups.map((items,index) => items.length > 0 && <section key={index}>
      <div className="style-row">
        <h2>{index ? 'Starter styles' : 'My styles'}</h2>
        {(!index || !personal.length) && <button className="cue-pill" onClick={() => compare(items[0])}>
          <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" fill="none"><rect x="2" y="2" width="12" height="12" rx="1"/><path d="M8 2v12"/></svg>
          Compare
        </button>}
      </div>
      <div className="style-grid">{items.map(style => <article key={style.id}>
        <button className="style-cover" aria-label={'Customize '+style.title} onClick={() => customize(style)}>
          <Cover style={style}/><span>{style.title}</span>
          {style.pattern && <small title={videos.filter(v => v.styleId === style.id).map(v => v.title).join(', ')}>
            {style.pattern.shots.length} shots · {videos.filter(v => v.styleId === style.id).length} videos created
          </small>}
        </button>
        <button className="cue-icon" aria-label={'More options for '+style.title} onClick={() => {
          setSelected(style);
          dialog.current?.showModal();
        }}>•••</button>
      </article>)}</div>
    </section>)}
    <dialog className="style-menu" aria-label="Style options" ref={dialog}>
      {selected && <>
        <div className="style-row"><strong>{selected.title}</strong>
          <button aria-label="Close" className="cue-icon" onClick={() => dialog.current?.close()}><IconClose/></button>
        </div>
        <button onClick={() => customize(selected)}>Customize</button>
        <button onClick={() => duplicate(selected)}>Duplicate</button>
        <button onClick={() => compare(selected)}>Compare styles</button>
      </>}
    </dialog>
  </div>;
}
