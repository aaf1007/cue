import React, {useMemo, useRef, useState} from 'react';
import {SourceMonitor} from './SourceMonitor.tsx';
import {SourcePoster} from './TimelineMedia.tsx';
import {inView, isNarrowed, revealImport, sortSources, type BinOrder, type BinView} from '../binView.ts';
import type {SourceRange} from '../mediaEdit.ts';
import type {Clip, MediaInfo} from '../../shared/types.ts';
import type {BatchRequest} from '../batchEdit.ts';
import {AddMultiple} from './AddMultiple.tsx';
import {mediaUrl} from '../api.ts';
import {sourceNames} from '../util.ts';
import {IconFolder, IconPlus, IconRefresh} from './icons.tsx';
import '../mediaBin.css';

type Props = {
  picker: React.RefObject<HTMLInputElement | null>;
  project: string;
  media: MediaInfo[];
  unreadable?: string[];
  proxyMsg: string | null;
  selected?: Clip;
  used: Set<string>;
  onPreview?: () => void;
  onAdd: (m: MediaInfo | BatchRequest, range?: SourceRange) => void;
  onProxies: () => void;
  onRefresh: () => void;
};

// 4.6 → "4.6s", 75.3 → "1:15"
const len = (s: number) => {
  const t = Math.max(0, s || 0);
  if (t < 60) return `${t.toFixed(1)}s`;
  const r = Math.round(t);
  return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`;
};

const USAGES = [['all', 'All'], ['used', 'Used'], ['unused', 'Unused']] as const;
const ORDERS = [['default', 'Default'], ['name', 'Name A–Z'], ['nameDesc', 'Name Z–A'], ['shortest', 'Shortest'], ['longest', 'Longest']] as const;

const noMatch = ({query, usage}: BinView): string => {
  if (query.trim()) return `No ${usage === 'all' ? '' : usage + ' '}clips match “${query.trim()}”.`;
  return usage === 'used' ? 'No clips used in this cut yet.' : 'Every clip is already used in this cut.';
};

export const MediaBin: React.FC<Props> = ({picker, project, media, unreadable = [], proxyMsg, selected, used, onPreview, onAdd, onProxies, onRefresh}) => {
  const [view, setView] = useState<BinView>({query: '', usage: 'all', order: 'default'});
  const changeView = (change: Partial<BinView>): void => setView(current => ({...current, ...change}));
  const search = useRef<HTMLInputElement>(null);
  const sorted = useMemo(() => sortSources(media, view.order), [media, view.order]);
  const shown = sorted.filter(item => inView(item.src, used, view));
  const narrowed = isNarrowed(view);
  const nameOf = useMemo(() => sourceNames(media), [media]);
  const [sourceId, setSource] = useState<string | null>(null);
  const source = media.find(item => item.src === sourceId);
  const [progress, setProgress] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const importFiles = async (files: File[]) => {
    if (progress || !files.length) return;
    setErrors([]);
    for (const [index, file] of files.entries()) {
      setProgress('Importing ' + (index + 1) + ' of ' + files.length);
      try {
        const result = await fetch('/api/project/' + encodeURIComponent(project) + '/import?name=' + encodeURIComponent(file.name), {
          method: 'POST', body: file, headers: {'Content-Type': 'application/octet-stream'},
        });
        if (!result.ok) throw new Error((await result.json()).error || 'Import failed');
        const {src}: {src: string} = await result.json();
        setView(current => revealImport(current, view, src, used));
      } catch (error) {
        setErrors(prev => [...prev, file.name + ' · ' + (error instanceof Error ? error.message : String(error))]);
      }
    }
    setProgress('');
    onRefresh();
  };
  const missing = media.filter((m) => !m.proxy).length;
  return (
    <div className={'bin' + (dragging ? ' dropping' : '')}
      onDragOver={e => {if (e.dataTransfer.types.includes('Files')) {e.preventDefault(); setDragging(true);}}}
      onDragLeave={e => {if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);}}
      onDrop={e => {e.preventDefault(); setDragging(false); void importFiles(Array.from(e.dataTransfer.files));}}>
      <div className="bin-head">
        <span className="panel-title">Footage</span>
        <span className="muted small bin-count" role="status">{`${narrowed ? shown.length + ' of ' : ''}${media.length} clip${media.length === 1 ? '' : 's'}`}</span>
        <div className="spacer" />
        <button className="icon-btn" onClick={onRefresh} title="Rescan raw/" aria-label="Rescan raw/">
          <IconRefresh />
        </button>
      </div>
      <input hidden disabled={!!progress} type="file" multiple accept=".mov,.mp4,.m4v,.mkv,.webm" ref={picker}
        onChange={event => {void importFiles(Array.from(event.target.files ?? [])); event.target.value = '';}}/>
      <button className="bin-import" disabled={!!progress} onClick={() => picker.current?.click()}
        title="Copy videos into this project's raw folder and prepare preview copies">
        <IconFolder size={14}/>{progress || 'Import or drop videos'}
      </button>
      <AddMultiple project={project} media={media} selected={selected} used={used} onOpen={onPreview} onInsert={onAdd}/>
      {errors.map((msg, index) => <div role="alert" className="bin-error" key={index}>{msg}</div>)}
      {unreadable.map(file => <div key={file} className="bin-error bin-unreadable" role="status">
        <b>{file.replace(/^raw\//, '')}</b>
        <span>Can’t read this recording. Check the file, then rescan.</span>
      </div>)}
      {source && <SourceMonitor key={source.src + ':' + source.duration} project={project} media={source} selected={selected}
        onPrepare={onProxies} preparing={!!proxyMsg} onClose={() => setSource(null)}
        onInsert={range => {onAdd(source, range); setSource(null);}}/>}
      {missing ? (
        <button className="bin-prep" onClick={onProxies} disabled={!!proxyMsg}>
          {proxyMsg ? proxyMsg : `Prepare ${missing} clip${missing > 1 ? 's' : ''} for preview`}
        </button>
      ) : null}
      {/* One clip needs no finding, unless a filter is still hiding it. */}
      {media.length > (narrowed ? 0 : 1) ? (
        <div className="bin-tools" role="search" aria-label="Footage">
          <input ref={search} type="search" aria-label="Search footage by filename" placeholder="Search filenames" autoComplete="off" spellCheck={false}
            value={view.query} onChange={event => changeView({query: event.target.value})}
            onKeyDown={event => {if (event.key === 'Escape' && !event.nativeEvent.isComposing) changeView({query: ''});}}/>
          <div className="seg" role="group" aria-label="Filter by use in this cut">
            {USAGES.map(([usage, label]) => (
              <button key={usage} className={'seg-word' + (view.usage === usage ? ' on' : '')} aria-pressed={view.usage === usage}
                onClick={() => changeView({usage})}>{label}</button>
            ))}
          </div>
          <select aria-label="Sort footage" title="Sort footage" value={view.order} onChange={event => changeView({order: event.target.value as BinOrder})}>
            {ORDERS.map(([order, label]) => <option key={order} value={order}>{label}</option>)}
          </select>
        </div>
      ) : null}
      {media.length && !shown.length ? (
        <div className="bin-no-match">
          <p>{noMatch(view)}</p>
          <button onClick={event => {
            changeView({query: '', usage: 'all'});
            // This button goes away: from the keyboard, carry on in the search. A mouse click leaves the keys to the editor.
            if (!event.detail) search.current?.focus();
          }}>Show all clips</button>
        </div>
      ) : null}
      <div className="bin-grid">
        {shown.map((m) => (
          <div key={m.src} className="source-tile">
          <button className="bin-item" onClick={() => {onPreview?.(); setSource(m.src);}} title={`${m.src}\n${m.duration.toFixed(1)}s · ${m.width}×${m.height}${m.hdr ? ' · HDR' : ''}${m.proxy ? '' : ' · no proxy'}\nPreview and mark In / Out`}>
            <span className="bin-thumb">
              {m.thumb ? <img loading="lazy" src={mediaUrl(project, m.thumb, m.revision)} alt="" /> :
                <SourcePoster project={project} src={m.src} at={m.duration / 2}/>}
              <span className="bin-len">{len(m.duration)}</span>
              {m.hdr || Math.max(m.width, m.height) >= 3840 ? (
                <span className="bin-tags">
                  {Math.max(m.width, m.height) >= 3840 ? <span className="bin-tag">4K</span> : null}
                  {m.hdr ? <span className="bin-tag hdr">HDR</span> : null}
                </span>
              ) : null}
              {used.has(m.src) && <span className="bin-used" title="Used in this cut">✓</span>}
            </span>
            <span className="name">{nameOf(m.src)}</span>
          </button>
          <button className="bin-add" aria-label={'Quick add ' + m.src} onClick={() => onAdd(m)}
            title="Quick add the first 2.5 seconds"><IconPlus size={12}/></button>
          </div>
        ))}
      </div>
      {!media.length && !unreadable.length ? <p className="muted small bin-none">No clips found yet.</p> : null}
    </div>
  );
};
