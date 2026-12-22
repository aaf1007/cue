import React, {useId, useMemo, useState} from 'react';
import {clipSpans} from '../../shared/texts.ts';
import type {Box, Clip, EditDoc} from '../../shared/types.ts';
import {blurSeconds, blurStatus, markBlurTime, showSeconds, typeBlurTime, wholeShot, type BlurEdge, type BlurStatus, type BlurTimingResult} from '../blurTiming.ts';
import {canon} from '../util.ts';
import '../blurTiming.css';

type Props = {
  edit: EditDoc;
  clip: Clip;
  box: Box;
  index: number;
  frame: number;
  onChange: (box: Box) => void; // one undo step each
};
// `clip`: the shot as it was, so neither outlives a change to it.
type Draft = {clip: Clip; edge: BlurEdge; text: string};
type Problem = {clip: Clip; edge?: BlurEdge; text: string};

const EDGES: {edge: BlurEdge; label: string; mark: string; hint: string}[] = [
  {edge: 'from', label: 'Start (s)', mark: 'Start here', hint: 'Make this the first blurred frame'},
  {edge: 'to', label: 'End (s)', mark: 'End here', hint: 'Make this the last blurred frame'},
];
const STATUS: Record<BlurStatus, string> = {
  on: 'Blurred on this frame.',
  off: 'Not blurred on this frame.',
  outside: 'The playhead is outside this shot.',
  never: 'This box blurs no frame of this shot. Set new times or choose Whole shot.',
};

// When a blur box is on: typed in source seconds (applied on Enter or blur, Escape drops it), or set from the
// frame on screen. A time that would leave the box off on every frame is refused.
export const BlurTiming: React.FC<Props> = ({edit, clip, box, index, frame, onChange}) => {
  const problemId = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [lastProblem, setProblem] = useState<Problem | null>(null);
  const problem = lastProblem?.clip === clip ? lastProblem : null;
  const start = useMemo(() => clipSpans(edit).find((s) => s.clip.id === clip.id)?.from ?? 0, [edit, clip.id]);
  const offset = frame - start;
  const status = blurStatus(clip, edit.fps, box, offset);
  const whole = box.from == null && box.to == null;

  const apply = (result: BlurTimingResult, edge?: BlurEdge): void => {
    if ('problem' in result) return setProblem({clip, edge, text: `Not changed. ${result.problem}`});
    setProblem(null);
    if (result.box !== box) onChange(result.box);
  };
  const commit = (leaving: boolean): void => {
    if (!draft) return;
    const stale = canon(draft.clip) !== canon(clip); // e.g. the assistant changed the shot meanwhile
    const result: BlurTimingResult = stale ? {problem: 'This shot changed while you typed.'} : typeBlurTime(clip, edit.fps, box, draft.edge, draft.text);
    if (stale || leaving || 'box' in result) setDraft(null);
    apply(result, draft.edge);
  };
  // A field keeps every key. A button keeps the two that press it, so the arrows still step frames.
  const keepKeys = (e: React.KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement || e.key === ' ' || e.key === 'Enter') e.stopPropagation();
  };

  return (
    <div className="blur-time" role="group" aria-label={`Blur ${index + 1} timing`} onKeyDown={keepKeys}>
      <div className="row">
        {EDGES.map(({edge, label}) => (
          <label key={edge} className="field">
            <span>{label}</span>
            <input
              type="number"
              step={0.05}
              min={clip.in}
              max={clip.out}
              value={draft?.edge === edge ? draft.text : showSeconds(blurSeconds(clip, box, edge))}
              aria-invalid={draft?.edge === edge && problem?.edge === edge}
              aria-describedby={problem?.edge === edge ? problemId : undefined}
              onChange={(e) => {
                setDraft({clip: draft?.edge === edge ? draft.clip : clip, edge, text: e.target.value});
                setProblem(null);
              }}
              onBlur={() => commit(true)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commit(false);
                if (e.key !== 'Escape') return;
                setDraft(null);
                setProblem(null);
              }}
            />
          </label>
        ))}
      </div>
      <div className="insp-btns">
        {EDGES.map(({edge, mark, hint}) => {
          const result = markBlurTime(clip, edit.fps, box, edge, offset);
          const blocked = 'problem' in result;
          return (
            <button key={edge} type="button" aria-disabled={blocked} title={blocked ? result.problem : hint} onClick={() => apply(result)}>{mark}</button>
          );
        })}
        <button type="button" className={whole ? 'on' : ''} aria-pressed={whole} onClick={() => apply({box: wholeShot(box)})}>Whole shot</button>
      </div>
      <p className={`small blur-${status}`}>{STATUS[status]}</p>
      {problem ? <p id={problemId} className="small blur-problem" role="alert">{problem.text}</p> : null}
    </div>
  );
};
