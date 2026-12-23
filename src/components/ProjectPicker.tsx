// The project's name in the top bar, and the card it opens: every project, and a new one.
import React, {useEffect, useMemo, useRef, useState} from 'react';
import type {ProjectSummary} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import {mousePicker} from '../focusRelease.ts';
import {slug} from '../newProject.ts';
import {IconChevron} from './icons.tsx';
import {coverUrl, ProjectCover} from './ProjectCover.tsx';
import {emptyMessage, FILTERS, listProjects, loadSort, saveSort, sortFrom, type ProjectFilter, type ProjectSort} from './projectList.ts';
import '../projectPicker.css';

const COVER_W = 120;

const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}).toLowerCase();
const fmtDay = (ms: number) => {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString() ? 'today' : d.toLocaleDateString([], {month: 'short', day: 'numeric'});
};

export const ProjectPicker: React.FC<{
  projects: ProjectSummary[];
  current: string;
  onPick: (name: string) => void;
  onNew: (name: string) => Promise<void>;
  onOpen: () => void; // refresh the list
}> = ({projects, current, onPick, onNew, onOpen}) => {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<ProjectFilter>('all');
  const [sort, setSort] = useState<ProjectSort>(loadSort);
  const [naming, setNaming] = useState<string | null>(null); // "+ New video": the name being typed
  const [failed, setFailed] = useState<string | null>(null);
  const [creating, setCreating] = useState(false); // Create is at work: a click or Enter meanwhile does nothing
  const busy = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null); // the search box, or the new video's name
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setNaming(null);
      setFailed(null);
      setFilter('all');
      return;
    }
    onOpen();
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // handled: the editor's own Escape would drop the selection
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const {videos, footage} = useMemo(() => listProjects(projects, q, filter, sort), [projects, q, filter, sort]);
  useEffect(() => {
    list.current?.scrollTo(0, 0);
  }, [filter, sort]);

  // A control the mouse used gives up the keyboard (focusRelease.ts). Here it goes back to the field, so typing
  // and Enter carry on; a control reached with Tab keeps it.
  const show = (next: ProjectFilter, refocus: boolean): void => {
    setFilter(next);
    if (refocus) field.current?.focus();
  };
  const sortBy = (e: React.ChangeEvent<HTMLSelectElement>): void => {
    const next = sortFrom(e.target.value);
    setSort(next);
    saveSort(next);
    if (mousePicker() === e.target) field.current?.focus();
  };

  const folder = naming == null ? '' : slug(naming);
  const folderOk = /^[a-z0-9]/.test(folder);
  const create = async () => {
    if (!folderOk || busy.current) return;
    busy.current = true;
    setCreating(true);
    setFailed(null);
    try {
      await onNew(folder);
      setOpen(false);
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      busy.current = false;
      setCreating(false);
    }
  };

  const pick = (name: string) => {
    onPick(name);
    setOpen(false);
    setQ('');
  };

  return (
    <div className="pp" ref={root}>
      <button className={`pp-trigger ${open ? 'on' : ''}`} title="Switch project" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="pp-trigger-title">{current}</span>
        <IconChevron size={14}/>
      </button>

      {open ? (
        <div
          className="pp-panel"
          role="dialog"
          aria-label="Projects"
          onKeyDown={(e) => {
            if (e.key !== 'Escape') e.stopPropagation(); // Space or Enter presses the focused button, not the editor's shortcut
          }}
        >
          {naming == null ? (
            <div key="search" className="pp-head">
              <input
                ref={field}
                autoFocus
                aria-label="Search videos"
                placeholder="Search videos"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  const first = videos[0] ?? footage[0];
                  if (e.key === 'Enter' && first) pick(first.name);
                }}
              />
              <button className="primary" onClick={() => setNaming('')}>New video</button>
            </div>
          ) : (
            // Its own key: a fresh field that takes the focus (not the search box reused).
            <div key="new" className="pp-head pp-new">
              <input
                ref={field}
                autoFocus
                aria-label="The new video's name"
                placeholder="Name, e.g. intern-ep-1"
                value={naming}
                onChange={(e) => {
                  setNaming(e.target.value);
                  setFailed(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void create();
                  if (e.key === 'Escape') {
                    e.stopPropagation(); // back to the list, the panel stays open
                    setNaming(null);
                  }
                }}
              />
              {/* aria-disabled while at work, not disabled: it keeps focus; the hint says what it is doing. */}
              <button className="primary" disabled={!folderOk} aria-busy={creating || undefined} aria-disabled={creating || undefined} onClick={() => void create()}>Create</button>
              <button onClick={() => setNaming(null)}>Cancel</button>
              <p className={`pp-new-hint ${failed ? 'error' : ''}`}>
                {creating
                  ? `Making videos/${folder}/…`
                  : failed
                  ? `Couldn't create it: ${failed}`
                  : folderOk
                    ? projects.some((p) => p.name === folder)
                      ? `videos/${folder}/ exists: Create opens it`
                      : `Creates videos/${folder}/. Import your recordings from Media.`
                    : 'Letters and numbers; spaces become dashes'}
              </p>
            </div>
          )}

          {projects.length ? (
            <div className="pp-tools">
              <div className="pp-filters" role="group" aria-label="Show">
                {(Object.keys(FILTERS) as ProjectFilter[]).map((id) => (
                  <button key={id} type="button" className={id === filter ? 'on' : ''} aria-pressed={id === filter} onClick={(e) => show(id, e.detail > 0)}>
                    {FILTERS[id].label}
                  </button>
                ))}
              </div>
              <label className="pp-sort">
                Sort
                <select value={sort} onChange={sortBy}>
                  <option value="name">Name</option>
                  <option value="updated">Recently updated</option>
                </select>
              </label>
            </div>
          ) : null}

          <div className="pp-scroll" ref={list}>
            {videos.length ? <h4>Videos · {videos.length}</h4> : null}
            <div className="pp-grid">
              {videos.map((p) => (
                <div key={p.name} className={`pp-card ${p.name === current ? 'on' : ''}`}>
                  <button className="pp-open" onClick={() => pick(p.name)} title={`Open ${p.name}`}>
                    <ProjectCover p={p} width={COVER_W}/>
                    <span className="pp-name">{p.name}</span>
                    <span className="pp-meta">{p.style ?? 'clean'} · {p.clips} clip{p.clips === 1 ? '' : 's'}</span>
                  </button>
                  {p.render ? (
                    <a className="pp-render" href={mediaUrl(p.name, p.render.file)} target="_blank" rel="noreferrer" title={`Play the last render: ${p.render.file}, ${fmtTime(p.render.at)}`}>
                      Rendered {fmtDay(p.render.at)}
                    </a>
                  ) : (
                    <span className="pp-render none">Not rendered</span>
                  )}
                </div>
              ))}
            </div>

            {footage.length ? (
              <>
                <h4>Footage, not cut yet · {footage.length}</h4>
                <div className="pp-footage">
                  {footage.map((p) => (
                    <button key={p.name} className={`pp-row ${p.name === current ? 'on' : ''}`} onClick={() => pick(p.name)}>
                      {p.cover ? <img src={coverUrl(p, p.cover)} alt="" /> : <span className="pp-noimg" />}
                      <span>
                        <span className="pp-name">{p.name}</span>
                        <span className="pp-meta">{p.raw ? `${p.raw} source clips` : 'Ready to import'}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </>
            ) : null}

            {!videos.length && !footage.length ? (
              <div className="pp-none">
                <p className="muted" role="status">{emptyMessage(q, filter)}</p>
                {q.trim() ? (
                  <button
                    type="button"
                    onClick={() => {
                      setQ('');
                      field.current?.focus();
                    }}
                  >
                    Clear search
                  </button>
                ) : null}
                {filter !== 'all' ? <button type="button" onClick={() => show('all', true)}>Show all videos</button> : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
};
