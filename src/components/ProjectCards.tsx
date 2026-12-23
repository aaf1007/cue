// Home's projects, as covers or as a list. Each opens in the editor.
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ProjectSummary} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import {IconClock} from './homeIcons.tsx';
import {IconPlay, IconPlus} from './icons.tsx';
import {ProjectCover} from './ProjectCover.tsx';
import {ago, clock} from './projectList.ts';

type Props = {projects: ProjectSummary[]; onOpen: (name: string) => void};

const recordings = (p: ProjectSummary) => (p.raw ? `No cut yet · ${p.raw} clip${p.raw === 1 ? '' : 's'}` : 'No clips yet');

// The time now, a minute at a time, so "5m ago" doesn't stand still on a page left open.
function useMinute(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const LastExport: React.FC<{p: ProjectSummary}> = ({p}) => (p.render ? (
  <a className="home-play" href={mediaUrl(p.name, p.render.file)} target="_blank" rel="noreferrer" aria-label={`Play the last export of ${p.name}`} title="Play the last export"><IconPlay size={12}/></a>
) : null);

// oneRow: only as many as fit in one row, the tile for a new project among them.
export const ProjectGrid: React.FC<Props & {min: number; gap: number; oneRow?: boolean; loading: boolean; onNew: () => void}> = ({projects, onOpen, min, gap, oneRow, loading, onNew}) => {
  const now = useMinute();
  const box = useRef<HTMLUListElement>(null);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setRoom(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Covers are as wide as fills the row. Their titles are drawn to scale, so the width has to be known.
  const columns = Math.max(oneRow ? 3 : 2, Math.floor((room + gap) / (min + gap)));
  const width = Math.floor((room - gap * (columns - 1)) / columns);
  const waiting = loading && !projects.length;
  const shown = !room ? [] : oneRow ? projects.slice(0, columns - 1) : projects;
  return (
    <ul className="home-grid" ref={box} style={{gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, columnGap: gap}}>
      <li className="home-card">
        <button className="home-open home-new" onClick={onNew}>
          <span className="home-blank" style={{height: Math.round(width * 16 / 9)}}><IconPlus size={24}/></span>
          <span className="home-name">New project</span>
          <span className="home-meta">Empty timeline</span>
        </button>
      </li>
      {waiting ? Array.from({length: columns - 1}, (_, i) => <li key={i} className="home-card"><span className="home-blank wait" style={{height: Math.round(width * 16 / 9)}}/></li>) : null}
      {shown.map((p) => (
        <li key={p.name} className="home-card">
          <button className="home-open" onClick={() => onOpen(p.name)} title={p.name}>
            <ProjectCover p={p} width={width}/>
            <span className="home-name">{p.name}</span>
            <span className="home-meta">{p.clips && p.updated ? <><IconClock size={12}/>{ago(p.updated, now)}</> : p.clips ? null : recordings(p)}</span>
          </button>
          <LastExport p={p}/>
        </li>
      ))}
    </ul>
  );
};

export const ProjectRows: React.FC<Props> = ({projects, onOpen}) => {
  const now = useMinute();
  return (
    <ul className="home-rows">
      <li className="home-row home-row-head" aria-hidden="true"><span/><span>Name</span><span>Clips</span><span>Length</span><span>Edited</span><span/></li>
      {projects.map((p) => (
        <li key={p.name}>
          <button className="home-row" onClick={() => onOpen(p.name)}>
            <ProjectCover p={{...p, seconds: 0}} width={27}/>
            <span className="home-name">{p.name}</span>
            <span>{p.clips || (p.raw ? 'No cut yet' : 'Empty')}</span>
            <span>{p.seconds ? clock(p.seconds) : '–'}</span>
            <span>{p.updated ? ago(p.updated, now) : '–'}</span>
          </button>
          <LastExport p={p}/>
        </li>
      ))}
    </ul>
  );
};
