import {useEditing} from './EditingContext.tsx';
import React, {useEffect, useId, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {DesktopLibrary} from '../../shared/desktopLibrary.ts';
import {cueMark} from '../../shared/cueMark.ts';
import type {ProjectSummary} from '../../shared/types.ts';
import {IconChevron, IconClose, IconCompose, IconPlay, IconPlus, IconSearch} from '../components/icons.tsx';
import {read, write} from '../workspace.ts';
import {navigationItems, searchNavigation, type VideoLink} from './navigation.ts';
import {PixelIcon} from './PixelArt.tsx';
import './shell.css';

type Props = {
  view: 'agent' | 'timeline' | 'new' | 'library' | 'styles' | 'settings';
  library: DesktopLibrary;
  summaries: ProjectSummary[];
  activeId: string;
  collapsed: boolean;
  showRecents: boolean;
  onToggle: () => void;
  onNew: (projectId?: string) => void;
  onOpen: (videoId: string) => void;
  onLibrary: (projectId?: string) => void;
  onStyles: () => void;
  onSettings: () => void;
  onCreateProject: () => void;
  onRename: (kind: 'project' | 'video', id: string) => void;
};

const shapes = {
  sidebar: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM9 3v18',
  library: 'M3 3h4v18H3zM10 3v18M12 4l4-1 5 17-4 1Z',
  folder: 'M2 18V6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z',
  settings: 'M9.5 5 10 2.6a10 10 0 0 1 4 0l.5 2.4 2.7 1.6 2.3-.8a10 10 0 0 1 2 3.5L19.6 11v2l1.9 1.7a10 10 0 0 1-2 3.5l-2.3-.8-2.7 1.6-.5 2.4a10 10 0 0 1-4 0L9.5 19l-2.7-1.6-2.3.8a10 10 0 0 1-2-3.5L4.4 13v-2L2.5 9.3a10 10 0 0 1 2-3.5l2.3.8ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
};

function SymbolIcon({name}: {name: keyof typeof shapes}): React.ReactElement {
  return <svg width="18.5" height="18.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={shapes[name]} /></svg>;
}

export function Brand({collapsed, onToggle}: Pick<Props, 'collapsed' | 'onToggle'>): React.ReactElement {
  const label = collapsed ? 'Show sidebar' : 'Hide sidebar';
  return <div className="cue-brand" data-collapsed={collapsed}>
    {!collapsed && <div className="cue-wordmark">
      <svg width="22" height="22" viewBox="0 0 28 28" fill="currentColor" aria-hidden="true">
        <path d={cueMark} />
      </svg>
      Cue
    </div>}
    <button type="button" className="cue-icon" aria-label={label} title={label} aria-expanded={!collapsed} onClick={onToggle}>
      <SymbolIcon name="sidebar" />
    </button>
  </div>;
}

const widthKey = 'cue.sidebarWidth';
const minWidth = 200;

// The handle and the sidebar share a grid cell. Change just the column during a drag so the
// editor, its player and the current draft stay mounted.
export function SidebarResizer(): React.ReactElement {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{pointer: number; offset: number} | null>(null);
  const [viewport, setViewport] = useState(window.innerWidth);
  const [preferred, setPreferred] = useState(() => {
    const saved = Number(read(widthKey));
    return Number.isFinite(saved) && saved >= minWidth ? saved : null;
  });
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const maxWidth = Math.min(420, viewport - 780);
  const clamp = (px: number): number => Math.max(minWidth, Math.min(maxWidth, Math.round(px)));
  const width = clamp(dragWidth ?? preferred ?? Math.min(330, viewport * .2));

  useLayoutEffect(() => {
    const resize = (): void => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useLayoutEffect(() => {
    const style = handle.current!.parentElement!.style;
    style.setProperty('--cue-sidebar-width', width + 'px');
    return () => { style.removeProperty('--cue-sidebar-width'); };
  }, [width]);

  function save(next: number | null): void {
    setPreferred(next);
    write(widthKey, next === null ? null : String(next));
  }

  return <div ref={handle} className="cue-sidebar-resize" role="separator" tabIndex={0}
    aria-label="Resize sidebar" aria-orientation="vertical" aria-valuemin={minWidth} aria-valuemax={maxWidth}
    aria-valuenow={width} aria-valuetext={width + ' pixels wide'} title="Drag to resize the sidebar · Double-click to reset"
    onPointerDown={event => {
      if (event.button !== 0 || event.ctrlKey || !event.isPrimary) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {pointer: event.pointerId, offset: event.clientX - width};
    }}
    onPointerMove={event => {
      if (event.pointerId === drag.current?.pointer) setDragWidth(clamp(event.clientX - drag.current.offset));
    }}
    onPointerUp={event => {
      if (event.pointerId === drag.current?.pointer && dragWidth !== null) save(clamp(event.clientX - drag.current.offset));
    }}
    onLostPointerCapture={() => { drag.current = null; setDragWidth(null); }}
    onDoubleClick={() => save(null)}
    onKeyDown={event => {
      const step = event.shiftKey ? 64 : 16;
      switch (event.key) {
        case 'ArrowLeft': save(clamp(width - step)); break;
        case 'ArrowRight': save(clamp(width + step)); break;
        case 'Home': save(minWidth); break;
        case 'End': save(maxWidth); break;
        case 'Enter': save(null); break;
        default: return;
      }
      event.preventDefault();
      event.stopPropagation();
    }} />;
}

type ModalProps = {label: string; className: string; onDismiss: () => void; children: React.ReactNode};

function Modal({label, className, onDismiss, children}: ModalProps): React.ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} closedby="any" aria-label={label} className={className} onCancel={onDismiss}>
    {children}
  </dialog>;
}

type SearchProps = Pick<Props, 'onOpen' | 'onLibrary'> & {
  items: ReturnType<typeof navigationItems>;
  onDismiss: () => void;
};

function Search({items, onOpen, onLibrary, onDismiss}: SearchProps): React.ReactElement {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const results = useMemo(() => searchNavigation(items, query), [items, query]);
  const index = Math.min(selected, results.length - 1);
  const list = useId();
  const active = index < 0 ? undefined : list + '-' + index;
  useLayoutEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({block: 'nearest'});
  }, [active, query]);

  function choose(result: typeof results[number]): void {
    onDismiss();
    if (result.kind === 'project') onLibrary(result.id);
    else onOpen(result.id);
  }

  function onKey(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing || !results.length) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(results[index]);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    setSelected((index + step + results.length) % results.length);
  }

  return <Modal className="cue-nav-search" label="Search videos and projects" onDismiss={onDismiss}>
    <div className="cue-nav-field">
      <IconSearch size={22} />
      <input role="combobox" aria-label="Search videos and projects" aria-controls={list} aria-expanded="true"
        aria-activedescendant={active} aria-autocomplete="list" autoComplete="off" placeholder="Search videos and projects"
        value={query} onChange={event => { setQuery(event.target.value); setSelected(0); }} onKeyDown={onKey} />
      <button type="button" className="cue-icon" aria-label="Close search" onClick={onDismiss}><IconClose size={18} /></button>
    </div>
    <div role="listbox" id={list} aria-label="Search results">
      {results.map((result, i) => <div role="option" key={result.kind + result.id} id={list + '-' + i}
        aria-selected={index === i} onMouseDown={event => event.preventDefault()} onClick={() => choose(result)}>
        {result.kind === 'project' ? <SymbolIcon name="folder" /> : <IconPlay size={18} />}
        <span className="cue-nav-title" title={result.title}>{result.title}</span>
        <small>{result.kind === 'project' ? 'Project' : result.projectTitle + ' · ' + result.duration}</small>
      </div>)}
    </div>
    {!results.length && <p role="status">{query.trim() ? 'No matching videos or projects.' : 'No videos or projects yet.'}</p>}
  </Modal>;
}

function Poster({cover, activeId}: Pick<VideoLink, 'cover'> & {activeId?: string}): React.ReactElement {
  const {setDraftPoster} = useEditing();
  return <span className="cue-nav-poster" data-video={activeId} ref={!cover && activeId ? setDraftPoster : undefined}>
    <IconPlay size={14} />
    {cover && <img key={cover} src={cover} alt="" draggable={false} onError={event => { event.currentTarget.hidden = true; }} />}
  </span>;
}

type VideoProps = Pick<Props, 'onOpen' | 'onRename'> & {video: VideoLink; recent?: boolean; current: boolean};

function Video({video, recent, current, onOpen, onRename}: VideoProps): React.ReactElement {
  const {title, id, projectTitle, duration, cover} = video;
  const label = title + ' · ' + projectTitle + ' · ' + duration;
  return <div className={recent ? 'cue-nav-row cue-recent' : 'cue-nav-row cue-child'}>
    <button type="button" className="cue-nav-link" title={label} aria-label={label} aria-current={current ? 'page' : undefined}
      onClick={() => onOpen(id)}>
      {recent && <Poster cover={cover} activeId={current ? id : undefined} />}
      <span className="cue-nav-info">
        <span className="cue-nav-title">{title}</span>
        <small>{recent && <><span>{projectTitle}</span> · </>}{duration}</small>
      </span>
    </button>
    <button type="button" className="cue-icon cue-nav-rename" aria-label={'Rename video ' + title} title="Rename video"
      onClick={() => onRename('video', id)}><IconCompose /></button>
  </div>;
}

const compact = '(max-width: 1099px)';

export function Navigation(props: Props): React.ReactElement | null {
  if (props.view === 'timeline' || props.view === 'settings') return null;
  return <Sidebar {...props} />;
}

function Sidebar({view, library, summaries, activeId, collapsed, showRecents, onToggle, onNew, onOpen,
  onLibrary, onSettings, onStyles, onCreateProject, onRename}: Props): React.ReactElement {
  const items = useMemo(() => navigationItems(library, summaries, activeId), [library, summaries, activeId]);
  const [expanded, setExpanded] = useState<string>();
  const firstAction = useRef<HTMLButtonElement>(null);
  const [narrow, setNarrow] = useState(() => matchMedia(compact).matches);
  const [drawer, setDrawer] = useState(false);
  const [search, setSearch] = useState(false);

  useLayoutEffect(() => {
    firstAction.current?.scrollIntoView({block: 'nearest'});
  }, [expanded]);

  // Resizing the window must never overwrite the user's sidebar preference.
  useEffect(() => {
    const media = matchMedia(compact);
    const resize = (): void => {
      setNarrow(media.matches);
      setDrawer(false);
    };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);

  function showSearch(): void {
    setDrawer(false);
    setSearch(true);
  }

  useEffect(() => {
    const shortcut = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey) return;
      if (!event.metaKey && !event.ctrlKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'k' && key !== 'n') return;
      if (document.querySelector('dialog[open]:not(.cue-drawer), [role="dialog"]')) return;
      event.preventDefault();
      if (key === 'k') showSearch();
      else {
        setDrawer(false);
        onNew();
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [onNew]);

  const open = (id: string): void => { setDrawer(false); onOpen(id); };
  const rename: Props['onRename'] = (kind, id) => { setDrawer(false); onRename(kind, id); };
  const row = (video: VideoLink, recent = false): React.ReactElement =>
    <Video key={video.id} video={video} recent={recent} current={view === 'agent' && activeId === video.id}
      onOpen={open} onRename={rename} />;

  const editing = useEditing();
  const sidebar = <nav className="cue-sidebar cue-nav" aria-label="Cue"
    onKeyDown={event => { if (!event.metaKey && !event.ctrlKey) event.stopPropagation(); }}>
    <div className="cue-nav-list">
      <button type="button" className="cue-nav-link" aria-keyshortcuts="Meta+N Control+N"
        aria-current={view === 'new' ? 'page' : undefined} onClick={() => { setDrawer(false); onNew(); }}>
        <PixelIcon name="video" />New video<span aria-hidden="true" className="cue-nav-key">⌘N</span>
      </button>
      <button type="button" className="cue-nav-link" aria-current={view === 'library' ? 'page' : undefined}
        onClick={() => { setDrawer(false); onLibrary(); }}><PixelIcon name="library" />Library</button>
      <button type="button" title="Save and reuse typography, colors and visual treatments" className="cue-nav-link" aria-current={view === 'styles' ? 'page' : undefined}
        onClick={() => { setDrawer(false); onStyles(); }}><PixelIcon name="looks" />Saved looks</button>
      <button type="button" className="cue-nav-link" title="Import editing instructions and choose which skills Cue can use"
        aria-haspopup="dialog" onClick={() => {setDrawer(false);editing.manage();}}><PixelIcon name="skills" />Skills</button>
      {showRecents && items.recent.length > 0 && <section aria-label="Recent">
        <h2>Recent</h2>
        {items.recent.map(video => row(video, true))}
      </section>}
      <section aria-label="Projects">
        <h2>Projects
          <button type="button" className="cue-icon" aria-label="New project" title="New project"
            onClick={() => { setDrawer(false); onCreateProject(); }}><IconPlus size={17} /></button>
        </h2>
        {!items.projects.length && <p>No projects yet</p>}
        {items.projects.map(({id, title, videos}) => {
          const shown = expanded === id;
          return <div className="cue-folder" key={id}>
            <div className="cue-nav-row">
              <button type="button" className="cue-nav-link" title={title} aria-label={title} aria-expanded={shown}
                onKeyDown={event => {
                  if (event.key === 'ArrowRight') setExpanded(id);
                  if (shown && event.key === 'ArrowLeft') setExpanded(undefined);
                }}
                onClick={() => setExpanded(shown ? undefined : id)}>
                <PixelIcon name="project" size={23} /><span className="cue-nav-title">{title}</span><IconChevron size={15} />
              </button>
              <button type="button" className="cue-icon cue-nav-rename" aria-label={'Rename project ' + title} title="Rename project"
                onClick={() => rename('project', id)}><IconCompose /></button>
            </div>
            {shown && <div className="cue-nav-children">
              <button type="button" ref={firstAction} className="cue-nav-link" aria-label={'New video in ' + title}
                onClick={() => { setDrawer(false); onNew(id); }}><IconPlus />New video here</button>
              <button type="button" className="cue-nav-link" aria-label={'Open ' + title + ' in Library'}
                onClick={() => { setDrawer(false); onLibrary(id); }}><SymbolIcon name="library" />Open in Library</button>
              {videos.map(video => row(video))}
            </div>}
          </div>;
        })}
      </section>
    </div>
    <div className="cue-nav-footer">
      <button type="button" className="cue-nav-link" onClick={() => { setDrawer(false); onSettings(); }}>
        <SymbolIcon name="settings" />Settings
      </button>
      <button type="button" className="cue-icon" title="Search videos and projects (⌘K)" aria-label="Search videos and projects"
        aria-keyshortcuts="Meta+K Control+K" onClick={showSearch}><IconSearch size={21} /></button>
    </div>
  </nav>;

  return <>
    <Brand collapsed={collapsed || narrow} onToggle={narrow ? () => setDrawer(true) : onToggle} />
    {!narrow && !collapsed && <>{sidebar}<SidebarResizer /></>}
    {narrow && drawer && <Modal label="Navigation" className="cue-drawer" onDismiss={() => setDrawer(false)}>
      <Brand collapsed={false} onToggle={() => setDrawer(false)} />
      {sidebar}
    </Modal>}
    {search && <Search items={items} onDismiss={() => setSearch(false)} onOpen={onOpen} onLibrary={onLibrary} />}
  </>;
}
