import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {starters, catalogSource, feedbackURL, releases, type Starter} from '../../shared/skillCatalog.ts';
import type {InstalledSkill} from '../../shared/skillLibrary.ts';
import {validateScene, type MotionScene} from '../../shared/scene.ts';
import {SceneFrame} from '../../remotion/Scene.tsx';
import {req} from '../api.ts';
import {IconChevron, IconCopy, IconExternal, IconSearch} from '../components/icons.tsx';
import {PixelGarden, PixelIcon} from './PixelArt.tsx';
import './starterSkills.css';

const icons = {
  'day-in-the-life':'video', 'one-take-tutorial':'captions', 'chapter-labels':'text', 'pacing-check':'insights',
} as const;

function starterType(item:Starter):string {
  if ('engine' in item) return 'Guide + optional local engine';
  if ('analyzer' in item) return 'Guide + optional timing analyzer';
  return 'Written guide';
}

export function StarterList({skills, search, onSearch, onChoose}: {
  skills:InstalledSkill[]; search:string; onSearch:(value:string)=>void; onChoose:(starter:Starter)=>void;
}): React.ReactElement {
  const words = search.toLowerCase().trim().split(/\s+/);
  const matches = starters.filter(item => {
    const terms = [item.name,item.description,item.asks,item.editable,starterType(item),'guides'].join(' ').toLowerCase();
    return words.every(word => terms.includes(word));
  });
  return <>
    <p>Free skills from Cue. Try an example without opening a project or connecting an AI account.</p>
    <label className="starter-search"><IconSearch size={16}/>
      <input type="search" aria-label="Search starter skills" value={search} placeholder="Search by outcome, like launch film"
        onChange={event => onSearch(event.target.value)}/>
    </label>
    {matches.length ? <div className="starter-list">{matches.map(item => {
      const current = skills.find(skill => skill.source === catalogSource(item.id));
      return <button key={item.id} data-focus={'starter/' + item.id} onClick={() => onChoose(item)}>
        <PixelIcon name={icons[item.id]} size={28}/>
        <span>
          <strong>{item.name}</strong>
          <span>{item.description}</span>
          <small>{starterType(item)}
            {releases[item.id][0].withdrawn ? ' · Withdrawn' : current?.blocked ? ' · Review replacement'
              : current && (current.enabled ? ' · Installed' : ' · Installed, off')}</small>
        </span>
        <IconChevron size={14}/>
      </button>;
    })}</div> : <p>No matching skills. Try “tutorial” or “Reels”.</p>}
  </>;
}

function ChapterSample({starter, index}: {starter:Starter; index:number}): React.ReactElement {
  const [scene, setScene] = useState<MotionScene>();
  const [label, setLabel] = useState<string>(starter.steps[index][0]);
  const [state, setState] = useState<'idle'|'busy'|'failed'>('idle');
  const pending = useRef<AbortController | null>(null);
  const rename = useRef<HTMLInputElement>(null);
  useEffect(() => () => pending.current?.abort(), []);
  useLayoutEffect(() => {
    const field = rename.current;
    if (!field) return;
    // The Run button disappears. Keep focus elsewhere if the user already moved on.
    if (document.activeElement !== document.body && document.activeElement !== field.closest('dialog')) return;
    field.focus({preventScroll:true});
    field.select();
    field.closest('.starter-exercise')?.scrollIntoView({block:'end'});
  }, [scene]);

  async function tryEngine(): Promise<void> {
    const controller = pending.current = new AbortController();
    setState('busy');
    try {
      const result = await req<MotionScene>('POST', '/api/desktop/skills/catalog/sample',
        {id:starter.id, index}, {}, {signal:controller.signal});
      if (!controller.signal.aborted) setScene(validateScene(result));
    } catch {
      if (!controller.signal.aborted) setState('failed');
    }
  }
  if (!scene) return <>
    <p>Chapter Stamp uses only the sample number, size, timing and preset text and color. Runs locally in Cue’s isolated graphics worker.</p>
    {state === 'failed' && <p role="alert">The sample couldn’t run. Check that the desktop graphics worker is available.</p>}
    <button className="cue-pill" disabled={state === 'busy'} onClick={() => void tryEngine()}>
      {state === 'busy' ? 'Drawing…' : 'Run local sample'}
    </button>
  </>;
  const layers = scene.layers.map(layer => layer.id === 'title' && layer.type === 'text' ? {...layer,
    text:label.trim() || layer.text, size:Math.min(17,156 / Math.max(1,Array.from(label).length))} : layer);
  return <>
    <div className="starter-frame">
      <PixelGarden/>
      <SceneFrame scene={{...scene,layers}} frame={0} urls={{}}/>
    </div>
    <label className="starter-rename">Edit sample label
      <input ref={rename} aria-label="Edit sample label" maxLength={22} value={label}
        onChange={event => setLabel(event.target.value.replace(/[\u0000-\u001f]+/g,' '))}/>
    </label>
    <small>Changes stay in this preview.</small>
  </>;
}

export function StarterReport({starter,pin}: {starter:Starter;pin:string}):React.ReactElement {
  const [status,setStatus]=useState('');
  // Only copy a known catalog record. Never interpolate imported labels,
  // project names, local paths or conversation text in a public report.
  const release = releases[starter.id].find(item=>item.pin===pin);
  const details = 'Cue starter · '+starter.name+'\n'+(release
    ? 'Release '+release.version+'\nPin '+release.pin : 'Release no longer listed');
  async function copy():Promise<void> {
    try {
      await navigator.clipboard.writeText(details);
      setStatus('Details copied');
    } catch {
      setStatus('Select the details above and press ⌘C.');
    }
  }
  return <details className="cue-skill-report">
    <summary>Report a problem</summary>
    <p>GitHub issues are public. Paste these details and describe what happened. Leave out private footage, prompts and account details.</p>
    <pre tabIndex={0}>{details}</pre>
    <div>
      <button type="button" className="cue-pill" onClick={copy}><IconCopy size={15}/> Copy skill details</button>
      <a href={feedbackURL} target="_blank" rel="noreferrer">Open blank issue <IconExternal size={15}/></a>
    </div>
    <p role="status">{status}</p>
  </details>;
}

export function StarterDetail({starter}: {starter:Starter}): React.ReactElement {
  const [index, setIndex] = useState(0);
  const engine = 'engine' in starter;
  const analyzer = 'analyzer' in starter;
  const included = engine ? 'Written guide and optional Chapter Stamp 1.0.0 engine for Cue API 1'
    : analyzer ? 'Written guide and optional timing analyzer 1.0.0 for Cue API 1' : 'Written guide for Cue Desktop';
  const history = releases[starter.id];
  const latest = history[0];
  return <article className="starter-detail">
    {latest.withdrawn && <p className="cue-skills-warning">Cue withdrew this version. {latest.withdrawn}</p>}
    <p>{starter.description}</p>
    <dl>
      <div><dt>What you bring</dt><dd>{starter.asks}</dd></div>
      <div><dt>What you can edit</dt><dd>{starter.editable}</dd></div>
      <div><dt>Included</dt><dd>{included}. No extra tools.</dd></div>
    </dl>
    <div className="starter-exercise">
      <small>{engine ? 'Local engine demo' : analyzer ? 'Manually timed' : 'Manually planned storyboard'} · Example by Cue</small>
      <h3>{starter.brief}</h3>
      <div className="starter-steps" role="group" aria-label="Example shots">
        {starter.steps.map(([name],i) => <button key={name} aria-pressed={i === index}
          onClick={() => setIndex(i)}>{name}</button>)}
      </div>
      <p aria-live="polite">{starter.steps[index][1]}</p>
      {analyzer && !latest.withdrawn && <p>Choose <strong>Review installation</strong>, then <strong>Run on sample</strong> to check these five shots before installing.</p>}
      {engine && !latest.withdrawn && <ChapterSample key={index} {...{starter,index}}/>}
    </div>
    <small>Cue Desktop · Bundled · Free · No separate license declared</small>
    <details><summary>Version {latest.version} · Release history</summary>
      {history.map(entry=><p key={entry.pin}>{entry.version} · {entry.notes}
        {entry.withdrawn && ' Withdrawn. '+entry.withdrawn}<br/><code>{entry.pin}</code></p>)}
    </details>
    <p>The sample runs free on this Mac.{(engine || analyzer) && ' The local worker stops after six seconds.'} Using the guide in chat shares its instructions and your approved context with your model. Time and account costs depend on the model and project.</p>
    <StarterReport starter={starter} pin={latest.pin}/>
  </article>;
}
