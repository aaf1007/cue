import React, {useImperativeHandle, useMemo, useRef, useState} from 'react';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import {
  applyDesktopStyle, isStarter, STARTER_STYLES, validateDesktopStyle, type DesktopStyle, type DrawingTarget,
} from '../../shared/desktopStyle.ts';
import {motionPlan, textWindow} from '../../shared/texts.ts';
import type {EditDoc} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import {IconBack, IconCheck, IconCopy, IconPlus, IconSearch} from '../components/icons.tsx';
import {StyleControls} from './styleControls.tsx';
import {StyleGallery} from './styleGallery.tsx';
import {StylePlayer} from './stylePlayer.tsx';
import {previewEdit, previewShots, type PreviewFile} from './stylePreview.ts';
import './styles.css';

export type StyleNavigation = {leave: (action: () => void) => void};
type Props = {
  ref?: React.Ref<StyleNavigation>;
  styles: DesktopStyle[];
  videos?:DesktopVideo[];
  posters?: ReadonlyMap<string, string>;
  video?: DesktopVideo | null;
  edit?: EditDoc | null;
  media?: PreviewFile[];
  initialStyleId?: string | null;
  onSave: (style: DesktopStyle) => void | Promise<void>;
  onApply: (next: EditDoc) => void | Promise<void>;
  onNew: (styleId: string) => void;
  onBack?: () => void;
};
type Draft = {style: DesktopStyle; dirty: boolean};
type Binding = {edit: EditDoc; target: DrawingTarget};
const reason = (cause: unknown): string => cause instanceof Error ? cause.message : 'Could not complete this action.';
const copy = (style: DesktopStyle): DesktopStyle => ({
  ...style, id:'s-' + crypto.randomUUID(), title:style.title.slice(0,59) + ' copy', version:1,
});

export function Styles({ref, styles, videos, posters, video, edit, media, initialStyleId, onSave, onApply, onNew, onBack}: Props): React.ReactElement {
  const [query,setQuery] = useState('');
  const [draft,setDraft] = useState<Draft | undefined>(() => {
    const style = styles.find(item => item.id === initialStyleId);
    if (style) return {style, dirty:false};
  });
  const [pair,setPair] = useState<DesktopStyle[]>();
  const [phrase,setPhrase] = useState('A *quiet* morning');
  const [binding,setBinding] = useState<Binding>();
  const [clipId,setClipId] = useState<string>();
  const [notice,setNotice] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [original,setOriginal] = useState(false);
  const discard = useRef<HTMLDialogElement>(null);
  const pending = useRef<() => void>(null);
  const current = video && edit ? edit : null;
  const target = binding?.edit === current ? binding?.target : undefined;
  const shots = useMemo(() => current ? previewShots(current, media ?? [], video?.projectId) : [], [current, media, video?.projectId]);
  const shot = clipId === undefined ? shots[0] : shots.find(s => s.clip.id === clipId);
  const home = !draft && !pair;
  const canApply = !!current;
  const useLabel = canApply ? 'Apply look' : 'Use look';

  function leave(action: () => void): void {
    if (!draft?.dirty) return action();
    if (busy || discard.current?.open) return;
    pending.current = action;
    discard.current?.showModal();
  }
  useImperativeHandle(ref, () => ({leave}));

  function finishDiscard(confirmed: boolean): void {
    const action = pending.current;
    pending.current = null;
    discard.current?.close();
    if (confirmed) action?.();
  }

  function reset(): void {
    setError('');
    setNotice('');
    setOriginal(false);
    setBinding(undefined);
  }

  function gallery(): void {
    reset();
    setDraft(undefined);
    setPair(undefined);
  }

  function customize(style: DesktopStyle, dirty = false): void {
    reset();
    setDraft({style,dirty});
    setPair(undefined);
  }

  function compare(style: DesktopStyle): void {
    reset();
    setPair([style, styles.find(other => other.id !== style.id) ?? STARTER_STYLES[1]]);
  }

  function choose(next?: DrawingTarget): void {
    setBinding(next && current ? {edit:current,target:next} : undefined);
    if (next) setClipId(shots.find(s => s.captions.some(item => item.id === next.captionId))?.clip.id ?? '');
    setError('');
    setOriginal(false);
  }

  async function save(style: DesktopStyle): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const snapshot = {...style,title:style.title.trim()};
      validateDesktopStyle(snapshot);
      await onSave(snapshot);
      setDraft({style:snapshot,dirty:false});
      setNotice(`Saved · Version ${snapshot.version}`);
    } catch (cause) {
      setError(reason(cause));
    } finally {
      setBusy(false);
    }
  }

  async function useStyle(style: DesktopStyle): Promise<void> {
    if (!current) return onNew(style.id);
    if (pair && style.design) {
      customize(style);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const next = applyDesktopStyle(current, style, target);
      await onApply(next);
      setNotice('Look applied. Undo in the editor.');
    } catch (cause) {
      setError(reason(cause));
    } finally {
      setBusy(false);
    }
  }

  const preview = useMemo(() => {
    const choices = draft ? [draft.style] : pair ?? [];
    let problem: string | undefined;
    let focusFrame: number | undefined;
    const views = choices.map(style => {
      try {
        const view = previewEdit({style,edit:current,shot,phrase,target:target?.count ? target : undefined});
        if (original && current && shot) return {...current, texts: shot.captions};
        const item = view.texts.find(t => t.id === target?.captionId) ?? view.texts[0];
        const window = item && textWindow(view,item);
        if (window && (shot || item.originalMotion)) {
          const motion = motionPlan(view).drawings.get(item);
          focusFrame = window.from - (shot?.from ?? 0) + (motion ? motion.from + Math.round(motion.len*.62) : Math.min(Math.floor(window.len/2),view.fps));
        }
        return view;
      } catch (cause) {
        problem = reason(cause);
        const {design, ...look} = style;
        return previewEdit({style:look, edit:current, shot, phrase});
      }
    });
    return {views, problem, focusFrame};
  },[draft,pair,current,shot,phrase,target,original]);
  const url = shot && video ? mediaUrl(video.id, shot.file) : undefined;
  const missingWords = current && draft?.style.design && !target?.count;
  const clockProblem = useMemo(() => {
    if (!current || !target?.count || !draft?.style.design) return;
    // Even when playing the neutral sample, validate against the actual cut's
    // word clock and total drawing budget before offering Apply.
    try {
      applyDesktopStyle(current, {...draft.style, title:'Preview', instructions:''}, target);
    } catch (cause) {
      return reason(cause);
    }
  }, [current, target, draft]);
  const problem = clockProblem || preview.problem;
  const back = <button className="cue-icon" disabled={busy} aria-label="Back to saved looks"
    onClick={() => leave(gallery)}><IconBack/></button>;

  return <>
    <header className="cue-bar style-bar">
      {home ? <>
        {onBack && video && <button className="cue-icon" aria-label="Back to video" onClick={onBack}><IconBack/></button>}
        <strong>Saved looks</strong>
        <label className="style-search"><IconSearch/><input type="search" aria-label="Search looks" placeholder="Search looks"
          spellCheck={false} value={query} onChange={e => setQuery(e.target.value)}/></label>
        <button className="cue-pill cue-primary" aria-label="New look" onClick={() => customize({
          ...copy(STARTER_STYLES[1]), title:'', instructions:'', highlight:'#ffda30', y:.65, scale:1,
        },true)}><IconPlus/><span>New look</span></button>
      </> : <>
        {back}<strong>Saved looks</strong><span className="style-crumb">/</span>
        <strong className="style-title">{pair ? 'Compare' : draft?.style.title || 'New look'}</strong>
        {draft && <>
          <button className="cue-icon" disabled={busy} aria-label="Duplicate look" title="Duplicate look"
            onClick={() => customize(copy(draft.style),true)}><IconCopy/></button>
          {draft.dirty ? <button className="cue-pill cue-primary" disabled={busy} onClick={() => void save(draft.style)}>
            <IconCheck/>{busy ? 'Saving…':'Save look'}
          </button> : <button className="cue-pill cue-primary" disabled={busy || !!missingWords || !!problem}
            onClick={() => void useStyle(draft.style)}>{useLabel}</button>}
        </>}
      </>}
    </header>
    <main className="cue-page cue-panel style-page">
      {home ? <StyleGallery videos={videos} posters={posters} styles={styles} query={query} clear={() => setQuery('')} compare={compare}
        duplicate={style => customize(copy(style),true)} customize={customize}/> :
      <div className="style-workspace" data-compare={!!pair}>
        <section className="style-studio">
          <div className="style-row">
            <select aria-label="Preview clip" value={shot?.clip.id ?? ''} onChange={e => {
              setClipId(e.target.value); setOriginal(false); setBinding(undefined); setError('');
            }}>
              {shots.map(s => <option key={s.clip.id} value={s.clip.id}>Shot {s.index+1} · {video?.title}</option>)}
              <option value="">Sample clip</option>
            </select>
            {draft && shot && <button className="cue-pill" aria-pressed={original}
              onClick={() => setOriginal(!original)}>{original ? 'Show styling' : 'Hide styling'}</button>}
            {current && !shots.length && <small>Footage unavailable or protected</small>}
          </div>
          {pair && <div className="style-pair">{pair.map((style,i) =>
            <select key={i} aria-label={'Look '+(i+1)} value={style.id}
              onChange={e => setPair(pair.map((s,j) => i === j ? styles.find(entry => entry.id === e.target.value)! : s))}>
              {styles.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
            </select>)}</div>}
          <StylePlayer key={JSON.stringify([url,shot?.clip.id,pair?.length])} views={preview.views} shot={shot} url={url}
            focusFrame={preview.focusFrame} onUnavailable={() => {setClipId('');setError('The clip could not play. Showing the sample.')}}/>
          {pair && <>
            <div className="style-pair">{pair.map((style,i) => <div key={i}>
              <button className="cue-pill" onClick={() => customize(style)}>Customize</button>
              <button className="cue-pill" disabled={busy || !!preview.problem} onClick={() => void useStyle(style)}>
                {style.design && current ? 'Choose words' : useLabel}
              </button>
            </div>)}</div>
            {!shot?.captions.length && <input className="style-example" aria-label="Preview text" maxLength={90} value={phrase}
              onChange={e => setPhrase(e.target.value)}/>}
          </>}
          {error || problem ? <div role="alert">{error || problem}</div>
            : <div role="status">{notice || (missingWords ? 'Choose a target caption and replacement words.' :
              pair?.some(s => s.design) && shot?.captions.length ? 'Choose words to preview a saved drawing on this cut.' :
              !shot?.captions.length ? 'Preview text stays in this preview.' : 'Previewing captions and color on this shot.')}</div>}
        </section>
        {draft && <StyleControls style={draft.style} edit={current} target={target} choose={choose} phrase={phrase}
          disabled={busy} problem={problem} onPhrase={text => {
            setPhrase(text);
            if (shot?.captions.length) setClipId('');
            setOriginal(false);
          }}
          update={next => {
            const style = draft.dirty ? next : isStarter(next.id)
              ? {...copy(next),title:next.title === draft.style.title ? next.title+' copy' : next.title}
              : {...next, version:next.version+1};
            setDraft({style,dirty:true});
            setOriginal(false);
            setError('');
            setNotice('');
          }}/>}
      </div>}
      <dialog className="style-menu" ref={discard} aria-label="Unsaved changes" onCancel={() => {pending.current = null;}}>
        <strong>Discard unsaved changes?</strong>
        <button onClick={() => finishDiscard(false)}>Keep editing</button>
        <button onClick={() => finishDiscard(true)}>Discard</button>
      </dialog>
    </main>
  </>;
}
