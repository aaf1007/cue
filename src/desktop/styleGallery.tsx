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

// The starter covers work in an empty library, without opening footage or loading stock images.
function Scenery({scene}: {scene: 'coast' | 'lake'}): React.ReactElement {
  const id = React.useId();
  return <svg viewBox="0 0 300 150" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <filter id={id} colorInterpolationFilters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency=".16 .27" numOctaves="4" seed="3" result="grain"/>
        <feDisplacementMap in="SourceGraphic" in2="grain" scale="13" xChannelSelector="R" yChannelSelector="G" result="terrain"/>
        <feColorMatrix in="grain" type="saturate" values="0"/>
        <feBlend in2="terrain" mode="soft-light"/>
      </filter>
    </defs>
    <g filter={'url(#'+id+')'}>
      {scene === 'coast' ? <>
        <path fill="#00687e" d="M-12-12H312V162H-12Z"/>
        <path fill="#14869a" d="M-12 90Q103 57 188-12H312V162H-12Z"/>
        <path fill="#166676" d="M-12 136Q114 48 163 42L239-12H312V162H-12Z"/>
        <path fill="#5796a4" d="M69 162Q170 62 298-12H312V162Z"/>
        <path fill="#305467" d="M185 162L312 54V162Z"/>
        <path fill="none" stroke="#b2d9de" strokeWidth="8" d="M-12 136Q114 48 163 42L239-12M83 162Q178 68 298-12M147 162L312 20"/>
        <path fill="none" stroke="#edffff" strokeWidth="2" d="M-12 133Q114 45 163 39L237-12M82 162Q179 66 298-12M160 162L312 19"/>
      </> : <>
        <path fill="#c0bfb7" d="M-12-12H312V162H-12Z"/>
        <path fill="#758188" d="M-12 37 34 49 68 29 89 40 148 15 201 38 262 17 312 36V162H-12Z"/>
        <path fill="#363f44" d="M-12 84 78 67 132 24 146 17 167 29 195 18 221 41 263 26 312 43V162H-12Z"/>
        <path fill="#505a4a" d="M-12 91 88 71 136 58 151 41 155 63 225 47 312 65V162H-12Z"/>
        <path fill="#273527" d="M-12 120 91 85 173 80 237 68 312 79V162H-12Z"/>
        <path fill="#709899" d="M-12 78 84 74 38 86H-12ZM86 95Q130 90 312 132V162Q182 143 134 123Z"/>
        <path fill="#364026" d="M-12 85Q118 77 134 117T310 162H-12Z"/>
      </>}
    </g>
  </svg>;
}

function Cover({style, poster}: {style: DesktopStyle; poster?: string}): React.ReactElement {
  if (!isStarter(style.id)) {
    const words = style.title.trim().split(/\s+/);
    const highlight = words.pop();
    return <span className="style-art" data-art="personal" data-look={style.style} aria-hidden="true">
      {poster && <img key={poster} src={poster} loading="lazy" alt="" draggable={false}
        onError={event => {event.currentTarget.hidden = true;}}/>}
      <span style={{fontFamily: style.font, color: style.color, borderColor: style.highlight,
        fontSize: `calc(var(--sample-size) * ${style.scale})`}}>
        {words.length ? <>{words.join(' ')} <span style={{color: style.highlight}}>{highlight}</span></> : highlight}
      </span>
    </span>;
  }
  return <span className="style-art" data-art={style.style}>
    {style.style === 'bold' && <span>ALL IN<em>.</em></span>}
    {style.style === 'clean' && <><Scenery scene="coast"/><span>8:30 AM<small>a quiet morning</small></span></>}
    {style.style === 'serif' && <><Scenery scene="lake"/><span>Somewhere</span></>}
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
  posters?: ReadonlyMap<string, string>;
  query: string;
  clear: () => void;
  customize: (style: DesktopStyle) => void;
  duplicate: (style: DesktopStyle) => void;
  compare: (style: DesktopStyle) => void;
};

export function StyleGallery({styles, videos = [], posters, query, clear, customize, duplicate, compare}: GalleryProps): React.ReactElement {
  const [selected, setSelected] = useState<DesktopStyle>();
  const dialog = useRef<HTMLDialogElement>(null);
  const filtered = styles.filter(s => [s.title, s.font, s.instructions].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const personal = filtered.filter(s => !isStarter(s.id));
  const groups = [personal, filtered.filter(s => isStarter(s.id))];
  return <div className="style-gallery">
    <p className="looks-intro">Keep titles, captions and colors consistent across videos. Customize an example or compare two looks on the same frame. For editing decisions like pacing and shot selection, choose Skills.</p>
    {!filtered.length && <div className="style-empty"><h2>No looks found</h2><button className="cue-pill" onClick={clear}>Clear search</button></div>}
    {groups.map((items,index) => items.length > 0 && <section key={index}>
      <div className="style-row">
        <h2>{index ? 'Example looks' : 'My looks'}</h2>
        {(!index || !personal.length) && <button className="cue-pill" onClick={() => compare(items[0])}>
          <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" fill="none"><rect x="2" y="2" width="12" height="12" rx="1"/><path d="M8 2v12"/></svg>
          Compare
        </button>}
      </div>
      <div className="style-grid">{items.map(style => <article key={style.id}>
        <button className="style-cover" title="Preview and customize this look before using it" aria-label={'Customize '+style.title} onClick={() => customize(style)}>
          <Cover style={style} poster={posters?.get(style.id)}/><span>{style.title}</span>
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
    <dialog className="style-menu" aria-label="Look options" ref={dialog}>
      {selected && <>
        <div className="style-row"><strong>{selected.title}</strong>
          <button aria-label="Close" className="cue-icon" onClick={() => dialog.current?.close()}><IconClose/></button>
        </div>
        <button onClick={() => customize(selected)}>Customize</button>
        <button onClick={() => duplicate(selected)}>Duplicate</button>
        <button onClick={() => compare(selected)}>Compare looks</button>
      </>}
    </dialog>
  </div>;
}
