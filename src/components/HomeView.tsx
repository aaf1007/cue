// Home: start a video from recordings, and every project.
import React, {useEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import type {ProjectSummary} from '../../shared/types.ts';
import {addFiles, makeProject, newDraft, reason, slug, suggestName, type Draft} from '../newProject.ts';
import {read, write} from '../workspace.ts';
import {IconGrid, IconHome, IconRows} from './homeIcons.tsx';
import {IconChevron, IconClose, IconSearch, Logo} from './icons.tsx';
import {ProjectGrid, ProjectRows} from './ProjectCards.tsx';
import {emptyMessage, FILTERS, listProjects, loadSort, saveSort, sortFrom, type ProjectFilter} from './projectList.ts';
import {StartCard} from './StartCard.tsx';
import '../home.css';

export type HomeProps = {
  projects: ProjectSummary[];
  loading: boolean;
  error: string; // the library could not be read
  onRetry: () => void;
  onOpen: (name: string) => void;
  // A new project whose footage is already in its folder: opens it and, once its editor is up, asks Chat for a first
  // cut from the creator's words (null: asks nothing), with stills of the recordings when `frames` is on.
  onStart: (name: string, words: string | null, options: {frames: boolean}) => Promise<void>;
  settings: React.ReactNode; // the settings button, the same one the editor's header has
  notice: React.ReactNode; // changes not saved in a project that isn't open
};

// What was picked and typed stays while another page is open. Files can't outlive the tab.
let kept: Draft | null = null;

const NewProject: React.FC<{projects: ProjectSummary[]; onMade: (name: string) => Promise<void>; onClose: () => void}> = ({projects, onMade, onClose}) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(() => suggestName(new Date()));
  const [making, setMaking] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('input')!.select();
    return () => el.close();
  }, []);
  const make = async () => {
    if (making) return;
    setMaking(true);
    setError('');
    try {
      await onMade(await makeProject(name));
    } catch (e) {
      setError(reason(e));
      setMaking(false);
    }
  };
  const taken = projects.some((p) => p.name.toLowerCase() === slug(name));
  return (
    <dialog ref={dialog} className="home-dialog" aria-labelledby="new-project" onCancel={(e) => {e.preventDefault(); onClose();}}>
      <form onSubmit={(e) => {e.preventDefault(); void make();}}>
        <h2 id="new-project">New project</h2>
        <input aria-label="Project name" maxLength={60} spellCheck={false} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)}/>
        <p className={error ? 'error' : ''} role={error ? 'alert' : 'status'}>
          {error || (taken ? 'That name is taken, so this one gets a number.' : 'The name of its folder. It can’t be changed here later.')}
        </p>
        <div className="row">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" aria-disabled={making || undefined}>{making ? 'Creating…' : 'Create'}</button>
        </div>
      </form>
    </dialog>
  );
};

const AllProjects: React.FC<Pick<HomeProps, 'projects' | 'loading' | 'onOpen'> & {field: React.RefObject<HTMLInputElement | null>; onNew: () => void}> = ({projects, loading, onOpen, field, onNew}) => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ProjectFilter>('all');
  const [sort, setSort] = useState(loadSort);
  const [rows, setRows] = useState(() => read('studio.home.view') === 'rows');
  const look = (next: boolean) => {
    setRows(next);
    write('studio.home.view', next ? 'rows' : null);
  };
  const {videos, footage} = listProjects(projects, query, filter, sort);
  const shown = [...videos, ...footage];
  return (
    <section className="home-all" aria-labelledby="all-projects">
      <h1 id="all-projects">All projects</h1>
      <div className="home-tools">
        <label className="home-search">
          <IconSearch/>
          <input ref={field} type="search" aria-label="Search projects" placeholder="Search projects" autoComplete="off" spellCheck={false} value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && query.trim() && shown[0]) onOpen(shown[0].name);
              if (e.key === 'Escape') setQuery('');
            }}/>
          {query ? <button className="icon-btn" aria-label="Clear search" title="Clear search" onClick={() => {setQuery(''); field.current?.focus();}}><IconClose size={14}/></button> : null}
        </label>
        <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value as ProjectFilter)}>
          {(Object.keys(FILTERS) as ProjectFilter[]).map((id) => <option key={id} value={id}>{FILTERS[id].label}</option>)}
        </select>
        <select aria-label="Sort" value={sort} onChange={(e) => {const next = sortFrom(e.target.value); setSort(next); saveSort(next);}}>
          <option value="name">Name</option>
          <option value="updated">Last edited</option>
        </select>
        <div className="home-look" role="group" aria-label="Layout">
          <button aria-pressed={!rows} aria-label="Covers" title="Covers" onClick={() => look(false)}><IconGrid/></button>
          <button aria-pressed={rows} aria-label="List" title="List" onClick={() => look(true)}><IconRows/></button>
        </div>
      </div>
      {!shown.length && !loading && (query.trim() || filter !== 'all') ? (
        <div className="home-none">
          <p role="status">{emptyMessage(query, filter)}</p>
          <button onClick={() => {setQuery(''); setFilter('all'); field.current?.focus();}}>Show all projects</button>
        </div>
      ) : rows && !loading && shown.length ? <ProjectRows projects={shown} onOpen={onOpen}/>
        : <ProjectGrid projects={shown} onOpen={onOpen} min={160} gap={20} loading={loading} onNew={onNew}/>}
    </section>
  );
};

export const HomeView: React.FC<HomeProps> = ({projects, loading, error, onRetry, onOpen, onStart, settings, notice}) => {
  const [page, setPage] = useState<'home' | 'all'>('home');
  const [draft, setDraft] = useState<Draft>(() => kept ?? newDraft());
  const [busy, setBusy] = useState(false); // copying: the rest of Home waits
  const [over, setOver] = useState(false);
  const [naming, setNaming] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {kept = draft;}, [draft]);

  const add = (files: File[]) => {
    if (busy || !files.length) return;
    setDraft((d) => addFiles(d, files));
    setPage('home');
  };
  const search = () => {
    flushSync(() => setPage('all'));
    field.current?.focus();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k' || busy || naming) return;
      e.preventDefault();
      search();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, naming]);

  const {videos, footage} = listProjects(projects, '', 'all', 'updated');
  const item = (label: string, icon: React.ReactNode, press: () => void, here = false, keys = '') => (
    <button className="home-item" aria-label={label} title={label + keys} aria-current={here ? 'page' : undefined} onClick={press}>{icon}</button>
  );
  return (
    <div className="home"
      onDragOver={(e) => {if (e.dataTransfer.types.includes('Files')) setOver(true);}}
      onDragLeave={(e) => {if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);}}
      onDrop={(e) => {setOver(false); add(Array.from(e.dataTransfer.files));}}>
      <nav className="home-nav" aria-label="Studio" inert={busy}>
        <button className="home-item home-logo" aria-label="Studio home" title="Studio" onClick={() => setPage('home')}><Logo size={24}/></button>
        {item('Home', <IconHome size={20}/>, () => setPage('home'), page === 'home')}
        {item('Search', <IconSearch size={20}/>, search, false, ' (⌘K)')}
        {item('All projects', <IconGrid size={20}/>, () => setPage('all'), page === 'all')}
        <span className="spacer"/>
        {settings}
      </nav>
      <main className="home-main">
        {notice}
        {error ? (
          <div className="home-error" role="alert"><p>{error}</p><button onClick={onRetry}>Try again</button></div>
        ) : null}
        {page === 'all' ? <AllProjects projects={projects} loading={loading} onOpen={onOpen} field={field} onNew={() => setNaming(true)}/> : (
          <>
            <section className="home-hero">
              <h1>What did you film?</h1>
              <p>Drop in the clips and say what you’re after. You get a first cut to keep working on.</p>
              <StartCard draft={draft} setDraft={setDraft} over={over} onAdd={add} busy={busy} setBusy={setBusy}
                onStart={async (...started) => {await onStart(...started); kept = null;}}/>
            </section>
            <section className="home-recent" aria-labelledby="recent-projects" inert={busy}>
              <div className="home-head">
                <h2 id="recent-projects">Recent projects</h2>
                {projects.length ? <button onClick={() => setPage('all')}>See all<IconChevron size={14}/></button> : null}
              </div>
              <ProjectGrid projects={[...videos, ...footage]} onOpen={onOpen} min={124} gap={16} oneRow loading={loading} onNew={() => setNaming(true)}/>
            </section>
          </>
        )}
      </main>
      {naming ? <NewProject projects={projects} onClose={() => setNaming(false)} onMade={(name) => onStart(name, null, {frames: false})}/> : null}
    </div>
  );
};
