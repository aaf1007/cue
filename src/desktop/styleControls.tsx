import React, {useState} from 'react';
import {PACING, withCaptionDrawing, type DesktopStyle, type DrawingTarget} from '../../shared/desktopStyle.ts';
import {FONT_NAMES, LOOK_TYPES, TEXT_MOTIONS, type EditDoc, type TextItem} from '../../shared/types.ts';
import {defaultMatch} from '../../shared/referenceMatch.ts';
import {MatchControls} from './MatchControls.tsx';
import {drawingTarget, drawingTiming} from '../captionDrawing.ts';

type Props = {
  style: DesktopStyle;
  update: (next: DesktopStyle) => void;
  edit?: EditDoc | null;
  target?: DrawingTarget;
  choose: (target?: DrawingTarget) => void;
  phrase: string;
  onPhrase: (text: string) => void;
  problem?: string;
  disabled: boolean;
};

function Options<T extends string>({label, items, value, change}: {
  label:string; items: readonly T[]; value:T; change:(value:T)=>void;
}): React.ReactElement {
  return <label className="style-row"><span>{label}</span>
    <select aria-label={label} value={value} onChange={e => change(e.target.value as T)}>
      {items.map(item => <option key={item} value={item}>{item[0].toUpperCase()+item.slice(1)}</option>)}
    </select>
  </label>;
}

function Range({label, min, max, value, change}: {
  label:string; min:number; max:number; value:number; change:(value:number)=>void;
}): React.ReactElement {
  return <label className="style-row"><span>{label}</span>
    <input type="range" aria-label={label} min={min} max={max} value={Math.round(value*100)}
      style={{'--at':(value*100-min)/(max-min)} as React.CSSProperties} onChange={e => change(+e.target.value/100)}/>
    <output>{Math.round(value*100)}%</output>
  </label>;
}

const labelFor = (item: TextItem, index: number): string => (index+1) + '. ' + item.text.slice(0,64);

function DrawingControls({style, update, edit, target, choose, problem}: Props): React.ReactNode {
  const [error,setError] = useState('');
  const captions = edit?.texts.filter(t => t.kind === 'caption' && !t.hidden) ?? [];
  const sources = captions.filter(item => item.originalMotion);
  const item = captions.find(t => t.id === target?.captionId);
  const info = item && edit ? drawingTarget(edit, item) : undefined;
  const {design, ...plain} = style;
  if (!design && !sources.length) return null;
  return <div className="style-drawing">
    {sources.length > 0 && <label className="style-field">Drawing from caption
      <select aria-label="Drawing from caption" value="" onChange={e => {
        const source = sources.find(t => t.id === e.target.value);
        if (!source) return;
        try {
          update(withCaptionDrawing(style, source));
          choose();
          setError('');
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : 'Cannot copy this drawing.');
        }
      }}>
        <option value="">{design ? 'Replace drawing…' : 'Choose a drawing…'}</option>
        {sources.map((t,i) => <option key={t.id} value={t.id}>{labelFor(t,i)}</option>)}
      </select>
    </label>}
    {error && <p role="alert">{error}</p>}
    {design && <>
      <div className="style-row"><strong>Drawing · {design.layers.length} {design.layers.length === 1 ? 'layer' : 'layers'}</strong>
        <button className="cue-pill" onClick={() => {update(plain); choose()}}>Remove</button>
      </div>
      <Options label="Saved timing" items={['words','caption','clip'] as const} value={design.timing.relativeTo}
        change={relativeTo => update({...style, design:{...design, timing:relativeTo === 'words'
          ? {relativeTo, offset:0, tail:.85} : {relativeTo,offset:0,duration:1.4}}})}/>
      {edit && <label className="style-field">Target caption
        <select aria-label="Target caption" value={item?.id ?? ''} onChange={e => choose(e.target.value
          ? {captionId:e.target.value, first:0, count:0} : undefined)}>
          <option value="">Choose replacement words…</option>
          {captions.map((t,i) => <option key={t.id} value={t.id}>{labelFor(t,i)}</option>)}
        </select>
      </label>}
      {item && target && info && edit && <>
        <Options label="This caption" items={['as saved', 'caption', 'clip', 'words'] as const}
          value={target.timing?.relativeTo ?? 'as saved'}
          change={choice => choose({...target, timing:choice === 'as saved' ? undefined : drawingTiming(edit,item,choice)})}/>
        {!info.speech && (target.timing ?? design.timing).relativeTo === 'words' &&
          <p role="alert">Word times are missing. Choose Caption timing for this use.</p>}
        <p>Select a word, then the last word of the phrase.</p>
        <div className="style-words">{info.words.map((word,i) => <button key={i}
          aria-pressed={i >= target.first && i < target.first + target.count}
          onClick={() => choose(target.count === 1
            ? {...target,first:Math.min(target.first,i),count:Math.abs(i-target.first)+1}
            : {...target,first:i,count:1})}>{word}</button>)}</div>
        {item.originalMotion && <p>Applying replaces the drawing on this caption.</p>}
      </>}
      {problem && <p role="alert">{problem}</p>}
      <p>Only the drawing and its timing rule are saved. Select new words for each use.</p>
    </>}
  </div>;
}

export function StyleControls(props: Props): React.ReactElement {
  const {style, update, phrase, onPhrase} = props;
  const [editing, setEditing] = useState(false);
  const name = <label className="style-field">Style name
    <input aria-label="Style name" maxLength={64} value={style.title} onChange={e => update({...style,title:e.target.value})} placeholder="Name your style"/>
  </label>;
  const {pattern} = style;
  if (pattern) return <fieldset className="style-controls" disabled={props.disabled}>
    {name}
    <strong>Finished video · {pattern.shots.length} shots</strong>
    <p>Keep the measured timing and appearance. Choose which parts to reuse.</p>
    <MatchControls firstCut allowMontage requireValid value={pattern.choices ?? defaultMatch}
      onChange={choices => update({...style,pattern:{...pattern,choices}})}/>
    <p>Applying a style here preserves the current cut. Use Studio → Match to preview trims and silent inserts.</p>
    <label className="style-field">Preview text
      <input aria-label="Preview text" maxLength={90} value={phrase} onChange={e => onPhrase(e.target.value)}/>
    </label>
  </fieldset>;
  return <fieldset className="style-controls" disabled={props.disabled}>
    {name}
    <div className="style-tabs">
      <button aria-pressed={!editing} onClick={() => setEditing(false)}>Captions</button>
      <button aria-pressed={editing} onClick={() => setEditing(true)}>Editing</button>
    </div>
    {editing ? <>
      <Options label="Color grade" items={['natural', ...LOOK_TYPES] as const} value={style.grade ?? 'natural'}
        change={grade => update({...style,grade: grade === 'natural' ? null : grade})}/>
      <Options label="Pacing" items={PACING} value={style.pacing} change={pacing => update({...style,pacing})}/>
      <label className="style-field">Editing instructions
        <textarea aria-label="Editing instructions" placeholder="How should Cue edit your footage?" maxLength={2000}
          value={style.instructions} onChange={e => update({...style,instructions:e.target.value})}/>
      </label>
      <p>Pacing and instructions guide future requests. Applying the style keeps your current cuts and timing.</p>
    </> : <>
      <Options label="Typeface" items={FONT_NAMES} value={style.font} change={font => update({...style,font})}/>
      <label className="style-row"><span>Text color</span><input type="color" aria-label="Text color" value={style.color} onChange={e => update({...style,color:e.target.value})}/></label>
      <div className="style-row"><span>Accent</span>
        <div className="style-dots">
          {['#ffffff','#ffdc59','#ff9866','#fe779b','#bdf879','#8bcafa'].map(highlight => <button key={highlight}
            style={{background:highlight}} aria-label={'Use '+highlight} aria-pressed={highlight===style.highlight}
            onClick={() => update({...style,highlight})}/>)}
          <input type="color" aria-label="Custom accent" value={style.highlight} onChange={e => update({...style,highlight:e.target.value})}/>
        </div>
      </div>
      <Range label="Size" min={65} max={145} value={style.scale} change={scale => update({...style,scale})}/>
      <Range label="Position" min={15} max={85} value={style.y} change={y => update({...style,y})}/>
      <Options label="Animation" items={TEXT_MOTIONS} value={style.enter} change={enter => update({...style,enter})}/>
      <label className="style-field">Preview text
        <input aria-label="Preview text" maxLength={90} value={phrase} onChange={e => onPhrase(e.target.value)}/>
      </label>
      <DrawingControls {...props}/>
    </>}
  </fieldset>;
}
