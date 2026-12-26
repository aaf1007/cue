import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {MODELS, type ModelId} from '../../shared/assistant.ts';
import type {DesktopLibrary, DesktopMedia, DesktopProject, DesktopVideo} from '../../shared/desktopLibrary.ts';
import type {ProviderAvailability} from '../../shared/providers.ts';
import {IconCheck, IconChevron, IconClose, IconDown, IconMedia, IconPlus, IconSend, IconUp} from '../components/icons.tsx';
import {clock} from '../components/projectList.ts';
import {ACCEPT} from '../newProject.ts';
import {desktopApi} from './api.ts';
import {canSelect, verifiedMedia} from './library.ts';
import {
  addFootage, createDraft, footageName, fromLibrary, recording, resolvedStyle, suggestedTitle,
  type Footage, type VideoSelection, type VideoStyle,
} from './newVideo.ts';
import './newVideo.css';

type Props = {
  library: DesktopLibrary;
  initialProjectId?: string;
  initialMedia?: DesktopMedia[];
  initialStyleId?: string | null;
  defaultStyleId?: string | null;
  styles: VideoStyle[];
  model: ModelId;
  onModel: (model: ModelId) => void;
  onCreated: (video: DesktopVideo, manual: boolean) => void;
  onRefresh: () => Promise<void>;
};

const paths = {
  folder: 'M2 18V6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z',
  timeline: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 15h18',
  portrait: 'M6 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2Z',
  pencil: 'm15 5 4 4M4 16l-.9 5 5-.9L21 7a1.8 1.8 0 0 0 0-2.5L19.5 3a1.8 1.8 0 0 0-2.5 0Z',
  brush: 'm8 8 8 8m-8-8 4-4 3 2 4-4a2.1 2.1 0 0 1 3 3l-4 4 2 3-4 4-3 5-3 1-8-9 1-3Z',
};

function SymbolIcon({name}: {name: keyof typeof paths}): React.ReactElement {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

function Landscapes(): React.ReactElement {
  return <svg className="films" aria-hidden="true" viewBox="0 0 220 131" fill="none" xmlns="http://www.w3.org/2000/svg">
  <defs>
   <linearGradient id="nv-sun" x2="0" y2="1"><stop stopColor="#fd9977"/><stop offset=".6" stopColor="#ffce91"/><stop offset="1" stopColor="#ffebbe"/></linearGradient>
   <linearGradient id="nv-sea" x2=".1" y2="1"><stop stopColor="#7167ad"/><stop offset="1" stopColor="#573c77"/></linearGradient>
   <linearGradient id="nv-alpine" x2=".15" y2="1"><stop stopColor="#438bfb"/><stop offset=".62" stopColor="#9acfff"/><stop offset="1" stopColor="#e7f3ff"/></linearGradient>
   <linearGradient id="nv-lake" x2="0" y2="1"><stop stopColor="#6dcbf8"/><stop offset="1" stopColor="#0469ce"/></linearGradient>
   <linearGradient id="nv-teal" x2=".12" y2="1"><stop stopColor="#60cbc3"/><stop offset=".63" stopColor="#ccf3d8"/><stop offset="1" stopColor="#60c6be"/></linearGradient>
   <linearGradient id="nv-disc" x2="0" y2="1"><stop stopColor="#ffffff" stopOpacity=".93"/><stop offset="1" stopColor="#e8f4ff" stopOpacity=".87"/></linearGradient>
   <filter id="nv-back" x="-60%" y="-60%" width="220%" height="240%"><feDropShadow dx="0" dy="2" stdDeviation="2" floodColor="#1e385e" floodOpacity=".16"/><feDropShadow dx="0" dy="6" stdDeviation="6" floodColor="#2f516f" floodOpacity=".10"/></filter>
   <filter id="nv-over" x="-60%" y="-60%" width="220%" height="240%"><feDropShadow dx="0" dy="2" stdDeviation="2.5" floodColor="#15335c" floodOpacity=".22"/><feDropShadow dx="0" dy="8" stdDeviation="7" floodColor="#113260" floodOpacity=".13"/></filter>
   <clipPath id="nv-slide"><rect width="73" height="85" rx="9"/></clipPath>
   <clipPath id="nv-mainSlide"><rect width="98" height="76" rx="10"/></clipPath>
   <path id="nv-tree" d="M0 0l-3 8h1l-3 6h2l-4 7h14l-4-7h2l-3-6h1z"/>
  </defs>
  <g className="rearLeft" filter="url(#nv-back)"><g transform="translate(16 28) rotate(-14 36 42)">
   <rect x="-3" y="-3" width="79" height="91" rx="12" fill="white"/>
   <g clipPath="url(#nv-slide)">
    <rect width="73" height="85" fill="url(#nv-sun)"/>
    <circle cx="23" cy="31" r="11" fill="#fff4cc"/>
    <path d="M0 27c11-3 14 1 20 1L0 30zm17-12c7-2 15-2 22-1l-4 1z" fill="#fff4e1" opacity=".62"/>
    <path d="M0 44l11-4 14 3 14-6 9 1 25-12v50H0z" fill="#eb886b"/>
    <path d="M0 45l17 2 9-1 16-3 12-1 19-3v39H0z" fill="#bb6372"/>
    <path d="M0 51l17 1 26-2 30-5v45H0z" fill="url(#nv-sea)"/>
    <path d="M0 54l18 1h-18zm18 1.5l16-.4-11 1.5h-6zm-5 6l21-1-3 1zm5-3l9-.6 6 .5zM0 66l26-.5-15 1z" fill="#ffb888"/>
    <path d="M0 58l9 5 6 1 4 3 10 2 16 7 28 10H0z" fill="#413658"/>
   </g></g></g>
  <g className="rearRight" filter="url(#nv-back)"><g transform="translate(131 23) rotate(14 36 42)">
   <rect x="-3" y="-3" width="79" height="91" rx="12" fill="white"/>
   <g clipPath="url(#nv-slide)">
    <rect width="73" height="85" fill="url(#nv-teal)"/>
    <path d="M0 20l18 8 10-3 17 7 12-8 8 4 8-3v50H0z" fill="#71c1b2"/>
    <path d="M0 33l32 6 12 3 16-3 13-10v50H0z" fill="#3f9e91"/>
    <path d="M0 53l34-2 10 1 29-11v46H0z" fill="#167677"/>
    <g fill="#105960">
     <use href="#nv-tree" transform="translate(65 33) scale(1.15)"/><use href="#nv-tree" transform="translate(57 44) scale(.76)"/><use href="#nv-tree" transform="translate(71 39) scale(.91)"/>
     <path d="M0 66l56-10 17-6v37H0z"/>
    </g>
    <path d="M0 61h73v29H0z" fill="#4bb3b4"/><path d="M0 67h70l-28 2zm36 5h42l-14 1zm-9 5h38l-22 1z" fill="#bdeae1"/>
    <path d="M44 17q4-2 7 0 2-4 6-4m-1 9q2-1 4 0 1-2 3-2" stroke="#265c6f" strokeWidth="1.3" strokeLinecap="round"/>
   </g></g></g>
  <g className="front" filter="url(#nv-over)"><g transform="translate(61 21)">
   <rect x="-3.4" y="-3.4" width="104.8" height="82.8" rx="13.4" fill="#fff"/>
   <g clipPath="url(#nv-mainSlide)">
    <rect width="98" height="76" fill="url(#nv-alpine)"/>
    <path d="M0 26l7-2h18l-14 2zM56 13l7-1 3-2 8 1 9 2z" fill="white" opacity=".45"/>
    <path d="M0 46l16-9 8 2 17-11 10 5 5-4 8 2 12-9 3 2 4-1 15 17v24H0z" fill="#739de7"/>
    <path d="M37 50l19-18 6-3 5-6 3 2 7-9 4 8 6 2 11 19v11z" fill="#497fd4"/>
    <path d="M55 34l12-11 3 2 7-9 4 8 6 2 7 12-12-10 1 6-6-7-1-5-5 8-3-3z" fill="#e0f0fc"/>
    <path d="M0 30l20-13 12 14 6 1 22 24H0z" fill="#3775ca"/>
    <path d="M0 30l20-13 12 14 6 1 3 5-8-3-5 1-8-12-4 7-2-3-8 6z" fill="#e8f4ff"/>
    <path d="M0 36l15 6 8-2 26 15 13-3 10-5 14-3 12-9v41H0z" fill="#164d9e"/>
    <path d="M0 52l33 3 65-2v25H0z" fill="url(#nv-lake)"/>
    <path d="M0 53l34 2-18 5L0 61zm98 0H63l28 6 7 1z" fill="#287cca"/>
    <path d="M16 61l42-2-13 2zm8 6 49-2-19 2zm29-4 36-1-14 2z" fill="#ccefff" opacity=".5"/>
    <g fill="#123974"><use href="#nv-tree" transform="translate(3 33) scale(1.27)"/><use href="#nv-tree" transform="translate(11 43) scale(.85)"/><use href="#nv-tree" transform="translate(19 50) scale(.6)"/><use href="#nv-tree" transform="translate(95 40) scale(.9)"/>
     <path d="M0 55l17 4 16 7-33 5zM98 56l-19 4-5 2 24 1z"/>
    </g>
   </g>
   <circle cx="49" cy="38.5" r="16.1" stroke="white" strokeWidth="1.1" fill="url(#nv-disc)"/>
   <path d="M45 32.4c0-1.2 1.1-1.8 2.2-1.2l10 6c1 .6 1 1.9 0 2.5l-10 6a1.45 1.45 0 0 1-2.2-1.2z" fill="#2478e4"/>
  </g></g>
  </svg>;
}

function Picker({title, close, children, busy}: {
  title: string; close: () => void; children: React.ReactNode; busy?: boolean;
}): React.ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="nv-picker" aria-label={title}
    onCancel={event => busy ? event.preventDefault() : close()}>
    <div className="nv-picker-heading">
      <h2>{title}</h2>
      <button className="cue-icon" aria-label="Close" onClick={close} disabled={busy}><IconClose /></button>
    </div>
    {children}
  </dialog>;
}

const failure = (error: unknown): string => error instanceof Error ? error.message : 'Couldn’t save changes. Try again.';

function ProjectPicker({projects, selection, choose, close}: {
  projects: DesktopProject[]; selection: VideoSelection; choose: (project: DesktopProject) => void; close: () => void;
}): React.ReactElement {
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function create(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      choose(await desktopApi.createProject(title.trim()));
    } catch (error) {
      setError(failure(error));
      setBusy(false);
    }
  }
  return <Picker title="Choose project" close={close} busy={busy}>
    {selection.footage.some(recording) && <p>Switching projects clears the selected project media. Files awaiting import stay here.</p>}
    <div className="nv-list">
      {projects.map(project => <button key={project.id} className="nv-row" disabled={busy}
        aria-pressed={project.id === selection.project?.id} onClick={() => choose(project)}>
        <SymbolIcon name="folder" /><span>{project.title}</span>
        {project.id === selection.project?.id && <IconCheck />}
      </button>)}
    </div>
    <form onSubmit={create}>
      <input aria-label="New project title" placeholder="New project title" maxLength={255} value={title}
        onChange={event => setTitle(event.target.value)} disabled={busy} />
      <button className="cue-pill cue-primary" disabled={!title.trim() || busy}>{busy ? 'Creating…' : 'Create project'}</button>
    </form>
    {error && <p role="alert">{error}</p>}
  </Picker>;
}

function MediaPicker({project, footage, change, close}: {
  project: DesktopProject; footage: Footage[]; change: (footage: Footage[]) => void; close: () => void;
}): React.ReactElement {
  const [clips, setClips] = useState<DesktopMedia[]>();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    desktopApi.media(project.id, controller.signal).then(media => {
      if (!controller.signal.aborted) setClips(verifiedMedia(project.id, media));
    }).catch(error => {
      if (!controller.signal.aborted) setError(failure(error));
    });
    return () => controller.abort();
  }, [project.id, attempt]);
  const positions = new Map(footage.map((item, index) => [recording(item)?.id, index]));
  return <Picker title="Project media" close={close}>
    <p>{project.title}</p>
    {error ? <p role="alert">{error} <button className="cue-pill" onClick={() => retry(attempt + 1)}>Retry</button></p>
      : !clips ? <p role="status">Loading footage…</p> : !clips.length && <p>No footage here yet. Use Add footage to import a file.</p>}
    <div className="nv-list">
      {clips?.map(clip => {
        const index = positions.get(clip.id);
        return <button key={clip.id} className="nv-row" disabled={!canSelect(clip)} aria-pressed={index !== undefined}
          onClick={() => change(index === undefined ? [...footage, {media: clip}] : footage.filter((_, i) => i !== index))}>
          <IconMedia /><span>{footageName({media: clip})}</span>
          <small>{clip.missing ? 'Missing' : !canSelect(clip) ? 'Unavailable' : clip.protected ? 'Protected' : clock(clip.duration)}</small>
          {index !== undefined && <b>{index + 1}</b>}
        </button>;
      })}
    </div>
    {clips?.some(clip => clip.protected) && <p>Protected footage needs privacy coverage in the editor.</p>}
    {clips?.some(clip => clip.missing) && <p>Relink missing footage in Library.</p>}
    <button className="cue-pill cue-primary" onClick={close}>Done</button>
  </Picker>;
}

function Attachments({footage, change, busy}: {
  footage: Footage[]; change: (items: Footage[]) => void; busy: boolean;
}): React.ReactElement {
  function move(index: number, destination: number): void {
    const next = [...footage];
    next.splice(destination, 0, ...next.splice(index, 1));
    change(next);
  }
  return <ol className="nv-attachments" aria-label="Selected footage">
    {footage.map((item, index) => {
      const name = footageName(item);
      const status = 'media' in item ? item.media.missing ? 'Missing' : item.media.protected ? 'Protected' : clock(item.media.duration)
        : item.stored ? 'Imported' : '';
      return <li key={recording(item)?.id ?? index}>
        <b>{index + 1}</b><span title={name}>{name}</span>{status && <small>{status}</small>}
        {footage.length > 1 && <>
          <button className="cue-icon" aria-label={`Move ${name} earlier`} disabled={busy || index === 0}
            onClick={() => move(index, index - 1)}><IconUp /></button>
          <button className="cue-icon" aria-label={`Move ${name} later`} disabled={busy || index === footage.length - 1}
            onClick={() => move(index, index + 1)}><IconDown /></button>
        </>}
        <button className="cue-icon" aria-label={`Remove ${name}`} disabled={busy}
          onClick={() => change(footage.filter((_, i) => i !== index))}><IconClose /></button>
      </li>;
    })}
  </ol>;
}

function Options({styles, style, choice, setChoice, model, onModel, busy}: Pick<Props, 'styles' | 'model' | 'onModel'> & {
  style?: VideoStyle; choice?: string | null; setChoice: (id?: string | null) => void; busy: boolean;
}): React.ReactElement {
  const [availability, setAvailability] = useState<ProviderAvailability>();
  const active = MODELS.find(option => option.id === model);
  const checkAgents = (): void => {
    desktopApi.agents().then(setAvailability).catch(() => setAvailability(undefined));
  };
  return <div className="nv-options">
    <label title="Portrait · 1080 × 1920 · 30 fps">
      <SymbolIcon name="portrait" />9:16<IconChevron />
      <select aria-label="Format" disabled={busy}><option>9:16 · Portrait · 1080 × 1920 · 30 fps</option></select>
    </label>
    <label title="Style">
      <SymbolIcon name="brush" /><span>{style?.title ?? 'No style'}</span><IconChevron />
      <select aria-label="Style" disabled={busy} value={choice === undefined ? '@default' : choice ?? ''}
        onChange={({target}) => setChoice(target.value === '@default' ? undefined : target.value || null)}>
        <option value="@default">Use default</option>
        <option value="">No style</option>
        {styles.map(option => <option key={option.id} value={option.id}>{option.title}</option>)}
      </select>
    </label>
    <label title="Model">
      <span>{active?.provider} {active?.label}</span><IconChevron />
      <select aria-label="Model" disabled={busy} value={model} onFocus={checkAgents} onChange={({target}) => {
        const chosen = MODELS.find(option => option.id === target.value);
        if (chosen) onModel(chosen.id);
      }}>
        {MODELS.map(option => <option key={option.id} value={option.id}>
          {option.provider} {option.label}{availability && ' · ' + availability[option.provider]}
        </option>)}
      </select>
    </label>
  </div>;
}

export function NewVideo({library, initialProjectId, initialMedia, initialStyleId, defaultStyleId,
  styles, model, onModel, onCreated, onRefresh}: Props): React.ReactElement {
  const firstId = initialProjectId ?? initialMedia?.[0]?.projectId ?? library.projects[0]?.id;
  const [selection, setSelection] = useState<VideoSelection>(() => ({
    project: library.projects.find(project => project.id === firstId),
    footage: fromLibrary(firstId ?? '', initialMedia ?? [], []),
  }));
  const [choice, setChoice] = useState(initialStyleId);
  const [title, setTitle] = useState<string>();
  const [brief, setBrief] = useState('');
  const [picker, setPicker] = useState<'project' | 'media'>();
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const manual = useRef(false);
  const files = useRef<HTMLInputElement>(null);
  const lastEntry = useRef({initialProjectId, initialMedia});
  const {footage} = selection;
  const project = library.projects.find(item => item.id === selection.project?.id) ?? selection.project;
  const style = resolvedStyle(styles, {choice, projectDefault: project?.defaultStyleId, appDefault: defaultStyleId});
  const suggested = suggestedTitle(brief, footage);
  const pending = footage.find(item => !recording(item));

  useEffect(() => {
    if (initialStyleId !== undefined) setChoice(initialStyleId);
  }, [initialStyleId]);

  // The parent keeps this screen mounted between visits. Only an explicit handoff changes the draft.
  useLayoutEffect(() => {
    if (busy) return;
    const last = lastEntry.current;
    lastEntry.current = {initialProjectId, initialMedia};
    const incoming = initialProjectId ?? initialMedia?.[0]?.projectId;
    const replace = initialMedia !== undefined && initialMedia !== last.initialMedia;
    const switchProject = initialProjectId && initialProjectId !== last.initialProjectId && initialProjectId !== project?.id;
    if (!replace && !switchProject) return;
    const destination = incoming ? library.projects.find(item => item.id === incoming) : project;
    setSelection({project: destination, footage: fromLibrary(incoming ?? destination?.id ?? '', initialMedia ?? [], footage)});
    setPicker(undefined);
    setNotice('');
    setError('');
  }, [busy, initialProjectId, initialMedia, library.projects, project, footage]);

  function change(items: Footage[]): void {
    setSelection({project, footage: items});
    setNotice('');
    setError('');
  }
  function add(incoming: FileList | null): void {
    if (!incoming?.length || busy) return;
    const result = addFootage(footage, Array.from(incoming));
    change(result.footage);
    setNotice([
      result.unsupported.length && `Unsupported files — ${result.unsupported.join(', ')}.`,
      result.duplicates && 'Skipped footage already selected.',
    ].filter(Boolean).join(' '));
  }
  function refresh(): void {
    void onRefresh().catch(() => setNotice('Couldn’t refresh Library. Your draft is still here.'));
  }
  function choose(destination: DesktopProject): void {
    if (destination.id !== project?.id) {
      setSelection({project: destination, footage: fromLibrary(destination.id, [], footage)});
      setError('');
      setNotice('');
    }
    setPicker(undefined);
    if (!library.projects.some(item => item.id === destination.id)) refresh();
  }

  async function start(editManually: boolean): Promise<void> {
    if (busy) return;
    manual.current = editManually;
    setBusy(true);
    setError('');
    setNotice('');
    let video: DesktopVideo;
    try {
      video = await createDraft({project, footage, brief, title: title ?? '', style}, desktopApi, setSelection);
    } catch (error) {
      setError(failure(error));
      setBusy(false);
      refresh();
      return;
    }
    // A failed refresh after a committed video must never offer to create the same video again.
    onCreated(video, editManually);
  }

  const pickFiles = (): void => files.current?.click();
  const close = (): void => setPicker(undefined);
  return <>
    <header className="cue-bar nv-bar">
      <button className="nv-project" onClick={() => setPicker('project')} disabled={busy} aria-haspopup="dialog"
        aria-label={`Choose project, ${project?.title ?? 'New project'}`}>
        <span>{project?.title ?? 'New project'}</span><IconChevron />
      </button>
      <span aria-hidden="true">/</span>
      <label className="nv-title" title="Edit video title">
        <input aria-label="Video title" value={title ?? suggested} maxLength={255} disabled={busy}
          onFocus={event => event.target.select()} onChange={event => setTitle(event.target.value)}
          onBlur={() => { if (!title?.trim()) setTitle(undefined); }}
          onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
        <SymbolIcon name="pencil" />
      </label>
      <button className="cue-pill nv-manual" disabled={busy} onClick={() => start(true)} aria-label="Edit manually">
        <SymbolIcon name="timeline" /><span>Edit manually</span>
      </button>
    </header>
    <main className="cue-page cue-panel nv-page" onDragOver={event => {
      if (busy || !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    }} onDragLeave={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
    }} onDrop={event => {
      event.preventDefault();
      setDragging(false);
      add(event.dataTransfer.files);
    }}>
      <div className="nv-inner">
        <button className="nv-art" onClick={pickFiles} aria-label="Choose footage from disk" disabled={busy}><Landscapes /></button>
        <h1>What are we making?</h1>
        <p>Drop footage here or start with an idea.</p>
        <div className="nv-composer" aria-busy={busy}>
          {!!footage.length && <Attachments footage={footage} change={change} busy={busy} />}
          <textarea aria-label="Describe your video" placeholder="Describe the video you want to make…" value={brief}
            maxLength={32000} disabled={busy} onChange={event => setBrief(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void start(false);
              }
            }} />
          <div className="nv-actions">
            <input type="file" ref={files} hidden multiple accept={ACCEPT} onChange={event => {
              add(event.target.files);
              event.target.value = '';
            }} />
            <button className="cue-pill nv-add" disabled={busy} onClick={pickFiles}><IconPlus size={18} />Add footage</button>
            <button className="cue-pill" disabled={busy} aria-haspopup="dialog"
              onClick={() => setPicker(project ? 'media' : 'project')}><SymbolIcon name="folder" />Project media</button>
            <button className="cue-pill cue-primary nv-create" disabled={busy} aria-label="Create video"
              title="Create video (⌘↵)" onClick={() => start(false)}><IconSend size={22} /></button>
          </div>
        </div>
        <Options {...{styles, style, choice, setChoice, model, onModel, busy}} />
        {footage.some(item => 'media' in item && item.media.protected) &&
          <p className="nv-note">Protected footage needs privacy coverage in the editor.</p>}
        {busy && <p className="nv-note" role="status">{pending ? `Importing ${footageName(pending)}…` : 'Creating video…'}</p>}
        {notice && <p className="nv-note" role="status">{notice}</p>}
        {error && <p className="nv-note" role="alert">{error} <button className="cue-pill" onClick={() => start(manual.current)}>Retry</button></p>}
      </div>
      {dragging && <div className="nv-drop">Drop footage to add it</div>}
      {picker === 'project' && <ProjectPicker projects={library.projects} selection={selection} choose={choose} close={close} />}
      {picker === 'media' && project && <MediaPicker project={project} footage={footage} change={change} close={close} />}
    </main>
  </>;
}
