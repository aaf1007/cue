// What is behind the person in a shot, and how finding them goes.
import React from 'react';
import {BACKDROP_COLOR, setBackdrop} from '../../shared/backdrop.ts';
import type {Backdrop, BackdropType, Clip} from '../../shared/types.ts';
import {withoutPerson, type Mattes} from '../mattes.ts';
import type {Update} from './EditView.tsx';
import {Num, Section} from './InspectorParts.tsx';
import '../backdrop.css';

const CHOICES: [type: BackdropType | undefined, name: string, title: string][] = [
  [undefined, 'Original', 'As it was filmed'],
  ['blur', 'Blur', 'The room out of focus behind the person'],
  ['grey', 'B&W', 'The room in black and white, the person in color'],
  ['dark', 'Dark', 'The room in the dark'],
  ['color', 'Color', 'A plain color behind the person'],
];

const fileName = (src: string): string => src.replace(/^raw\//, '');

export const BackdropSection: React.FC<{clip: Clip; mattes: Mattes; update: Update; endGroup: () => void}> = ({clip, mattes, update, endGroup}) => {
  const now = clip.backdrop;
  const set = (backdrop: Backdrop | undefined, group?: string) => update((e) => setBackdrop(e, backdrop, clip.id), group ? {group: `${clip.id}:${group}`} : undefined);
  const at = mattes.at[clip.src];
  const failed = now && mattes.failed[clip.src];
  return (
    <Section panel="clip" title="Background">
      <div className="field">
        <div className="seg" role="group" aria-label="Background" data-field="backdrop">
          {CHOICES.map(([type, name, title]) => (
            <button key={name} type="button" title={title} aria-pressed={now?.type === type} className={now?.type === type ? 'on' : ''}
              onClick={() => set(type && {type, ...(now?.amount !== undefined ? {amount: now.amount} : {}), ...(now?.color ? {color: now.color} : {})})}>{name}</button>
          ))}
        </div>
      </div>
      {now && now.type !== 'color' ? (
        <Num label="Strength" unit="%" field="backdropAmount" value={Math.round((now.amount ?? 1) * 100)} step={5} min={0} max={100} slider={{min: 0, max: 100, step: 1}} onBlur={endGroup}
          onChange={(percent) => set({...now, amount: Math.min(1, Math.max(0, percent / 100))}, 'backdrop')} />
      ) : null}
      {now?.type === 'color' ? (
        <div className="field">
          <span>Color</span>
          <span className="insp-swatch">
            <input type="color" aria-label="Background color" value={now.color ?? BACKDROP_COLOR} onChange={(e) => set({...now, color: e.target.value.toUpperCase()}, 'backdrop')} onBlur={endGroup} />
            <span>{now.color ?? BACKDROP_COLOR}</span>
          </span>
        </div>
      ) : null}
      {now && at !== undefined ? <p className="muted small" role="status">Finding the person… {Math.round(at * 100)}%</p> : null}
      {failed ? <p className="bin-error" role="alert">{failed}</p> : null}
    </Section>
  );
};

// Beside the video: what is being looked at, and what was not found, with a way out.
export const MatteNotice: React.FC<{mattes: Mattes; needed: string[]; update: Update}> = ({mattes, needed, update}) => (
  <>
    {needed.filter((src) => src in mattes.at).map((src) => (
      <div key={src} className="banner quiet" role="status" data-matte={src}><span>Finding the person in {fileName(src)}, {Math.round(mattes.at[src] * 100)}%. The preview shows the shot as it was filmed until then.</span></div>
    ))}
    {needed.filter((src) => src in mattes.failed).map((src) => (
      <div key={src} className="banner error" role="alert" data-matte-failed={src}>
        <span>{mattes.failed[src]} Its shots keep their own background, and words stay in front.</span>
        <button type="button" onClick={() => update((e) => withoutPerson(e, src))}>Turn it off</button>
      </div>
    ))}
  </>
);
