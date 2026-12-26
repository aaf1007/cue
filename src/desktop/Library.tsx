import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {DesktopLibrary, DesktopMedia, DesktopProject} from '../../shared/desktopLibrary.ts';
import type {SpokenWord} from '../../shared/captions.ts';
import {mediaUrl} from '../api.ts';
import {
  IconCheck, IconClose, IconDown, IconFrames, IconFullscreen, IconPlay, IconPlus, IconSearch, IconTrash,
  IconSwap, IconUp,
} from '../components/icons.tsx';
import {ACCEPT, isVideo} from '../newProject.ts';
import {moveEdge} from '../sourceRange.ts';
import {read, write} from '../workspace.ts';
import {desktopApi} from './api.ts';
import {
  canPreview, canSelect, clipKey, currentSelection, displayTime, filename, findMoments,
  libraryResults, MediaChanged, previewRange, verifiedMedia, type ClipResult, type MediaUse, type Moment, type Selection, type Sort,
} from './library.ts';
import {usableWords} from './moments.ts';
import './library.css';

function libraryUrl(media: DesktopMedia, asset?: string): string {
  const url = mediaUrl(media.projectId, asset ?? media, media.revision);
  return url + (url.includes('?') ? '&' : '?') + 'view=library';
}

type Props = {
  library: DesktopLibrary;
  initialProjectId?: string;
  onNew: (projectId: string, media: DesktopMedia[]) => void;
  onRefresh: () => Promise<void>;
  onRecover?: (project: DesktopProject) => void;
  onManage: (project: DesktopProject, recording?: DesktopMedia) => void;
  revision: number;
  previewRevision: number;
};

const icons = {
  grid: 'M4 3H20Q21 3 21 4V20Q21 21 20 21H4Q3 21 3 20V4Q3 3 4 3ZM12 3V21M3 12H21',
  list: 'M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13',
  heart: 'M20.8 5.6a5.6 5.6 0 0 0-8-.1l-.8.9-.9-.9a5.6 5.6 0 0 0-8 7.9L12 22l8.8-8.6a5.6 5.6 0 0 0 0-7.8Z',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v6M12 7v.1',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 15v2',
};

function SymbolIcon({name}: {name: keyof typeof icons}): React.ReactElement {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]}/></svg>;
}

function Sheet({title, close, children, busy}: {
  title: string; close: () => void; children: React.ReactNode; busy?: boolean;
}): React.ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="cl-sheet" aria-label={title} closedby="any"
    onCancel={e => busy ? e.preventDefault() : close()}>
    <header><strong title={title}>{title}</strong>
      <button className="cue-icon" aria-label="Close" onClick={close} disabled={busy}><IconClose size={19}/></button>
    </header>
    {children}
  </dialog>;
}

function projectOptions(projects: DesktopProject[]): React.ReactNode {
  return projects.map(({id, title}) => <option key={id} value={id}>{title}</option>);
}

type ImportTarget = {files: File[]; missing?: DesktopMedia};

function ImportSheet({target, projects, projectId, close, done}: {
  target: ImportTarget; projects: DesktopProject[]; projectId: string; close: () => void;
  done: (project: string, message: string) => void;
}): React.ReactElement {
  const {missing} = target;
  const [destination, setDestination] = useState(missing?.projectId ?? projectId);
  const [name, setName] = useState('');
  const [files, setFiles] = useState(target.files);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  const invalid = files.some(file => !isVideo(file.name));
  const ready = !progress && files.length > 0 && !invalid && (destination || name.trim());

  async function save(): Promise<void> {
    if (!ready || pending.current) return;
    const {signal} = pending.current = new AbortController();
    let id = destination;
    let count = 0;
    setError('');
    try {
      setProgress(missing ? 'Checking source…' : 'Preparing import…');
      if (missing) {
        const current = verifiedMedia(id, await desktopApi.media(id, signal));
        signal.throwIfAborted();
        if (!current.some(item => item.id === missing.id && item.missing && item.src === missing.src)) throw new MediaChanged();
        await desktopApi.relink(id, missing.id, files[0]);
      } else {
        if (!id) id = (await desktopApi.createProject(name.trim())).id;
        for (const file of files) {
          signal.throwIfAborted();
          setProgress('Importing ' + (count + 1) + ' of ' + files.length + '…');
          await desktopApi.importMedia(id, file, signal);
          count++;
        }
      }
      if (!signal.aborted) done(id, '');
    } catch (cause) {
      if (signal.aborted) return;
      const reason = cause instanceof Error ? cause.message : 'Check the source file and try again.';
      if (count || id !== destination) {
        done(id, 'Imported ' + count + ' of ' + files.length + '. ' + reason);
        return;
      }
      setError(reason);
      setProgress('');
      pending.current = null;
    }
  }

  return <Sheet title={missing ? 'Relink source' : 'Import footage'} close={close} busy={!!progress}>
    <form onSubmit={event => {event.preventDefault(); void save();}}>
      {missing ? <p>Choose the original file for <b>{filename(missing)}</b>. Relinking repairs this source across its project.</p> :
        <><label>Project<select aria-label="Import project" value={destination} disabled={!!progress}
          onChange={event => setDestination(event.target.value)}>
          <option value="">New project</option>{projectOptions(projects)}
        </select></label>
        {!destination && <label>Project name<input required maxLength={255} value={name} autoFocus disabled={!!progress}
          onChange={event => setName(event.target.value)} /></label>}</>}
      <input hidden ref={picker} type="file" accept={ACCEPT} multiple={!missing}
        onChange={event => {setFiles(Array.from(event.target.files ?? [])); setError(''); event.target.value = '';}}/>
      <div className="cl-files"><button type="button" className="cue-pill" onClick={() => picker.current?.click()} disabled={!!progress}>
        {missing ? 'Choose original' : 'Choose files'}</button>
        {files.length > 0 ? <span title={files.map(f => f.name).join('\n')}>{files.length === 1 ? files[0].name : files.length + ' files'}</span> :
          <span> MOV, MP4, M4V, MKV or WebM</span>}</div>
      {(invalid || error) && <p role="alert">{invalid ? 'Choose only supported video files.' : error}</p>}
      <footer><span role="status">{progress}</span>
        <button type="submit" className="cue-pill cue-primary" disabled={!ready}>{missing ? 'Relink' : destination ? 'Import' : 'Create and import'}</button>
      </footer>
    </form>
  </Sheet>;
}

const favoritesKey = 'cue.library.favorites';
function loadFavorites(): Set<string> {
  try {
    const saved: unknown = JSON.parse(read(favoritesKey) ?? '[]');
    if (Array.isArray(saved)) return new Set(saved.filter(item => typeof item === 'string'));
  } catch { /* A damaged preference must not block the library. */ }
  return new Set();
}

export function Library(props: Props): React.ReactElement {
  return <LibraryView key={props.initialProjectId ?? ''} {...props}/>;
}

function LibraryView({library, initialProjectId, onNew, onRefresh, onRecover, onManage, revision, previewRevision}: Props): React.ReactElement {
  const [projectId, setProject] = useState(initialProjectId ?? '');
  const [query, setQuery] = useState('');
  const [favorites, setFavorites] = useState(loadFavorites);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [sort, setSort] = useState<Sort>('newest');
  const [list, setList] = useState(false);
  const [notice, setNotice] = useState('');
  const [generation, setGeneration] = useState(0);
  const [target, setTarget] = useState<ImportTarget>();
  const [chooseRemoved, setChooseRemoved] = useState(false);
  const [drag, setDrag] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const projects = library.projects.filter(project => !projectId || project.id === projectId);
  const available = projects.filter(project => !project.damage);
  const affected = new Set(library.videos.filter(video => video.damage).map(video => video.projectId));
  const needsRecovery = projects.filter(project => project.damage || affected.has(project.id));
  const unavailable = projectId ? [] : library.unavailable ?? [];
  const reload = useCallback((message = '') => {
    setNotice(message);
    setGeneration(n => n + 1);
  }, []);
  const changed = useCallback(() => reload(new MediaChanged().message), [reload]);
  const clearFilters = (): void => {setOnlyFavorites(false); setQuery('');};
  const choose = (id: string): void => {setProject(id); setNotice('');};
  const nextImport = (): void => setTarget({files: []});
  const imported = (id: string, error: string): void => {
    setTarget(undefined);
    clearFilters();
    choose(id);
    reload(error);
    void onRefresh().catch(() => setNotice('Couldn’t refresh projects. Reopen Library to try again.'));
  };
  function toggleFavorite(key: string): void {
    const next = new Set(favorites);
    if (!next.delete(key)) next.add(key);
    write(favoritesKey, JSON.stringify([...next]));
    setFavorites(next);
  }

  useEffect(() => {
    const find = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() === 'f' && (event.metaKey || event.ctrlKey) && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        search.current?.select();
      }
    };
    window.addEventListener('keydown', find);
    return () => window.removeEventListener('keydown', find);
  }, []);

  // A changed project set or privacy revision must retire every old player, word and request in the same commit.
  const scope = JSON.stringify([projectId, available.map(p => p.id), revision, generation]);
  return <>
    <header className="cue-bar cl-header">
      <h1>Library</h1><span aria-hidden="true">/</span>
      <select aria-label="Filter by project" value={projectId} onChange={event => choose(event.target.value)}>
        <option value="">All projects</option>{projectOptions(library.projects)}
        {projectId && !projects.length && <option value={projectId}>Unavailable project</option>}
      </select>
      <label className="cl-search"><IconSearch size={18}/>
        <input ref={search} type="search" aria-label="Search clips and transcripts" placeholder="Search clips and transcripts"
          value={query} spellCheck={false} onChange={event => setQuery(event.target.value)}/>
        {query && <button className="cue-icon" aria-label="Clear search" onClick={() => {setQuery('');search.current?.focus();}}><IconClose/></button>}
      </label>
      <button className="cue-pill cue-primary" onClick={nextImport} aria-label="Import"><IconPlus size={18}/><span>Import</span></button>
    </header>
    <main className="cue-page cue-panel cl-library" onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDrag(true);
    }} onDragLeave={event => {if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrag(false);}}
      onDrop={event => {
        event.preventDefault();
        setDrag(false);
        if (!target && event.dataTransfer.files.length) setTarget({files: Array.from(event.dataTransfer.files)});
      }}>
      <div className="cl-toolbar">
        <div className="cl-tabs">
          <button aria-pressed={!onlyFavorites} onClick={() => setOnlyFavorites(false)}>All clips</button>
          <button aria-pressed={onlyFavorites} onClick={() => setOnlyFavorites(true)}><SymbolIcon name="heart"/>Favorites</button>
        </div>
        {available.length > 0 && <button className="cue-icon cl-removed" type="button"
          aria-label="Removed recordings" title="Removed recordings"
          onClick={() => available.length === 1 ? onManage(available[0]) : setChooseRemoved(true)}>
          <IconTrash size={17}/>
        </button>}
        <label className="cl-sort"><IconSwap/>
          <select value={sort} aria-label="Sort clips" onChange={event => setSort(event.target.value as Sort)}>
            <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
            <option value="name">File name</option><option value="longest">Longest first</option>
          </select>
        </label>
        <div className="cl-tabs cl-view">
          <button aria-label="Grid view" title="Grid view" aria-pressed={!list} onClick={() => setList(false)}><SymbolIcon name="grid"/></button>
          <button aria-label="List view" title="List view" aria-pressed={list} onClick={() => setList(true)}><SymbolIcon name="list"/></button>
        </div>
      </div>
      {notice && <div className="cl-notice" role="alert">{notice}<button className="cue-icon" aria-label="Dismiss" onClick={() => setNotice('')}><IconClose/></button></div>}
      {(needsRecovery.length > 0 || unavailable.length > 0) && <section className="cl-damage" aria-label="Project recovery">
        {needsRecovery.map(project => <div className="cl-notice" key={project.id}>
          <span><strong>{project.title}</strong> · {project.damage?.message ?? 'A video needs recovery. Other videos are available.'}</span>
          {onRecover && <button className="cue-pill" onClick={() => onRecover(project)}>Review recovery</button>}
        </div>)}
        {unavailable.map(({id, damage}) => <div className="cl-notice" key={id}>
          <span><strong>{id}</strong> · {damage.message}</span>
        </div>)}
      </section>}
      {projectId && !projects.length ? <div className="cl-empty"><strong>Project unavailable</strong>
        <button className="cue-pill" onClick={() => choose('')}>Show all projects</button></div> :
        projects.length > 0 && !available.length ? <div className="cl-empty">Footage is closed until recovery.</div> :
        <div className="cl-shelf" key={scope}>
          <Shelf projects={available} previewRevision={previewRevision} query={query.trim()} sort={sort} list={list} favorites={favorites}
            onlyFavorites={onlyFavorites} onFavorite={toggleFavorite} clearFilters={clearFilters} onNew={onNew}
            onImport={nextImport} onRelink={missing => setTarget({missing, files: []})} onManage={onManage}
            busy={!!target || chooseRemoved} retry={reload} changed={changed}/>
        </div>}
      {target && <ImportSheet key={target.missing ? 'relink-' + scope : 'import'} target={target} projectId={available[0]?.id === projectId ? projectId : ''}
        projects={library.projects.filter(project => !project.damage)} close={() => setTarget(undefined)} done={imported}/>}
      {chooseRemoved && <Sheet title="Removed recordings" close={() => setChooseRemoved(false)}>
        <p>Choose a project to open its recovery folder.</p>
        <div className="cl-recovery-projects">{available.map(row => <button type="button" className="cue-pill" key={row.id}
          onClick={() => {setChooseRemoved(false); onManage(row);}}>{row.title}</button>)}</div>
      </Sheet>}
      {drag && <div className="cl-drop">Drop clips to import</div>}
    </main>
  </>;
}

async function fresh(clips: DesktopMedia[], signal: AbortSignal, purpose: MediaUse = 'preview'): Promise<DesktopMedia[]> {
  const id = clips[0].projectId;
  const current = await desktopApi.media(id, signal);
  signal.throwIfAborted();
  return currentSelection(clips.map(clipKey), current, clips, purpose);
}

type Words = Map<string, SpokenWord[]>;
type ShelfProps = {
  projects: DesktopProject[];
  previewRevision: number;
  query: string;
  sort: Sort;
  list: boolean;
  favorites: Set<string>;
  onlyFavorites: boolean;
  onFavorite: (key: string) => void;
  clearFilters: () => void;
  onNew: Props['onNew'];
  onImport: () => void;
  onRelink: (missing: DesktopMedia) => void;
  onManage: Props['onManage'];
  busy: boolean;
  retry: () => void;
  changed: () => void;
};

function Shelf(props: ShelfProps): React.ReactElement {
  const [data, setData] = useState<{clips: DesktopMedia[]; failed: string[]; sources: string}>();
  useLayoutEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    const requests = props.projects.map(async ({id}) => verifiedMedia(id, await desktopApi.media(id, signal)));
    void Promise.allSettled(requests).then(rows => {
      if (signal.aborted) return;
      const clips = rows.flatMap(row => row.status === 'fulfilled' ? row.value : []);
      const failed = rows.flatMap((row, i) => row.status === 'rejected' ? [props.projects[i].title] : []);
      // A new poster can refresh in place. If the originals or permissions
      // changed too, retire the previous selection and its private results.
      const sources = JSON.stringify(clips.map(clip => [clip.projectId, clip.id, clip.src, clip.sourceRevision,
        clip.sourceRevision ? null : clip.revision, clip.protected, clip.missing, canSelect(clip)]));
      setData({clips, failed, sources});
    });
    return () => controller.abort();
  }, [props.previewRevision]); // A project or privacy change remounts the whole shelf.
  if (!data) return <div className="cl-empty" role="status">Loading footage…</div>;
  return <>
    {!!data.failed.length && <div className={data.clips.length ? 'cl-notice' : 'cl-empty'} role="alert">
      Couldn’t open footage in {data.failed.join(', ')}.
      <button className="cue-pill" onClick={() => props.retry()}>Retry</button>
    </div>}
    {(!!data.clips.length || !data.failed.length) && <Collection key={data.sources} {...props} clips={data.clips}/>}
  </>;
}

// Read only available words. Recheck the source set before requesting text and before displaying any response.
function useTranscripts(clips: DesktopMedia[], searching: boolean, changed: () => void): {
  words: Words; status: string; update: () => void;
} {
  const [words, setWords] = useState<Words>(new Map());
  const [status, setStatus] = useState('');
  const [version, setVersion] = useState(0);
  useLayoutEffect(() => {
    setWords(new Map());
    if (!searching) {
      setStatus('');
      return;
    }
    const controller = new AbortController();
    const {signal} = controller;
    setStatus('Searching available transcripts…');
    async function readWords(): Promise<void> {
      const next: Words = new Map();
      let failed = false;
      const groups = new Map<string, DesktopMedia[]>();
      for (const clip of clips) {
        if (!canPreview(clip)) continue;
        const group = groups.get(clip.projectId) ?? [];
        group.push(clip);
        groups.set(clip.projectId, group);
      }
      for (const group of groups.values()) {
        await fresh(group, signal);
        for (const clip of group) {
          signal.throwIfAborted();
          try {
            const result = await desktopApi.transcript(clip.projectId, clip.id, {action: 'cached', signal});
            if (result.length) next.set(clipKey(clip), result);
          } catch {
            failed = true;
          }
        }
        signal.throwIfAborted();
        await fresh(group, signal);
      }
      if (!signal.aborted) {
        setWords(next);
        setStatus(failed ? 'Some transcripts couldn’t be read.' : '');
      }
    }
    void readWords().catch(error => {
      if (signal.aborted) return;
      if (error instanceof MediaChanged) changed();
      else setStatus('Couldn’t check transcript access.');
    });
    return () => controller.abort();
  }, [clips, searching, version, changed]);
  return {words, status, update: () => setVersion(v => v + 1)};
}

function Collection({projects, clips, query, sort, list, favorites, onlyFavorites, onFavorite, clearFilters, onNew,
  onImport, onRelink, onManage, busy, changed}: ShelfProps & {clips: DesktopMedia[]}): React.ReactElement {
  const [keys, setKeys] = useState<Selection>([]);
  const [skim, setSkim] = useState('');
  const [inspect, setInspect] = useState<DesktopMedia>();
  const [panel, setPanel] = useState<'help' | 'order' | 'words'>();
  const [checking, setChecking] = useState(false);
  const [handoffError, setHandoffError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  const transcript = useTranscripts(clips, !!query, changed);
  const results = useMemo(() => libraryResults({clips, query, sort, favorites: onlyFavorites ? favorites : undefined,
    transcripts: transcript.words}), [clips, query, sort, onlyFavorites, favorites, transcript.words]);
  const byKey = useMemo(() => new Map(clips.map(clip => [clipKey(clip), clip])), [clips]);
  const titles = new Map(projects.map(p => [p.id, p.title]));
  const selected = keys.map(key => byKey.get(key)!);
  const project = selected[0]?.projectId;
  const projectCount = new Set(results.map(r => r.clip.projectId)).size;
  const hasProtected = selected.some(clip => clip.protected);
  const localClip = selected.length === 1 && selected[0].protected && canSelect(selected[0]) ? selected[0] : undefined;
  const enabled = (clip: DesktopMedia): boolean => !checking && canSelect(clip) && (!project || project === clip.projectId);
  const toggle = (clip: DesktopMedia): void => {
    if (!enabled(clip)) return;
    if (panel === 'words') setPanel(undefined);
    setHandoffError('');
    const key = clipKey(clip);
    setKeys(old => old.includes(key) ? old.filter(id => id !== key) : [...old, key]);
  };
  const preview = (clip: DesktopMedia): void => {
    if (!canPreview(clip)) return;
    setSkim('');
    setInspect(clip);
  };

  async function handoff(): Promise<void> {
    if (pending.current || !selected.length) return;
    const {signal} = pending.current = new AbortController();
    setChecking(true);
    setHandoffError('');
    try {
      const current = await fresh(selected, signal, 'attach');
      if (!signal.aborted) onNew(project, current);
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof MediaChanged) changed();
      else setHandoffError(cause instanceof Error ? cause.message : 'Couldn’t check the selected footage. Try again.');
    } finally {
      pending.current = null;
      if (!signal.aborted) setChecking(false);
    }
  }

  const clear = (): void => {setPanel(undefined); setKeys([]); setHandoffError('');};
  const filtered = !!query || onlyFavorites;
  return <>
    {transcript.status && <div className="cl-notice" role="status">{transcript.status}</div>}
    {handoffError && <div className="cl-notice" role="alert">{handoffError}</div>}
    {hasProtected && <div className="cl-notice" role="status"><SymbolIcon name="lock"/>
      Protected footage attaches by name only. Start with an empty timeline and cover protected frames in the editor.
      {localClip && <button className="cue-pill" disabled={checking} onClick={() => setPanel('words')}>Search words locally</button>}
    </div>}
    <div className="cl-scroll" key={JSON.stringify([query, onlyFavorites, sort])}>
      {results.length ? <div className={list ? 'cl-grid cl-list' : 'cl-grid'}>
        {results.map(result => {
          const {clip} = result;
          const key = clipKey(clip);
          return <ClipCard key={key} result={result} title={titles.get(clip.projectId)!} favorite={favorites.has(key)}
            index={keys.indexOf(key)} enabled={enabled(clip)} toggle={() => toggle(clip)} onFavorite={() => onFavorite(key)}
            active={skim === key && !busy && !inspect && !panel} onSkim={active => setSkim(active ? key : '')}
            preview={() => preview(clip)} relink={() => onRelink(clip)} changed={changed}
            manage={() => onManage(projects.find(project => project.id === clip.projectId)!, clip)}/>;
        })}
      </div> : <div className="cl-empty" role="status">
        {query ? <IconSearch size={30}/> : onlyFavorites ? <SymbolIcon name="heart"/> : <IconFrames size={30}/>}
        <strong>{query ? 'No matching clips' : onlyFavorites ? 'No favorites here' : 'No footage yet'}</strong>
        {query && <span>Try another filename or phrase, or clear filters to choose a range by hand.</span>}
        <button className="cue-pill" onClick={filtered ? clearFilters : onImport}>{filtered ? 'Clear filters' : 'Add footage'}</button>
      </div>}
    </div>
    <footer className="cl-footer">
      {keys.length ? <>
        <button className="cue-icon" aria-label="Clear selection" onClick={clear} disabled={checking}><IconClose size={18}/></button>
        <button className="cl-order" onClick={() => setPanel('order')} disabled={checking} title="Review clip order">
          <span>{keys.length} selected</span><span>{titles.get(project)}</span>
        </button>
        <button className="cue-pill cue-primary" disabled={checking} onClick={() => void handoff()}><IconPlus/>{checking ? 'Checking…' : 'New video'}</button>
      </> : <>
        <span>{results.length} clip{results.length === 1 ? '' : 's'} · {projectCount} project{projectCount === 1 ? '' : 's'}</span>
        <button className="cue-icon" aria-label="Library help" onClick={() => setPanel('help')}><SymbolIcon name="info"/></button>
      </>}
    </footer>
    {panel === 'words' && localClip && <LocalWords clip={localClip} changed={changed} close={() => setPanel(undefined)}/>}
    {panel === 'help' && <Sheet title="Browse your footage" close={() => setPanel(undefined)}>
      <p>Move across a clip or focus it and use ← and → to skim. Press Space or click its name to preview.</p>
      <p>Click clips or press Enter to select them in order. Each video uses one project. Click the selection count to change the order.</p>
      <p>Search filenames and available transcripts with ⌘F. Open a preview to transcribe on this Mac or mark times manually.</p>
    </Sheet>}
    {panel === 'order' && <Sheet title={'Selected in ' + titles.get(project)} close={() => setPanel(undefined)}>
      {selected.map((clip, i) => <div key={clipKey(clip)} className="cl-order-row">
        <span>{i + 1}. {filename(clip)}</span>
        {[-1, 1].map(step => <button key={step} className="cue-icon" disabled={!selected[i + step]}
          aria-label={'Move ' + filename(clip) + (step < 0 ? ' earlier' : ' later')} onClick={() => {
            const next = [...keys];
            next.splice(i + step, 0, ...next.splice(i, 1));
            setKeys(next);
          }}>{step < 0 ? <IconUp/> : <IconDown/>}</button>)}
        <button className="cue-icon" aria-label={'Remove ' + filename(clip)} onClick={() => keys.length === 1 ? clear() : toggle(clip)}><IconClose/></button>
      </div>)}
    </Sheet>}
    {inspect && <Inspector clip={inspect} projectTitle={titles.get(inspect.projectId)!}
      selected={keys.includes(clipKey(inspect))} enabled={enabled(inspect)} query={query} changed={changed}
      onTranscribed={transcript.update} close={() => setInspect(undefined)} select={() => {toggle(inspect);setInspect(undefined);}}/>}
  </>;
}

type PreviewProps = {clip: DesktopMedia; changed: () => void};

function usePreview({clip, changed}: PreviewProps, delay = 0): DesktopMedia | undefined {
  const [checked, setChecked] = useState<DesktopMedia>();
  useLayoutEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    if (!canPreview(clip)) return;
    const timer = window.setTimeout(() => {
      void fresh([clip], signal).then(([current]) => {
        if (!signal.aborted && canPreview(current)) setChecked(current);
      }).catch(() => {if (!signal.aborted) changed();});
    }, delay);
    return () => {clearTimeout(timer); controller.abort();};
  }, [clip, changed, delay]);
  return checked;
}

function Skim({clip, changed, at}: PreviewProps & {at: number}): React.ReactElement | null {
  const media = usePreview({clip, changed}, 85);
  const ref = useRef<HTMLVideoElement>(null);
  useLayoutEffect(() => {
    const video = ref.current;
    if (!video) return;
    const frame = requestAnimationFrame(() => {video.currentTime = at;});
    return () => cancelAnimationFrame(frame);
  }, [at, media]);
  if (!media) return null;
  return <video ref={ref} muted playsInline src={libraryUrl(media)}
    onLoadedMetadata={event => {event.currentTarget.currentTime = at;}} onError={event => {event.currentTarget.hidden = true;}}/>;
}

function Excerpt({hit, range}: {hit: Moment; range?: boolean}): React.ReactElement {
  return <><time>{range ? displayTime(hit.from, 'precise') + ' – ' + displayTime(hit.to, 'precise') : displayTime(hit.from)}</time>
    <span>{hit.before} <mark>{hit.text}</mark> {hit.after}</span></>;
}

const speechDisclosure = 'Optional English transcription requires Apple silicon and macOS 26 or later. Apple may download a language model. The recording stays on this Mac.';

// Keep protected words and the query inside this sheet, separate from Library search and video creation.
function LocalWords({clip, changed, close}: PreviewProps & {close: () => void}): React.ReactElement {
  const [words, setWords] = useState<SpokenWord[]>([]);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(60);
  const [action, setAction] = useState<'cached' | 'transcribe'>('cached');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);

  async function load(request: 'cached' | 'transcribe'): Promise<void> {
    pending.current?.abort();
    const {signal} = pending.current = new AbortController();
    setAction(request);
    setLoading(true);
    setError('');
    try {
      await fresh([clip], signal, 'words');
      signal.throwIfAborted();
      const result = await desktopApi.localWords(clip.projectId, clip.id, {action: request, signal});
      signal.throwIfAborted();
      await fresh([clip], signal, 'words');
      if (signal.aborted) return;
      const timed = usableWords(result, clip.duration);
      if (result.length && !timed.length) setError('The word times are unreliable. Check the recording in the editor.');
      setWords(timed);
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof MediaChanged) changed();
      else setError(cause instanceof Error ? cause.message : 'Couldn’t read words. Check speech support and try again.');
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  useLayoutEffect(() => {
    void load('cached');
    return () => pending.current?.abort();
  }, [clip.projectId, clip.id]); // Collection is keyed by verified originals and protection status.

  const matches = useMemo(() => findMoments(words, query), [words, query]);
  return <Sheet title={'Search words locally · ' + filename(clip)} close={close}>
    <p className="cl-facts">Protected recording · Text only. These words stay out of chat and Library search.</p>
    {loading ? <p role="status">{action === 'cached' ? 'Reading available words…' : 'Transcribing on this Mac…'}</p> :
      words.length ? <>
        <label className="cl-search"><IconSearch size={18}/>
          <input type="search" aria-label="Search spoken words" placeholder="Search spoken words" autoFocus
            autoComplete="off" spellCheck={false} autoCorrect="off" value={query}
            onChange={event => {setQuery(event.target.value); setLimit(60);}}/>
        </label>
        <p role="status">{!query.trim() ? 'Search for a word or phrase to see source times.' :
          !matches.length ? 'No matches. Try another phrase.' :
          matches.length + (matches.length === 1 ? ' match' : ' matches') + ' · Source times'}</p>
        <div className="cl-lines" key={query}>{matches.slice(0, limit).map((hit, i) =>
          <div className="cl-match" key={i}><Excerpt hit={hit} range/></div>)}
          {matches.length > limit && <button className="cue-pill" onClick={() => setLimit(limit + 60)}>Show more</button>}
        </div>
      </> : <div className="cl-speech">
        {error ? <p role="alert">{error}</p> :
          <p role="status">{action === 'cached' ? 'No saved words for this recording.' : 'No timed words found. You can still edit manually.'}</p>}
        {error && action === 'cached' ? <button className="cue-pill" onClick={() => void load('cached')}>Retry</button> :
          <><p>{speechDisclosure}</p>
            <button className="cue-pill" onClick={() => void load('transcribe')}>Transcribe on this Mac</button></>}
      </div>}
  </Sheet>;
}

type CardProps = {
  result: ClipResult;
  title: string;
  index: number;
  favorite: boolean;
  enabled: boolean;
  active: boolean;
  onSkim: (active: boolean) => void;
  toggle: () => void;
  preview: () => void;
  relink: () => void;
  manage: () => void;
  onFavorite: () => void;
  changed: () => void;
};

function ClipCard({result: {clip, moments}, title, index, favorite, enabled, active, onSkim, toggle, preview,
  relink, manage, onFavorite, changed}: CardProps): React.ReactElement {
  const [at, setAt] = useState(0);
  const name = filename(clip);
  const playable = canPreview(clip);
  const available = canSelect(clip);
  const label = clip.missing ? 'Missing source' : clip.protected ? 'Protected' : 'Unavailable';
  const hint = !available ? label : !enabled ? 'Clear the selection to choose a different project' : playable ?
    'Click to select · ← → to skim · Space to preview' : 'Attach by name to an empty video. Cover protected frames in the editor.';
  const seek = (time: number): void => {
    if (!playable) return;
    setAt(Math.max(0, Math.min(clip.duration - .01, time)));
    if (!active) onSkim(true);
  };
  return <article className="cl-clip" aria-label={name + ' · ' + title}>
    <div className="cl-frame" onPointerLeave={() => {if (active) onSkim(false);}}>
      <button className="cl-still" aria-label={'Select ' + name} title={hint} aria-pressed={index >= 0} aria-disabled={!enabled}
        disabled={!available} onClick={toggle}
        onPointerMove={event => {
          if (!playable || event.pointerType === 'touch') return;
          const box = event.currentTarget.getBoundingClientRect();
          seek(clip.duration * (event.clientX - box.left) / box.width);
        }}
        onBlur={() => {if (active) onSkim(false);}}
        onKeyDown={event => {
          if (!playable) return;
          if (event.key === ' ') {
            event.preventDefault();
            preview();
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            seek((active ? at : 0) + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 5 : 1));
          }
        }}>
        {playable ? <>
          <IconFrames size={26}/>
          {clip.thumb && <img src={libraryUrl(clip, clip.thumb)} alt="" loading="lazy" draggable={false}
            onError={event => {event.currentTarget.hidden = true;}}/>}
          {active && <Skim clip={clip} changed={changed} at={at}/>}
          <time>{displayTime(active ? at : clip.duration)}</time>
          {active && <span className="cl-track"><span style={{width: (at / clip.duration * 100) + '%'}}/></span>}
        </> : <span className="cl-locked">{clip.protected ? <SymbolIcon name="lock"/> : <IconFrames/>}{label}</span>}
        {enabled && <span className="cl-number">{index >= 0 ? index + 1 : ''}</span>}
      </button>
      <button className="cl-fav" title={favorite ? 'Remove from favorites' : 'Add to favorites'}
        aria-label={'Favorite ' + name} aria-pressed={favorite} onClick={onFavorite}><SymbolIcon name="heart"/></button>
      {playable && <button className="cl-peek" aria-label={'Preview ' + name} title="Preview" onClick={preview}><IconFullscreen/></button>}
    </div>
    <div className="cl-meta">
      {playable ? <button title={name} aria-label={'Inspect ' + name} onClick={preview}>{name.replace(/\.[^.]+$/, '')}</button> :
        <strong title={name}>{name}</strong>}
      <span title={title}>{title}</span>
      {!clip.unverified && <button type="button" className="cl-manage" aria-label={'Review usage of ' + name}
        onClick={manage} title="Review usage and removal"><SymbolIcon name="info"/></button>}
      {clip.unverified ? <span className="cl-relink" title="The original was missing during import. Import a replacement and swap the shot in the editor.">Original unavailable at import</span>
        : clip.missing && <button className="cl-relink" onClick={relink} aria-label={'Relink ' + name}>Relink source</button>}
      {moments.length > 0 && <button className="cl-match" onClick={preview}><Excerpt hit={moments[0]}/>
        {moments.length > 1 && <small>+{moments.length - 1}</small>}</button>}
    </div>
  </article>;
}

type InspectorProps = PreviewProps & {
  projectTitle: string;
  selected: boolean;
  enabled: boolean;
  query: string;
  onTranscribed: () => void;
  close: () => void;
  select: () => void;
};

function Inspector({clip, projectTitle, selected, enabled, query, changed, onTranscribed, close, select}: InspectorProps): React.ReactElement {
  const media = usePreview({clip, changed});
  const player = useRef<HTMLVideoElement>(null);
  const [words, setWords] = useState<SpokenWord[]>([]);
  const [state, setState] = useState<'reading' | 'ready' | 'working' | 'failed' | 'silent'>('reading');
  const [limit, setLimit] = useState(60);
  const [range, setRange] = useState(previewRange(clip.duration));
  const [error, setError] = useState('');
  const playing = useRef(false);
  const pending = useRef<AbortController | null>(null);

  function jump(hit: Moment): void {
    const el = player.current;
    playing.current = false;
    el?.pause();
    if (el) el.currentTime = hit.from;
    setRange(previewRange(clip.duration, hit));
  }

  async function transcript(source: DesktopMedia, action: 'cached' | 'transcribe'): Promise<void> {
    const {signal} = pending.current = new AbortController();
    setState(action === 'cached' ? 'reading' : 'working');
    try {
      if (action === 'transcribe') await fresh([source], signal);
      signal.throwIfAborted();
      const result = await desktopApi.transcript(source.projectId, source.id, {action, signal});
      signal.throwIfAborted();
      await fresh([source], signal);
      if (signal.aborted) return;
      setWords(result);
      setState(action === 'transcribe' && !result.length ? 'silent' : 'ready');
      const first = findMoments(result, query).find(hit => hit.to <= source.duration);
      if (first) jump(first);
      if (action === 'transcribe') onTranscribed();
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof MediaChanged) changed();
      else setState('failed');
    }
  }

  useLayoutEffect(() => {
    if (media) void transcript(media, 'cached');
    return () => pending.current?.abort();
  }, [media]);

  function mark(edge: 'in' | 'out'): void {
    const el = player.current;
    if (!el) return;
    el.pause();
    playing.current = false;
    const next = moveEdge({start: range.from, end: range.to}, edge, el.currentTime, clip.duration);
    setRange({from: next.start, to: next.end});
  }

  function play(): void {
    const el = player.current;
    if (!el) return;
    el.currentTime = range.from;
    playing.current = true;
    void el.play().catch(cause => {
      if (cause.name !== 'AbortError') setError('Couldn’t play this clip. Try again or check the original file.');
    });
  }
  useEffect(() => {
    const el = player.current;
    if (!el) return;
    let frame = 0;
    const check = (): void => {
      if (playing.current && !el.seeking && el.currentTime >= range.to) {
        playing.current = false;
        el.pause();
        el.currentTime = range.to;
      }
      frame = el.requestVideoFrameCallback(check);
    };
    frame = el.requestVideoFrameCallback(check);
    return () => el.cancelVideoFrameCallback(frame);
  }, [range.to, media]);

  const matches = useMemo(() => findMoments(words, query).filter(hit => hit.to <= clip.duration), [words, query, clip.duration]);
  const lines = matches.length ? matches : words;
  return <Sheet title={filename(clip)} close={close}>
    {media ? <>
      <video className="cl-player" ref={player} controls playsInline src={libraryUrl(media)}
        onPause={() => {playing.current = false;}} onError={() => setError('This source couldn’t play. Check the file or try again when a preview is available.')}/>
      {error && <p role="alert">{error}</p>}
      <div className="cl-facts">{projectTitle} · {clip.width} × {clip.height} · {displayTime(clip.duration)}</div>
      <div className="cl-range">
        <time>{displayTime(range.from, 'precise')} – {displayTime(range.to, 'precise')}</time>
        <button className="cue-pill" disabled={!!error} onClick={play}><IconPlay/>Play range</button>
        <button className="cue-pill" disabled={!!error} onClick={() => mark('in')}>Mark start</button>
        <button className="cue-pill" disabled={!!error} onClick={() => mark('out')}>Mark end</button>
      </div>
      {lines.length ? <>
        <h3>{matches.length ? matches.length + (matches.length === 1 ? ' match' : ' matches') : 'Transcript'}</h3>
        <div className="cl-lines">{lines.slice(0, limit).map((word, i) => {
          const hit = matches[i] ?? {before: '', after: '', ...word, sentenceEnd: word.to};
          return <button key={i} className="cl-match" aria-pressed={range.from === hit.from} onClick={() => jump(hit)}><Excerpt hit={hit}/></button>;
        })}
        {lines.length > limit && <button className="cue-pill" onClick={() => setLimit(limit + 60)}>Show more</button>}</div>
      </> : state === 'reading' || state === 'working' ?
        <p role="status">{state === 'working' ? 'Transcribing on this Mac…' : 'Reading available words…'}</p> :
        <div className="cl-speech">
          {state === 'failed' && <p role="alert">Speech unavailable. Check speech support and language downloads, or mark a range manually.</p>}
          {state === 'silent' && <p role="status">No timed words found. You can still mark a range by ear.</p>}
          <p>{speechDisclosure}</p>
          <button className="cue-pill" onClick={() => void transcript(media, 'transcribe')}>Transcribe on this Mac</button>
        </div>}
      <footer><span>{enabled ? 'Preview only. New video uses the full source.' : 'Clear the current selection to change projects.'}</span>
        <button className="cue-pill cue-primary" disabled={!enabled} onClick={select}>{selected ? <IconCheck/> : <IconPlus/>}
          {selected ? 'Deselect clip' : 'Select clip'}</button>
      </footer>
    </> : <p role="status">Checking source…</p>}
  </Sheet>;
}
