import React, {useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import type {InstalledSkill, SkillPackage} from '../../shared/skillLibrary.ts';
import type {EngineInput} from '../../shared/engineReview.ts';
import type {TimingInput} from '../../shared/timingAnalysis.ts';
import {EngineSample} from './EngineSample.tsx';
import {catalogSource, findStarter, releases, type Starter} from '../../shared/skillCatalog.ts';
import {StarterDetail, StarterList, StarterReport} from './StarterSkills.tsx';
import {HttpError, req} from '../api.ts';
import {IconBack, IconChevron, IconClose} from '../components/icons.tsx';
import {collapse, diffLines, engineAccess, sameInstallation, fromGithub, NO_LICENCE, packageChanges, shortSource, shortVersion} from './skillLibrary.ts';
import {useDesktopDialog} from './useDesktopDialog.ts';
import './skillLibrary.css';

type Props = {skills: InstalledSkill[]; onChange: (skills: InstalledSkill[]) => void; onClose: () => void};
type Origin = {github?: string; starter?:Starter; updating?: InstalledSkill; rollback?:boolean};
type Preview = {token: string; skill: SkillPackage; sample?: EngineInput|TimingInput; cancelled?: never} | {cancelled: true};
// A token can be spent once, even by a failed install. Without one the review can only be repeated.
type Review = {name: 'review'; origin: Origin; skill: SkillPackage; base?: InstalledSkill; token?: string; sample?: EngineInput|TimingInput};
type View = {name: 'list'} | {name: 'skill'; id: string; confirm?: 'remove' | 'rollback' | 'guides-only'; previous?:SkillPackage} | Review
  | {name:'catalog'; starter?:Starter}
  | {name: 'restored'; before: InstalledSkill; after: InstalledSkill};
type Action = 'enable' | 'disable' | 'remove' | 'rollback' | 'guides-only';

function confirmation({id, version, engine}: SkillPackage) {
  return {id, version, engineDigest:engine?.digest ?? null};
}

function originFocus(origin?: Origin): string {
  if (origin?.updating) return 'update';
  if (origin?.starter) return 'review-starter';
  return origin?.github ? 'github' : 'folder';
}

const endpoint = '/api/desktop/skills';
const explain = (error: unknown): string =>
  error instanceof HttpError ? error.message : 'Cue couldn’t reach the skill library. Try again.';

export function SkillLibrary({skills, onChange, onClose}: Props): React.ReactElement {
  const heading = useId();
  const [view, setView] = useState<View>({name: 'list'});
  const [reading, setReading] = useState<Origin>();
  const [saving, setSaving] = useState(false);
  const [sampling, setSampling] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [link, setLink] = useState('');
  const [search, setSearch] = useState('');
  const request = useRef<AbortController | null>(null);
  const writing = useRef(false);
  // The control to return to. Without one, the next screen starts at its heading.
  const focus = useRef('');
  const open = view.name === 'skill' ? skills.find(skill => skill.id === view.id) : undefined;
  const dialog = useDesktopDialog({busy: saving, onClose: back});

  useEffect(() => () => request.current?.abort(), []);
  useLayoutEffect(() => {
    const modal = dialog.ref.current!;
    const target = focus.current && modal.querySelector<HTMLElement>('[data-focus="' + CSS.escape(focus.current) + '"]');
    (target || modal.querySelector<HTMLElement>('h2'))?.focus();
    focus.current = '';
  }, [view, reading]);
  // A button disabled for a save drops the focus. If the save failed, the screen is still there.
  useLayoutEffect(() => {
    const modal = dialog.ref.current!;
    if (!saving && (document.activeElement === modal || !modal.contains(document.activeElement))) modal.querySelector<HTMLElement>('h2')?.focus();
  }, [saving]);

  function show(next: View, from = ''): void {
    focus.current = from;
    setProblem('');
    setNotice('');
    setView(next);
  }

  function back(): void {
    if (reading) return stopReading();
    if (view.name === 'list' || (view.name === 'skill' && !open)) return onClose();
    if (view.name === 'skill' && view.confirm) return show({name: 'skill', id: view.id}, view.confirm);
    if (view.name === 'catalog') return view.starter ? show({name:'catalog'}, 'starter/' + view.starter.id) : show({name:'list'}, 'catalog');
    if (view.name === 'review' && view.origin.updating) return show({name: 'skill', id: view.origin.updating.id}, 'update');
    if (view.name === 'review' && view.origin.starter) return show({name:'catalog',starter:view.origin.starter}, 'review-starter');
    show({name: 'list'}, view.name === 'skill' ? view.id : view.name === 'restored' ? view.after.id : view.origin.github ? 'github' : 'folder');
  }

  function stopReading(): void {
    request.current?.abort();
    request.current = null;
    focus.current = originFocus(reading);
    setReading(undefined);
  }

  async function review(origin: Origin): Promise<void> {
    if (request.current || writing.current) return;
    const controller = new AbortController();
    const {signal} = controller;
    request.current = controller;
    setProblem('');
    setNotice('');
    setReading(origin);
    let next: View | undefined;
    try {
      const {github,starter,updating,rollback} = origin;
      if (rollback && updating) {
        const previous = await req<SkillPackage>('POST',endpoint+'/previous',confirmation(updating),{},{signal});
        if (signal.aborted) return;
        next = {name:'skill',id:updating.id,confirm:'rollback',previous};
      } else {
        const path = starter ? '/catalog' : github ? '/preview' : '/folder';
        const body = starter ? {id:starter.id} : github ? {github} : {};
        const result = await req<Preview>('POST',endpoint+path,body,{},{signal});
        if (signal.aborted) return;
        if (!result.cancelled) {
          const installed = await req<InstalledSkill[]>('GET', endpoint, undefined, {}, {signal});
          if (signal.aborted) return;
          onChange(installed);
          const reviewed = github ? {...origin,github:result.skill.source} : origin;
          next = {name:'review',origin:reviewed,...result,base:installed.find(skill=>skill.id===result.skill.id)};
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      setProblem(explain(error));
    }
    request.current = null;
    if (next) setView(next);
    else focus.current = originFocus(origin);
    setReading(undefined);
  }

  // A failed answer can still mean a saved change, so show what the server has rather than what was asked for.
  async function save(body: object, done: (skills: InstalledSkill[]) => boolean): Promise<InstalledSkill[] | undefined> {
    if (writing.current || request.current) return;
    writing.current = true;
    setSaving(true);
    setProblem('');
    setNotice('');
    let failure: unknown;
    try {
      const installed = await req<InstalledSkill[]>('POST', endpoint, body).catch(error => {
        failure = error;
        return req<InstalledSkill[]>('GET', endpoint);
      });
      onChange(installed);
      if (!failure || done(installed)) return installed;
      setProblem(explain(failure));
    } catch {
      setProblem(explain(failure) + ' Cue couldn’t check the installed skills either, so this list may be out of date.');
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  async function install(shown: Review, engineDigest?:string): Promise<void> {
    const {token, skill, base} = shown;
    const expected=engineDigest ? skill : {...skill,engine:undefined};
    const saved = await save({action: 'install', token, replace: base?.id, engineDigest},
      list => list.some(item=>!item.blocked && sameInstallation(item,expected)));
    if (!saved) return setView({...shown, token: undefined});
    if (!shown.origin.updating && shown.origin.github) setLink('');
    show({name: 'list'}, skill.id);
    const on = saved.find(({id}) => id === skill.id)?.enabled;
    setNotice('“' + skill.name + '” is ' + (base ? 'updated' : 'installed') + ' and ' + (on ? 'on.' : 'still off.'));
  }

  async function manage(action: Action, skill: InstalledSkill): Promise<void> {
    const previous = action==='rollback' && view.name==='skill' ? view.previous : undefined;
    const rollback = previous && {previous:previous.version, previousEngineDigest:previous.engine?.digest ?? null};
    const saved = await save({action,...confirmation(skill),...rollback}, list => {
      const now = list.find(({id}) => id === skill.id);
      if (action === 'remove') return !now;
      if (action === 'rollback') return !!previous && sameInstallation(now,previous);
      if (action === 'guides-only') return sameInstallation(now,{...skill,engine:undefined});
      return sameInstallation(now,skill) && now?.enabled === (action === 'enable');
    });
    if (!saved) {
      // A failed write refreshes the list. A second click must not act on
      // the newly loaded installation using the old confirmation screen.
      setView({name:'list'});
      return;
    }
    const after = saved.find(({id}) => id === skill.id);
    if (action === 'rollback' && after) return show({name: 'restored', before: skill, after});
    if (action === 'guides-only') {
      show({name: 'list'}, skill.id);
      const tool=skill.engine?.operation==='analyze-timing' ? 'analyzer' : 'engine';
      return setNotice('Removed the '+tool+' from “' + skill.name + '”. The guides are ' + (after?.enabled ? 'on.' : 'still off.'));
    }
    if (action === 'remove') show({name: 'list'});
    setNotice('“' + skill.name + '” is ' + (action === 'remove' ? 'removed.' : action === 'enable' ? 'on.' : 'off. It stays installed.'));
  }

  let title = 'Editing skills';
  let content: React.ReactNode;
  let actions: React.ReactNode;
  if (reading) {
    title = reading.rollback ? 'Comparing versions…' : reading.starter ? 'Checking bundled version…'
      : reading.github ? 'Reading from GitHub…' : 'Choose a skill folder…';
    content = <>
      <p>{reading.rollback ? 'Checking the previous version on this Mac.' : reading.starter ? reading.starter.name :
        reading.github ? 'Cue checks the guides and engine in ' + shortSource(reading.github) + '. Nothing is installed yet.'
        : 'Choose a folder containing SKILL.md or cue-engine.json. Nothing is installed until you review it.'}</p>
      <progress aria-label={title}/>
    </>;
    actions = <button type="button" className="cue-pill" onClick={stopReading}>Cancel</button>;
  } else if (view.name === 'catalog') {
    const {starter} = view;
    title = starter?.name ?? 'Starter skills';
    content = starter ? <StarterDetail starter={starter}/> : <StarterList skills={skills} search={search}
      onSearch={setSearch} onChoose={item => show({name:'catalog',starter:item})}/>;
    if (starter) actions = <>
      <button className="cue-pill" onClick={back}>Back</button>
      {!releases[starter.id][0].withdrawn && <button className="cue-pill cue-primary" data-focus="review-starter"
        onClick={() => void review({starter})}>Review installation</button>}
    </>;
  } else if (view.name === 'review') {
    const {skill, base, origin, token} = view;
    const timing=skill.engine?.operation==='analyze-timing';
    const current = !base?.blocked && sameInstallation(base,skill);
    const offerGuides=!!skill.instructions && !!skill.engine && (!!base?.blocked || base?.version!==skill.version);
    const pluginName=timing ? 'analyzer' : 'engine';
    const confirm=skill.engine ? (offerGuides ? 'Include ' : base?.engine ? 'Update ' : 'Install ')+pluginName
      : base ? 'Update skill' : 'Install skill';
    title = (current ? 'Already installed: ' : base ? 'Update ' : 'Review ') + skill.name;
    content = <ReviewSkill key={token ?? 'spent'} review={view} current={current}>
      {token && skill.engine && view.sample && <EngineSample token={token} engineDigest={skill.engine.digest}
        input={view.sample} saving={saving} running={sampling} onBusy={setSampling}/>}
    </ReviewSkill>;
    actions = <>
      <button type="button" className="cue-pill" disabled={saving} onClick={back}>{current ? 'Back' : 'Cancel'}</button>
      {!current && token && offerGuides && <button className="cue-pill" type="submit" value="guides" disabled={saving || sampling}>
        {base?.engine ? 'Replace with guides only' : 'Guides only'}</button>}
      {!current && (token ? <button className="cue-pill cue-primary" value={skill.engine ? 'engine' : 'guides'} disabled={saving || sampling}>
        {saving ? 'Saving…' : confirm}</button>
        : <button type="button" className="cue-pill cue-primary" onClick={() => void review(origin)}>Review again</button>)}
    </>;
    if (token && !current) actions = <form key={token} onSubmit={event => {
      event.preventDefault();
      const button=(event.nativeEvent as SubmitEvent).submitter;
      if (sampling || !(button instanceof HTMLButtonElement)) return;
      void install(view,button.value==='engine' ? skill.engine?.digest : undefined);
    }}>
      <label><input type="checkbox" required disabled={saving || sampling}/>
        <span>{skill.engine ? 'I reviewed the '+pluginName+' and its access.' : 'I reviewed it. Use it as written guidance only.'}</span></label>
      <div>{actions}</div>
    </form>;
  } else if (view.name === 'restored') {
    title = 'Rolled back ' + view.after.name;
    content = <>
      <p>Version {shortVersion(view.after.version)} is back and {view.after.enabled ? 'on' : 'still off'}. This is what changed.</p>
      <Changes before={view.before} after={view.after}/>
    </>;
    actions = <button type="button" className="cue-pill cue-primary" onClick={back}>Done</button>;
  } else if (view.name === 'skill' && open) {
    const github = fromGithub(open.source) ? open.source : undefined;
    const candidate = findStarter(open.id);
    const starter = candidate && open.source === catalogSource(candidate.id) ? candidate : undefined;
    title = open.name;
    if (view.confirm === 'guides-only') {
      title = 'Keep only the guides for ' + open.name + '?';
      content = open.engine?.operation==='analyze-timing' ? <p>Cue removes the timing analyzer. The written guide stays available in chat.</p>
        : <p>Cue removes the current engine. You can still play and export existing shots.
        To draw them again with this engine, review and install it again.</p>;
      actions = <>
        <button type="button" className="cue-pill" disabled={saving} onClick={back}>Cancel</button>
        <button type="button" className="cue-pill cue-skills-danger" disabled={saving}
          onClick={() => void manage('guides-only', open)}>{saving ? 'Saving…' : 'Keep guides only'}</button>
      </>;
    } else if (view.confirm) {
      const remove = view.confirm === 'remove';
      title = (remove ? 'Remove ' : 'Roll back ') + open.name + '?';
      content = <>
        <p>{remove ? 'Cue deletes its copy of this skill' + (open.canRollback ? ' and the previous version it kept' : '') + '. To use it again, review and install it from its source.'
          : view.previous?.version === open.version ? 'Restore the guides without the engine? Both use the same package version.'
          : 'Restore version '+shortVersion(view.previous!.version)+' and delete '+shortVersion(open.version)+'? This version will only be available from its source.'}</p>
        {view.previous && <Changes before={open} after={view.previous}/>}
        <p>Your existing edits don’t change.{remove && ' To stop using it for now, turn it off instead.'}</p>
      </>;
      actions = <>
        <button type="button" className="cue-pill" disabled={saving} onClick={back}>Cancel</button>
        <button type="button" className={'cue-pill ' + (remove ? 'cue-skills-danger' : 'cue-primary')} disabled={saving}
          onClick={() => void manage(remove ? 'remove' : 'rollback', open)}>{saving ? 'Saving…' : remove ? 'Remove skill' : 'Roll back'}</button>
      </>;
    } else {
      content = <>{open.blocked && <p className="cue-skills-warning">{open.blocked} This skill is off.
        Your existing edits stay playable and exportable. Review a replacement or remove the skill.</p>}
        <Facts skill={open}/>{!open.blocked && open.engine && open.instructions &&
        <button type="button" className="cue-pill" data-focus="guides-only"
          onClick={() => show({name:'skill',id:open.id,confirm:'guides-only'})}>Keep guides only…</button>}
        <Instructions text={open.instructions}/>
        {starter && <StarterReport starter={starter} pin={open.version}/>}</>;
      actions = <>
        <button type="button" className="cue-pill cue-skills-danger" data-focus="remove"
          onClick={() => show({name: 'skill', id: open.id, confirm: 'remove'})}>Remove…</button>
        {open.canRollback && <button type="button" className="cue-pill" data-focus="rollback"
          onClick={() => void review({updating:open,rollback:true})}>Roll back…</button>}
        <button type="button" className="cue-pill" data-focus="update" onClick={() => void review({github, starter, updating: open})}>
          {starter ? 'Check bundled version' : github ? 'Check GitHub for an update' : 'Choose an updated folder…'}</button>
      </>;
    }
  } else {
    content = <>
      <p>Skills can guide edits, check pacing or draw shots. Turning one off keeps it installed. Your existing edits stay playable.</p>
      <div className="cue-browse-starters">
        <strong>{skills.length ? 'Installed skills' : 'No skills installed yet.'}</strong>
        <button className="cue-pill" data-focus="catalog" disabled={saving}
          onClick={() => {setSearch(''); show({name:'catalog'});}}>Browse starter skills</button>
      </div>
      {skills.length > 0 ? <ul aria-label="Installed skills">
        {skills.map(skill => <li key={skill.id} data-off={!skill.enabled}>
          <button type="button" data-focus={skill.id} onClick={() => show({name: 'skill', id: skill.id})}>
            <span><strong>{skill.name}</strong><span>{skill.description}</span>
              <small>{shortSource(skill.source)} · {shortVersion(skill.version)}
                {skill.blocked ? ' · Unavailable' : skill.engine?.operation==='analyze-timing' ? ' · Timing analyzer '+skill.engine.version
                  : skill.engine ? ' · Engine '+skill.engine.version : skill.engineUnavailable ? ' · Guides only' : ''}</small></span>
            <IconChevron size={14}/>
          </button>
          <input type="checkbox" role="switch" className="switch" aria-label={'Use ' + skill.name} checked={skill.enabled} disabled={!!skill.blocked}
            onChange={() => void manage(skill.enabled ? 'disable' : 'enable', skill)}/>
        </li>)}
      </ul> : null}
      <section aria-labelledby={heading + 'add'}>
        <h3 id={heading + 'add'}>Add a skill</h3>
        <form onSubmit={event => {
          event.preventDefault();
          if (link.trim()) void review({github: link.trim()});
        }}>
          <input aria-label="GitHub repository or skill folder" data-focus="github" value={link} maxLength={1024} spellCheck={false} autoComplete="off"
            placeholder="Paste a GitHub repository or skill folder link" onChange={event => setLink(event.target.value)}/>
          <button className="cue-pill" disabled={!link.trim() || saving}>Review link</button>
        </form>
        <div>
          <button type="button" className="cue-pill" data-focus="folder" disabled={saving} onClick={() => void review({})}>Choose folder…</button>
          <small>You review everything before it’s installed.</small>
        </div>
      </section>
    </>;
  }

  return <dialog {...dialog} className="cue-modal cue-skills" aria-labelledby={heading}>
    <header>
      {!reading && (view.name !== 'list' && (view.name !== 'skill' || open)) &&
        <button type="button" className="cue-icon" aria-label="Back" title="Back" disabled={saving} onClick={back}><IconBack/></button>}
      <h2 id={heading} tabIndex={-1}>{title}</h2>
      <button type="button" className="cue-icon" aria-label="Close" title="Close" disabled={saving} onClick={onClose}><IconClose/></button>
    </header>
    <div className="cue-skills-body" aria-busy={saving}>
      {problem && <p role="alert">{problem}</p>}
      <p role="status">{notice}</p>
      {content}
    </div>
    {actions && <footer>{actions}</footer>}
  </dialog>;
}

function ReviewSkill({review: {skill, base, origin, token}, current, children}: React.PropsWithChildren<{review: Review; current: boolean}>): React.ReactElement {
  const {updating} = origin;
  return <>
    {!token && !current && <p>Review it again to install it. Each review can be used once and lasts five minutes.</p>}
    {updating && updating.id !== skill.id && <p className="cue-skills-warning">
      This isn’t an update to “{updating.name}”. {base ? 'It would update “' + base.name + '”' : 'It would be installed as a separate skill'}, and “{updating.name}” stays as it is.</p>}
    {base && !current && base.source !== skill.source && <p className="cue-skills-warning">
      This comes from a different source than the “{base.name}” you have, and would replace it.</p>}
    {base?.release && base.release.publisher !== skill.release?.publisher && <p className="cue-skills-warning">
      The publisher changed or is missing. Check the source before replacing this skill.</p>}
    {base?.release && base.release.version === skill.release?.version && base.release.digest !== skill.release.digest &&
      <p className="cue-skills-warning">The contents changed without a new package version.</p>}
    {current && <p>You already have this exact version, so there’s nothing to update.</p>}
    {base && token && !current && <>
      {base.blocked ? <p>This replaces the unavailable copy. The skill stays off until you turn it on.
        {base.canRollback && ' You keep the last usable rollback.'}</p>
        : <p>Replaces version {shortVersion(base.version)}, which Cue keeps so you can roll back
          {base.canRollback && ', in place of the one it keeps now'}. {!base.enabled && 'The skill stays off. '}Your existing edits don’t change.</p>}
      <Changes before={base} after={skill}/>
    </>}
    {skill.instructions && <p>Cue includes these instructions in requests to the selected model when this skill is active. Check for private details before installing.</p>}
    <Facts skill={skill}>{children}</Facts>
    <Instructions text={skill.instructions}/>
  </>;
}

function Facts({skill,children}: React.PropsWithChildren<{skill: SkillPackage}>): React.ReactElement {
  return <>
    {skill.engine && <>
      {skill.engine.operation==='analyze-timing' ? <>
        <h3>Timing analyzer · {skill.engine.id} {skill.engine.version}</h3>
        <p>Flags pacing for review on this Mac. You choose the shots each time. It can’t read recordings or change your cut.</p>
        <p>With the analyzer on, open a cut and choose <strong>Skills → Check pacing</strong> above the chat box.</p>
      </> : <>
        <h3>Local engine · {skill.engine.id} {skill.engine.version}</h3>
        <p>Draws editable layers. You review the inputs before each run. The engine receives no files, footage or chat history.</p>
      </>}
      <dl>
        <div><dt>Engine inputs</dt><dd><Values items={engineAccess(skill.engine)}/></dd></div>
        <div><dt>Engine digest</dt><dd><code>{skill.engine.digest}</code></dd></div>
      </dl>
      {children}
    </>}
    {skill.engineUnavailable && !skill.omitted.includes('SKILL.md') && <p className="cue-skills-warning">{skill.engineUnavailable}</p>}
    {!skill.engine && skill.omitted.includes('SKILL.md') && <p className="cue-skills-warning">
      Written guides only. This package needs external code. Cue skips the main workflow, installation, scripts and rendering steps.
      Only the listed guides can influence editing decisions.
    </p>}
    <p>{skill.description}</p>
    <dl>
      <div><dt>Source</dt><dd>{skill.source}</dd></div>
      {skill.release && <>
        <div><dt>Publisher</dt><dd>{skill.release.publisher} · Identity unverified</dd></div>
        <div><dt>Package release</dt><dd>{skill.release.version}</dd></div>
        {skill.release.digest !== skill.version && <div><dt>Package digest</dt><dd><code>{skill.release.digest}</code></dd></div>}
      </>}
      <div><dt>Version</dt><dd><code>{skill.version}</code></dd></div>
      <div><dt>Licence</dt><dd>{skill.license ?? NO_LICENCE}</dd></div>
      <div><dt>Included files <Help about="included files">Files available in this package. The engine is optional when guides can work on their own.</Help></dt>
        <dd><Values items={skill.files}/></dd></div>
      <div><dt>Left-out files <Help about="left-out files">These files stay out of the instructions. Cue never runs installation or package scripts.</Help></dt>
        <dd><Values items={skill.omitted}/></dd></div>
      <div><dt>Declared tools <Help about="declared tools">The skill’s author listed these. Installing it doesn’t turn on any tool.</Help></dt>
        <dd><Values items={skill.tools}/></dd></div>
      <div><dt>Proposed access <Help about="proposed access">What the author says the skill wants to see. Your sharing settings still decide what is sent.</Help></dt>
        <dd><Values items={skill.access}/></dd></div>
    </dl>
    {skill.tools.length + skill.access.length > 0 && <p>Declared tools and access are not granted by installing this skill.</p>}
  </>;
}

function Values({items}: {items: string[]}): React.ReactElement {
  if (!items.length) return <>None</>;
  const list = <ul>{items.map(item => <li key={item}>{item}</li>)}</ul>;
  return items.length > 6 ? <details><summary>{items.length} items</summary>{list}</details> : list;
}

function Instructions({text}: {text: string}): React.ReactElement|null {
  const id = useId();
  if (!text) return null;
  return <>
    <h3 id={id}>Full instructions</h3>
    <pre tabIndex={0} role="region" aria-labelledby={id}>{text}</pre>
  </>;
}

const marks = {same: '  ', remove: '− ', add: '+ '};

function Changes({before, after}: {before: SkillPackage; after: SkillPackage}): React.ReactElement {
  const id = useId();
  const changes = packageChanges(before, after);
  const same = before.instructions === after.instructions;
  return <>
    {changes.length > 0 && <>
      <h3>Changed details</h3>
      <dl>{changes.map(({label, removed, added}) => <div key={label}><dt>{label}</dt><dd><ul>
        {removed.map(value => <li key={'-' + value}><del>− {value}</del></li>)}
        {added.map(value => <li key={'+' + value}><ins>+ {value}</ins></li>)}
      </ul></dd></div>)}</dl>
    </>}
    <h3 id={id}>Changed instructions</h3>
    {same ? <p>None. The instructions are the same in both versions.</p> : <pre tabIndex={0} role="region" aria-labelledby={id}>
      {collapse(diffLines(before.instructions, after.instructions)).map((part, index) => {
        if (part.kind === 'gap') return <i key={index}>{part.count} unchanged lines</i>;
        const Tag = part.kind === 'remove' ? 'del' : part.kind === 'add' ? 'ins' : 'span';
        return <Tag key={index}>{part.lines.map(line => marks[part.kind] + line).join('\n')}</Tag>;
      })}
    </pre>}
  </>;
}

// In the top layer, so the scrolling dialog can't cut it off.
function Help({about, children}: {about: string; children: string}): React.ReactElement {
  const id = useId();
  const tip = useRef<HTMLSpanElement>(null);
  const show = (): void => { if (!tip.current?.matches(':popover-open')) tip.current?.showPopover(); };
  const hide = (): void => tip.current?.hidePopover();
  return <span className="cue-skills-help" onMouseEnter={show} onMouseLeave={hide}>
    <button type="button" aria-label={'About ' + about} aria-describedby={id} onFocus={show} onBlur={hide} onClick={show}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !tip.current?.matches(':popover-open')) return;
        event.preventDefault();
        event.stopPropagation();
        hide();
      }}>?</button>
    <span ref={tip} id={id} role="tooltip" popover="manual">{children}</span>
  </span>;
}
