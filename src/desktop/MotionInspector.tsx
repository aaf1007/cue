import React, {useState} from 'react';
import {allLayers, hasLocks, updateLayer} from '../../shared/motionTimeline.ts';
import {moveLayer, scenePose, solidFill, validateScene, type MotionScene, type SceneKey, type SceneLayer, type ScenePose} from '../../shared/scene.ts';
import {FONT_NAMES} from '../../shared/types.ts';
import './motionInspector.css';

type Props = {
  scene: MotionScene;
  selected?: string;
  onSelect: (layer?: string) => void;
  onChange: (scene: MotionScene) => void;
  onCompile: (params: Record<string, number>) => void;
  disabled: boolean;
};

type FieldProps = {label: string; value: string; onValue: (value: string) => void; multiline?: boolean; disabled?: boolean};

function Field({label, value, onValue, multiline, disabled}: FieldProps) {
  const [draft, setDraft] = useState<string>();
  const control = {
    value: draft ?? value, disabled,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value),
    onBlur() {
      if (draft !== undefined && draft !== value && !disabled) onValue(draft);
      setDraft(undefined);
    },
    onKeyDown(event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setDraft(undefined);
      }
      if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        event.currentTarget.blur();
      }
    },
  };
  return <label>{label}{multiline ? <textarea rows={2} {...control} /> : <input type="text" {...control} />}</label>;
}

type NumberProps = {label: string; value: number; set: (n: number) => void; disabled?: boolean; integer?: boolean};
function Numeric({label, value, set, disabled, integer}: NumberProps) {
  const [draft, setDraft] = useState<string>();
  const display = Number(value.toFixed(6));
  return <label>{label}<input type="number" disabled={disabled} step={integer ? 1 : 'any'} value={draft ?? display}
    onChange={event => setDraft(event.target.value)}
    onBlur={() => {
      if (!disabled && draft && Number(draft) !== display && Number.isFinite(Number(draft))) set(Number(draft));
      setDraft(undefined);
    }}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setDraft(undefined);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        event.currentTarget.blur();
      }
    }}/></label>;
}

function Paint({label, value, onValue}: FieldProps) {
  const color = value.startsWith('#') ? value.slice(1) : '';
  const rgb = color.length < 5 ? color.slice(0, 3).replace(/./g, '$&$&') : color.slice(0, 6);
  const alpha = color.length === 4 ? color[3].repeat(2) : color.slice(6);
  return <div className="mi-paint">
    <input type="color" aria-label={label + ' color'} value={rgb ? '#' + rgb : '#ffffff'} onChange={event => onValue(event.target.value + alpha)} />
    <Field label={label} value={value} onValue={value => onValue(value.trim() || 'none')} />
  </div>;
}

const channels: [keyof ScenePose, string][] = [
  ['x', 'X'], ['y', 'Y'], ['scale', 'Scale'], ['rotate', 'Rotation °'], ['opacity', 'Opacity'], ['draw', 'Draw'],
  ['scaleX', 'Scale X'], ['scaleY', 'Scale Y'],
];

type LayerProps = {layer: SceneLayer; change: (layer: SceneLayer) => void};

function FillControls({layer, change}: LayerProps) {
  const {gradient} = layer;
  const fill = layer.fill ?? (layer.stroke ? 'none' : '#ffffff');
  const base = fill.startsWith('#') ? fill : '#ffffff';
  const colors = gradient?.colors ?? [base, /^#f+$/i.test(base) ? '#2563eb' : '#ffffff'];
  const setColors = (colors: string[]) => gradient && change({...layer, gradient: {...gradient, colors}});
  return <>
    {layer.type !== 'group' && <label>Fill style<select value={gradient?.type ?? 'solid'} onChange={event => {
      const type = event.target.value;
      if (type === 'linear' || type === 'radial') {
        change({...layer, gradient: {type, colors, ...(type === 'linear' && {angle: gradient?.angle ?? 0})}});
      } else change(solidFill(layer, layer.fill ?? colors[0]));
    }}>
      <option value="solid">Solid</option>
      <option value="linear">Linear gradient</option>
      <option value="radial">Radial gradient</option>
    </select></label>}
    {!gradient ? <Paint label="Fill" value={fill} onValue={value => change(solidFill(layer, value))}/> : <>
      {gradient.type === 'linear' && <Numeric label="Angle °" value={gradient.angle ?? 0}
        set={angle => change({...layer, gradient: {...gradient, angle}})}/>}
      <div className="mi-full mi-grid">
        {colors.map((color, i) => <Paint key={i} label={'Stop ' + (i+1)} value={color}
          onValue={value => setColors(colors.with(i, value))}/>)}
        <button type="button" disabled={colors.length === 8} onClick={() => setColors([...colors, colors[0]])}>Add stop</button>
        <button type="button" disabled={colors.length === 2} onClick={() => setColors(colors.slice(0, -1))}>Remove last</button>
      </div>
    </>}
  </>;
}

function Keyframes({layer, change, frames}: LayerProps & {frames: number}) {
  const [selected, setSelected] = useState(0);
  const keys = layer.keys ?? [];
  const index = Math.min(selected, Math.max(0, keys.length - 1));
  const key = keys[index];
  const pose = key && scenePose(layer, key.at);
  const replace = (next: SceneKey) => {
    const updated = keys.map((item, i) => index === i ? next : item).sort((a, b) => a.at - b.at);
    change({...layer, keys: updated});
    setSelected(updated.indexOf(next));
  };
  const add = () => {
    let at = 0;
    if (keys[0]?.at === 0) {
      at = 1;
      if (keys.at(-1)?.at === 1) {
        let gap = 0;
        for (let i = 1; i < keys.length; i++) {
          const span = keys[i].at - keys[i - 1].at;
          if (span > gap) {
            gap = span;
            at = keys[i - 1].at + span / 2;
          }
        }
      }
    }
    // Anchor the current pose. An easing-only key has no channel to ease
    // when a second key changes position later.
    const current = scenePose(layer, at);
    const next: SceneKey = {at, easing: 'linear'};
    for (const [channel] of channels) if (!layer.samples?.[channel]) next[channel] = current[channel];
    const updated = [...keys, next].sort((a, b) => a.at - b.at);
    change({...layer, keys: updated});
    setSelected(updated.indexOf(next));
  };
  const remove = () => {
    const next = {...layer};
    if (keys.length === 1) delete next.keys;
    else next.keys = keys.filter((_, i) => i !== index);
    change(next);
    setSelected(Math.max(0, index - 1));
  };
  return <details className="mi-keys">
    <summary>Keyframes · {keys.length}</summary>
    <div className="mi-line">
      {key && <select aria-label="Keyframe" value={index} onChange={event => setSelected(Number(event.target.value))}>
        {keys.map((item, i) => <option key={i} value={i}>{i + 1} · Frame {Math.round(item.at * (frames - 1))}</option>)}
      </select>}
      <button type="button" disabled={keys.length >= 256} onClick={add}>Add key</button>
      {key && <button type="button" onClick={remove}>Delete key</button>}
    </div>
    {key && <div className="mi-grid">
      <Numeric label="Time (%)" value={key.at * 100} set={at => replace({...key, at: at / 100})}/>
      <label>Easing<select value={key.easing ?? 'linear'} onChange={event => replace({...key, easing: event.target.value as SceneKey['easing']})}>
        <option value="linear">Linear</option><option value="in">Ease in</option>
        <option value="out">Ease out</option><option value="inOut">Ease in and out</option>
      </select></label>
      {channels.map(([name, label]) => <Numeric key={name} label={'Key ' + label} value={pose[name]}
        disabled={!!layer.samples?.[name]} set={amount => replace({...key, [name]: amount})}/>)}
    </div>}
    {!!layer.samples && <small>Formula-driven values use the program’s timing.</small>}
  </details>;
}

function Geometry({layer, change}: LayerProps) {
  const field = (key: string, label: string, value: number) =>
    <Numeric label={label} value={value} set={amount => change({...layer, [key]: amount})}/>;
  switch (layer.type) {
    case 'circle': return field('r', 'Radius', layer.r);
    case 'logo': return field('size', 'Mark size', layer.size);
    case 'rect':
    case 'image': return <>
      {field('width', 'Width', layer.width)}{field('height', 'Height', layer.height)}
      {layer.type === 'rect' && field('rx', 'Round corners', layer.rx ?? 0)}
    </>;
    case 'text': return <>
      <div className="mi-full"><Field label="Text" value={layer.text} onValue={text => change({...layer, text})}/></div>
      <label>Font<select value={layer.font ?? 'Inter'} onChange={event => change({...layer, font: event.target.value})}>
        {FONT_NAMES.map(name => <option key={name}>{name}</option>)}
      </select></label>
      {field('size', 'Font size', layer.size)}{field('weight', 'Weight', layer.weight ?? 600)}{field('spacing', 'Tracking', layer.spacing ?? 0)}
    </>;
    case 'path': return <div className="mi-full"><Field multiline label="SVG path" value={layer.d} onValue={d => change({...layer, d})}/></div>;
    case 'group': return null;
  }
}

function LayerEditor({layer, change, frames}: LayerProps & {frames: number}) {
  const initial = scenePose(layer, 0);
  return <>
    <Field label="Layer name" value={layer.name ?? layer.id} onValue={name => change({...layer, name})}/>
    <div className="mi-grid">
      <Geometry layer={layer} change={change}/>
      {layer.type !== 'image' && <FillControls layer={layer} change={change}/>}
      {channels.slice(0, 5).map(([name, label]) =>
        <Numeric key={name} label={label} value={initial[name]} set={value => change(moveLayer(layer, name, value))}/>)}
    </div>
    <small>Local pixels at frame 0. Position changes move all keys.</small>
    <Keyframes layer={layer} frames={frames} change={change}/>
    <details>
      <summary>Stroke, mask and stretch</summary>
      <div className="mi-grid">
        <Paint label="Stroke" value={layer.stroke ?? 'none'} onValue={stroke => change({...layer, stroke})}/>
        <Numeric label="Stroke width" value={layer.strokeWidth ?? 1} set={strokeWidth => change({...layer, strokeWidth})}/>
        {channels.slice(5).map(([name, label]) =>
          <Numeric key={name} label={label} value={initial[name]} set={value => change(moveLayer(layer, name, value))}/>)}
      </div>
      <Field label="Clip path" multiline value={layer.mask ?? ''} onValue={mask => {
        const next = {...layer};
        if (mask.trim()) next.mask = mask;
        else delete next.mask;
        change(next);
      }}/>
    </details>
  </>;
}

function Parameters({scene, onCompile, disabled}: Pick<Props, 'scene' | 'onCompile' | 'disabled'>) {
  const [params, setParams] = useState(scene.params ?? {});
  return <details><summary>Program controls</summary>
    <fieldset disabled={disabled || hasLocks(scene)}>
      <div className="mi-grid">
        {Object.entries(params).map(([name, value]) => <Numeric key={name} label={name} value={value}
          set={number => setParams({...params, [name]: number})}/>)}
      </div>
      <small>{hasLocks(scene) ? 'Unlock the scene and its layers to rebuild.' : 'Rebuild with these values and keep your layer edits.'}</small>
      <button type="button" onClick={() => onCompile(params)}>Rebuild scene</button>
    </fieldset>
  </details>;
}

function layerChoices(layers: SceneLayer[], protectedParent = false, depth = 0): {layer: SceneLayer; protectedParent: boolean; depth: number}[] {
  return layers.flatMap(layer => [
    {layer, protectedParent, depth},
    ...(layer.type === 'group' ? layerChoices(layer.layers, protectedParent || !!layer.locked, depth + 1) : []),
  ]);
}

export function MotionInspector({scene, selected, onSelect, onChange, onCompile, disabled}: Props) {
  const [error, setError] = useState('');
  const choices = layerChoices(scene.layers, !!scene.locked);
  const item = choices.find(({layer}) => layer.id === selected);
  const layer = item?.layer;
  const descendant = layer?.type === 'group' && allLayers(layer.layers).some(item => item.locked);
  const frozen = disabled || item?.protectedParent || layer?.locked || descendant;
  const change = (next: MotionScene) => {
    if (disabled) return;
    try {
      onChange(validateScene(next));
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Check the values and try again.');
    }
  };
  const replace = (next: SceneLayer) => change({...scene, layers: updateLayer(scene.layers, next.id, () => next)});
  return <section className="cue-motion-inspector" aria-label="Motion inspector">
    <div className="mi-line">
      <strong>{scene.width ?? 1920} × {scene.height ?? 1080}</strong>
      <button type="button" disabled={disabled} aria-pressed={!!scene.locked} onClick={() => change({...scene, locked: !scene.locked})}>
        {scene.locked ? 'Unlock scene' : 'Lock scene'}
      </button>
    </div>
    <label>Layer<select disabled={disabled} value={layer?.id ?? ''} onChange={event => {setError(''); onSelect(event.target.value || undefined);}}>
      <option value="">Scene settings</option>
      {choices.map(({layer: option, depth}) => <option key={option.id} value={option.id}>
        {'– '.repeat(depth)}{option.name ?? option.id} · {option.type}{option.locked ? ' · locked' : ''}{option.hidden ? ' · hidden' : ''}
      </option>)}
    </select></label>
    {error && <small role="alert">{error}</small>}
    {layer ? <React.Fragment key={scene.id + '/' + layer.id}>
      <div className="mi-line">
        <button type="button" disabled={!!frozen} aria-pressed={!!layer.hidden} onClick={() => replace({...layer, hidden: !layer.hidden})}>
          {layer.hidden ? 'Show layer' : 'Hide layer'}
        </button>
        <button type="button" disabled={disabled || item?.protectedParent} aria-pressed={!!layer.locked} onClick={() => replace({...layer, locked: !layer.locked})}>
          {layer.locked ? 'Unlock layer' : 'Lock layer'}
        </button>
      </div>
      {(item?.protectedParent || descendant) && <small>{item?.protectedParent ? 'Unlock the enclosing scene or group to edit.' : 'A locked layer keeps this group in place.'}</small>}
      <fieldset disabled={!!frozen}><LayerEditor layer={layer} frames={scene.frames} change={replace}/></fieldset>
    </React.Fragment> : <fieldset key={scene.id} disabled={disabled || scene.locked}>
      <Field label="Scene name" value={scene.name} onValue={name => change({...scene, name})}/>
      <div className="mi-grid">
        <Numeric label="Start frame" integer value={scene.from} disabled={hasLocks(scene)} set={from => change({...scene, from})}/>
        <Numeric label="Frames" integer value={scene.frames} disabled={hasLocks(scene)} set={frames => change({...scene, frames})}/>
      </div>
      <Paint label="Background" value={scene.background ?? 'transparent'} onValue={background => change({...scene, background})}/>
      <button type="button" disabled={!scene.background || scene.background === 'transparent'} onClick={() => change({...scene, background: 'transparent'})}>
        Make transparent
      </button>
      {scene.clip && <small>Start frame is relative to the attached clip.</small>}
    </fieldset>}
    {scene.source && scene.params && Object.keys(scene.params).length > 0 &&
      <Parameters key={scene.id + '/' + JSON.stringify(scene.params)} scene={scene} onCompile={onCompile} disabled={disabled}/>}
  </section>;
}
