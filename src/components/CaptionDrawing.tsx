import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Player} from '@remotion/player';
import {lookFor} from '../../remotion/styles.ts';
import {TextLayer} from '../../remotion/text.tsx';
import {linePath} from '../../remotion/textMotion.ts';
import {MAX_ANCHOR_WORDS, MAX_MOTION_SECONDS, MotionError, type MotionDesign, type MotionLayer} from '../../shared/motionDesign.ts';
import {coralBurst, yellowLoop} from '../../shared/motionExamples.ts';
import {patchText} from '../../shared/texts.ts';
import type {EditDoc, TextItem} from '../../shared/types.ts';
import {drawingTarget, drawingTiming, reviewDrawing, startDrawing} from '../captionDrawing.ts';
import {measureTexts} from './TextOverlay.tsx';
import type {Update} from './EditView.tsx';
import type {TextTab} from './WorkspaceChrome.tsx';
import {IconClose, IconTrash, IconUp} from './icons.tsx';
import '../captionDrawing.css';

type Props = {edit: EditDoc; text: TextItem; update: Update};
type Timing = MotionDesign['timing'];
const nudges = [
  {direction: 'left', axis: 'x', amount: -2, angle: -90},
  {direction: 'up', axis: 'y', amount: -5, angle: 0},
  {direction: 'down', axis: 'y', amount: 5, angle: 180},
  {direction: 'right', axis: 'x', amount: 2, angle: 90},
] as const;
const examples = [
  {name: 'Yellow loop', id: 'loop', design: yellowLoop},
  {name: 'Coral burst', id: 'burst', design: coralBurst},
];

function Sample({design}: {design: MotionDesign}): React.ReactElement {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 26" width="48" height="26" fill="none" strokeLinecap="round" strokeLinejoin="round">
      {design.layers.map((layer, i) => <path key={i} stroke={layer.color} strokeWidth={1.8} d={linePath(layer.path, {x: 6, y: 5, width: 31, height: 15})} />)}
    </svg>
  );
}

// A broken drawing stays reachable on every tab, including when sections are folded.
export function CaptionDrawing({edit, text, update, tab}: Props & {tab: TextTab}): React.ReactNode {
  const [choice, open] = useState<string | null>(null);
  const target = useMemo(() => drawingTarget(edit, text), [edit, text]);
  const {problem, unavailable, words} = target;
  const motion = text.originalMotion;
  if (tab !== 'text' && tab !== 'motion' && !problem) return null;
  const phrase = motion && !problem ? words.slice(motion.anchor.first, motion.anchor.first + motion.anchor.count).join(' ') : undefined;
  const message = unavailable ?? problem;
  return (
    <div className="drawing-tools" role="group" aria-label="Caption drawing" onKeyDown={e => {
      if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
    }}>
      {message && <p className="warning" role="status">{message}</p>}
      {motion !== undefined ? (
        <div className="row">
          <button className="drawing-choice" data-drawing={problem ? 'repair' : 'edit'} aria-haspopup="dialog" disabled={!!unavailable}
            aria-label={problem ? 'Repair drawing' : 'Edit drawing'} onClick={() => open('saved')}>
            {!unavailable && <Sample design={motion.design} />}
            {problem ? 'Repair drawing' : 'Edit drawing'}
            {!problem && <span title={phrase}>{phrase}</span>}
          </button>
          <button className="icon-btn" data-drawing="remove" aria-label="Remove drawing" title="Remove drawing"
            onClick={() => update(e => patchText(e, text.id, {originalMotion: undefined}))}><IconTrash /></button>
        </div>
      ) : tab === 'motion' ? (
        <>
          <b>Draw on words</b>
          <div className="row">
            {examples.map(({name, id, design}) => (
              <button key={id} className="drawing-choice" data-drawing={id} disabled={!!unavailable} aria-haspopup="dialog"
                onClick={() => open(id)}><Sample design={design} />{name}</button>
            ))}
          </div>
        </>
      ) : (
        <button className="drawing-choice" data-drawing="add" disabled={!!unavailable} aria-haspopup="dialog"
          onClick={() => open('loop')}><Sample design={yellowLoop} />Draw on words</button>
      )}
      {choice && <DrawingDialog edit={edit} text={text} update={update} initial={choice} target={target} close={() => open(null)} />}
    </div>
  );
}

function CaptionPreview({edit, id, from}: {edit: EditDoc; id: string; from: number}): React.ReactElement {
  // Magnifying the rendered caption preserves line breaks and the relative stroke weight.
  const ruler = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = ruler.current!;
    // The player can mount before showModal gives it a measurable size.
    const fit = (): void => {
      const box = measureTexts(root, edit).get(id);
      if (!box) return;
      const scale = Math.min(4, edit.width * 0.7 / box.width, edit.width * 0.65 / box.height);
      const x = edit.width / 2 - (box.x + box.width / 2) * scale;
      const y = edit.width * 0.45 - (box.y + box.height / 2) * scale;
      root.parentElement!.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    };
    const observer = new ResizeObserver(fit);
    observer.observe(root);
    document.fonts.addEventListener('loadingdone', fit);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', fit);
    };
  }, [edit, id]);
  return (
    <div style={{position: 'absolute', width: edit.width, height: edit.height, transformOrigin: 'top left'}}>
      <TextLayer edit={edit} look={lookFor(edit.style)} from={from} show={key => key === id} />
      <div ref={ruler} style={{position: 'absolute', inset: 0}} />
    </div>
  );
}

type DialogProps = Props & {initial: string; target: ReturnType<typeof drawingTarget>; close: () => void};

function DrawingDialog({edit, text, update, initial, target, close}: DialogProps): React.ReactPortal {
  const dialog = useRef<HTMLDialogElement>(null);
  const [original] = useState(edit);
  const [choice, setChoice] = useState(initial);
  const load = (name: string): ReturnType<typeof startDrawing> => startDrawing(edit, text, examples.find(x => x.id === name)?.design);
  const [draft, setDraft] = useState(() => load(initial));
  const [index, setIndex] = useState(0);
  const {design, first, count, shift = {x: 0, y: 0}} = draft;
  const {timing, layers} = design;
  const layer = layers[index];
  const {speech, words} = target;
  const review = useMemo(() => {
    if (original !== edit) return 'The cut changed. Close this preview and reopen the drawing.';
    try {
      return reviewDrawing(edit, text, draft);
    } catch (error) {
      if (!(error instanceof MotionError)) throw error;
      return error.message;
    }
  }, [original, edit, text, draft]);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  const stroke = (patch: Partial<MotionLayer>): void =>
    setDraft({...draft, design: {...design, layers: layers.map((l, i) => i === index ? {...l, ...patch} : l)}});
  const time = (next: Timing): void => setDraft({...draft, design: {...design, timing: next}});
  const clock = (relativeTo: Timing['relativeTo']): void => {
    time(drawingTiming(edit, text, relativeTo, timing.relativeTo === 'words' ? undefined : timing.duration));
  };
  const apply = (): void => {
    if (typeof review === 'string') return;
    update(current => current === edit ? review.edit : current);
    close();
  };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const options = (start: number, end: number): React.ReactElement[] => words.slice(start, end).map((word, i) => (
    <option key={start + i} value={start + i}>{start + i + 1} · {word}</option>
  ));
  return createPortal(
    <dialog ref={dialog} className="cut-review drawing-dialog" aria-label="Caption drawing" onCancel={close} onKeyDown={e => e.stopPropagation()}>
      <div className="review-top">
        <b>{target.problem ? 'Repair drawing' : text.originalMotion ? 'Edit drawing' : 'Draw on words'}</b>
        <button className="icon-btn" aria-label="Close drawing" onClick={close}><IconClose /></button>
      </div>
      <div className="drawing-body">
        <div className="review-player">
          {typeof review === 'string' ? <span>Preview paused</span> : (
            <Player key={review.from + '-' + review.len} component={CaptionPreview} inputProps={{edit: review.preview, id: text.id, from: review.from}}
              durationInFrames={review.len} compositionWidth={edit.width} compositionHeight={edit.width} fps={edit.fps}
              controls loop showVolumeControls={false} autoPlay={!reduced} initialFrame={reduced ? Math.floor(review.len * 0.6) : 0} spaceKeyToPlayOrPause={false}
              style={{width: '100%', height: '100%'}} numberOfSharedAudioTags={0} acknowledgeRemotionLicense
              errorFallback={({error}) => <span>{error.message}</span>} />
          )}
        </div>
        <div className="drawing-fields">
          <div className="drawing-pair">
            <label className="field">
              <span>First word</span>
              <select aria-label="First word" value={first} onChange={e => setDraft({...draft, first: Number(e.target.value), count: 1})}>
                {first < 0 && <option value={-1} disabled>Choose a word</option>}
                {options(0, words.length)}
              </select>
            </label>
            <label className="field">
              <span>Last word{words.length > MAX_ANCHOR_WORDS && ` · up to ${MAX_ANCHOR_WORDS}`}</span>
              <select aria-label="Last word" value={first + count - 1} disabled={first < 0} onChange={e => setDraft({...draft, count: Number(e.target.value) - first + 1})}>
                {first >= 0 && options(first, first + MAX_ANCHOR_WORDS)}
              </select>
            </label>
          </div>
          <p className="drawing-phrase">{count ? words.slice(first, first + count).join(' ') : 'Choose the first and last words.'}</p>
          <div className="drawing-pair">
            <label className="field">
              <span>Design</span>
              <select aria-label="Drawing design" value={choice}
                onChange={e => {
                  setChoice(e.target.value);
                  setDraft({...draft, design: load(e.target.value).design, shift: undefined});
                  setIndex(0);
                }}>
                {text.originalMotion && <option value="saved">Current drawing</option>}
                {examples.map(({id, name}) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Layer</span>
              <select aria-label="Layer" value={index} disabled={layers.length === 1} onChange={e => setIndex(Number(e.target.value))}>
                {layers.map((_, i) => <option key={i} value={i}>Layer {i + 1}</option>)}
              </select>
            </label>
          </div>
          <div className="drawing-pair">
            <label className="field">
              <span>Stroke color</span>
              <span className="insp-swatch">
                <input aria-label="Stroke color" type="color" value={layer.color} onChange={e => stroke({color: e.target.value.toUpperCase()})} />
                <span>{layer.color}</span>
              </span>
            </label>
            <DrawingNumber label="Stroke width" unit="px" min={0.25} max={32} value={layer.width} onChange={width => stroke({width})} />
          </div>
          <div className="drawing-move" role="group" aria-label="Move drawing">
            <span>Move drawing</span>
            {nudges.map(({direction, axis, amount, angle}) => (
              <button key={direction} className="icon-btn" aria-label={`Move drawing ${direction}`} title={`Move ${direction} by ${Math.abs(amount)}%`}
                onClick={() => setDraft({...draft, shift: {...shift, [axis]: shift[axis] + amount}})}>
                <span style={{transform: `rotate(${angle}deg)`}}><IconUp /></span>
              </button>
            ))}
            <button className="link" aria-label="Reset drawing position" disabled={!shift.x && !shift.y} onClick={() => setDraft({...draft, shift: undefined})}>Reset</button>
          </div>
          <label className="field">
            <span>Timing</span>
            <select aria-label="Drawing timing" value={timing.relativeTo} onChange={e => clock(e.target.value as Timing['relativeTo'])}>
              <option value="caption">Caption start</option>
              <option value="words" disabled={!speech}>{speech ? 'Spoken words' : 'Spoken words · needs word times'}</option>
              <option value="clip" disabled={!text.clip}>Clip start</option>
            </select>
          </label>
          <div className="drawing-pair">
            <DrawingNumber label="Offset" unit="s" min={-MAX_MOTION_SECONDS} max={3600} value={timing.offset} onChange={offset => time({...timing, offset})} />
            {timing.relativeTo === 'words'
              ? <DrawingNumber label="After last word" unit="s" min={0} max={MAX_MOTION_SECONDS} value={timing.tail} onChange={tail => time({...timing, tail})} />
              : <DrawingNumber label="Duration" unit="s" min={0.01} max={MAX_MOTION_SECONDS} value={timing.duration} onChange={duration => time({...timing, duration})} />}
          </div>
        </div>
      </div>
      <div className="drawing-footer">
        {typeof review === 'string' ? <span role="alert">{review}</span> : <span>{text.hidden ? 'Hidden caption' : 'Caption detail'} · {(review.len / edit.fps).toFixed(2)} s</span>}
        <div className="row">
          <button onClick={close}>Cancel</button>
          <button className="primary" data-drawing="apply" disabled={typeof review === 'string'} onClick={apply}>Apply drawing</button>
        </div>
      </div>
    </dialog>, document.body,
  );
}

type NumberProps = {label: string; unit: string; value: number; min: number; max: number; onChange: (value: number) => void};

function DrawingNumber({label, unit, value, min, max, onChange}: NumberProps): React.ReactElement {
  return (
    <label className="field">
      <span>{label}</span>
      <span className="num">
        <input type="number" aria-label={label} min={min} max={max} step={unit === 'px' ? 0.25 : 0.01} value={Number.isFinite(value) ? value : ''}
          onChange={e => onChange(e.target.valueAsNumber)} />
        <i className="unit">{unit}</i>
      </span>
    </label>
  );
}
