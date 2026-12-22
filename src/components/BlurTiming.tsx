import React, {useId, useMemo, useState} from 'react';
import {clipSpans} from '../../shared/texts.ts';
import type {Box, Clip, EditDoc} from '../../shared/types.ts';
import {BLUR_SIDES, blurAreaProblem, blurSeconds, blurStatus, markBlurTime, showSeconds, showSide, typeBlurArea, typeBlurTime, wholeShot, type BlurEdge, type BlurSide, type BlurStatus, type BlurTimingResult} from '../blurTiming.ts';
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
type Field = BlurSide | BlurEdge;
// `clip`: the shot as it was, so neither outlives a change to it.
type Draft = {clip: Clip; field: Field; text: string};
type Problem = {clip: Clip; field?: Field; text: string};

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

// Where a blur box is and when it is on: typed (applied on Enter or blur, Escape drops it), the times in source
// seconds or set from the frame on screen. A number that would leave nothing blurred is refused.
export const BlurTiming: React.FC<Props> = ({edit, clip, box, index, frame, onChange}) => {
  const problemId = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [lastProblem, setProblem] = useState<Problem | null>(null);
  const problem = lastProblem?.clip === clip ? lastProblem : null;
  const start = useMemo(() => clipSpans(edit).find((s) => s.clip.id === clip.id)?.from ?? 0, [edit, clip.id]);
  const offset = frame - start;
  const status = blurStatus(clip, edit.fps, box, offset);
  const areaProblem = blurAreaProblem(edit, box); // a saved box that covers nothing, whatever its times
  const whole = box.from == null && box.to == null;

  const apply = (result: BlurTimingResult, field?: Field): void => {
    if ('problem' in result) return setProblem({clip, field, text: `Not changed. ${result.problem}`});
    setProblem(null);
    if (result.box !== box) onChange(result.box);
  };
  const typeField = (field: Field, text: string): BlurTimingResult =>
    field === 'from' || field === 'to' ? typeBlurTime(clip, edit.fps, box, field, text) : typeBlurArea(edit, box, field, text);
  const commit = (leaving: boolean): void => {
    if (!draft) return;
    const stale = canon(draft.clip) !== canon(clip); // e.g. the assistant changed the shot meanwhile
    const result: BlurTimingResult = stale ? {problem: 'This shot changed while you typed.'} : typeField(draft.field, draft.text);
    if (stale || leaving || 'box' in result) setDraft(null);
    apply(result, draft.field);
  };
  // A field keeps every key. A button keeps the two that press it, so the arrows still step frames.
  const keepKeys = (e: React.KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement || e.key === ' ' || e.key === 'Enter') e.stopPropagation();
  };

  const numberField = (field: Field, label: string, shown: string, range: {step: number; min: number; max: number}): React.ReactElement => (
    <label key={field} className="field">
      <span>{label}</span>
      <input
        type="number"
        {...range}
        value={draft?.field === field ? draft.text : shown}
        aria-invalid={draft?.field === field && problem?.field === field}
        aria-describedby={problem?.field === field ? problemId : undefined}
        onChange={(e) => {
          setDraft({clip: draft?.field === field ? draft.clip : clip, field, text: e.target.value});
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
  );
  const problemText = problem ? <p id={problemId} className="small blur-problem" role="alert">{problem.text}</p> : null;
  const inArea = BLUR_SIDES.some((side) => side === problem?.field);

  return (
    <>
      <div className="row grid4 blur-area" role="group" aria-label={`Blur ${index + 1} position and size`} onKeyDown={keepKeys}>
        {BLUR_SIDES.map((side) => numberField(side, side, showSide(box, side), {step: 0.02, min: 0, max: 1}))}
      </div>
      {inArea ? problemText : null}
      <div className="blur-time" role="group" aria-label={`Blur ${index + 1} timing`} onKeyDown={keepKeys}>
        <div className="row">
          {EDGES.map(({edge, label}) => numberField(edge, label, showSeconds(blurSeconds(clip, box, edge)), {step: 0.05, min: clip.in, max: clip.out}))}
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
        <p className={`small blur-${areaProblem ? 'never' : status}`}>{areaProblem ? `Fix this box: ${areaProblem}` : STATUS[status]}</p>
        {inArea ? null : problemText}
      </div>
    </>
  );
};
