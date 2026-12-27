import React from 'react';
import {aspect, maxDimension, sizeHint, validFormat, videoPresetIds, videoPresets, videoSize,
  type VideoFormat, type VideoSize} from '../../shared/videoFormat.ts';

type Props = {
  label: string;
  value: VideoFormat;
  onChange: (format: VideoFormat) => void;
  disabled?: boolean;
  project?: {size: VideoSize; selected: boolean; onSelect: () => void};
};

export const FormatSelect = ({label, value, onChange, disabled, project}: Props) => {
  const selected = project?.selected ? 'project' : typeof value === 'string' ? value : 'custom';
  return <select aria-label={label} value={selected} disabled={disabled} onChange={({target}) => {
    if (target.value === 'project') return project?.onSelect();
    if (target.value === 'custom') onChange(videoSize(value));
    else if (validFormat(target.value)) onChange(target.value);
  }}>
    {project && <option value="project">Project · {project.size.width} × {project.size.height}</option>}
    {videoPresetIds.map(id => {
      const preset = videoPresets[id];
      return <option key={id} value={id}>{aspect(preset)} · {preset.name} · {preset.width} × {preset.height}</option>;
    })}
    <option value="custom">Custom size…</option>
  </select>;
};

type PixelProps = {size: VideoSize; onChange: (size: VideoSize) => void; disabled?: boolean};
export const PixelFields = ({size, onChange, disabled}: PixelProps) => {
  const {width, height} = size;
  const field = (side: keyof VideoSize, name: string) => <label>
    {name} (px)
    <input type="number" inputMode="numeric" min={2} max={maxDimension} step={2} aria-label={name+' in pixels'}
      disabled={disabled} value={size[side] || ''} onChange={event => onChange({...size,[side]:Number(event.target.value)})}/>
  </label>;
  return <div className="frame-pixels">
    {field('width','Width')}
    <button type="button" title="Swap width and height" aria-label="Swap width and height" disabled={disabled || width===height}
      onClick={() => onChange({width:height,height:width})}>
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h14l-4-4M17 14H3l4 4"/></svg>
    </button>
    {field('height','Height')}
    {!validFormat(size) && <span role="alert">{sizeHint}</span>}
  </div>;
};
