import React, {useId, useRef, useState} from 'react';
import {LOOK_KEYS, anchorText, clipAtFrame, hasOwnLength, moveText, patchText, textName, textSpan} from '../../shared/texts.ts';
import {FONT_NAMES, TEXT_KINDS, type EditDoc, type FontName, type TextAlign, type TextItem, type TextKind} from '../../shared/types.ts';
import {POPUP_WORDS, lookFor, placementOf} from '../../remotion/styles.ts';
import type {Sel, Update} from './EditView.tsx';
import {measureBlock} from './TextOverlay.tsx';
import {NumInput} from './NumInput.tsx';
import {IconAlignCenter, IconAlignLeft, IconAlignRight, IconDown, IconUp} from './icons.tsx';
import {Section} from './InspectorParts.tsx';
import {applyTypography, countPeers} from '../typography.ts';
import '../typography.css';

type Props = {
  edit: EditDoc;
  text: TextItem;
  frame: number;
  update: Update;
  endGroup: () => void;
  onSelect: (s: Sel) => void;
  onType: (id: string) => void; // open typing on the canvas
};

// A number that may be unset: empty = "use the default".
// With `slider`, a slider sits beside the field; it shows `rest` while the value is unset.
const OptNum: React.FC<{label: string; field: string; value: number | undefined; placeholder?: string; step?: number; min?: number; max?: number; slider?: {min: number; max: number; step: number; rest: number}; onChange: (v: number | undefined) => void; onBlur: () => void}> = ({label, field, value, placeholder, step = 0.1, min, max, slider, onChange, onBlur}) => (
  <label className="field col">
    <span>{label}</span>
    {slider ? (
      <span className="slider-row">
        <input type="range" min={slider.min} max={slider.max} step={slider.step} value={Math.min(slider.max, Math.max(slider.min, value ?? slider.rest))} onChange={(e) => onChange(Number(e.target.value))} onPointerUp={onBlur} onKeyUp={onBlur} onBlur={onBlur} aria-label={label} />
        <NumInput field={field} step={step} min={min} max={max} value={value} placeholder={placeholder} onValue={onChange} onBlur={onBlur} />
      </span>
    ) : (
      <NumInput field={field} step={step} min={min} max={max} value={value} placeholder={placeholder} onValue={onChange} onBlur={onBlur} />
    )}
  </label>
);

const ALIGNS: {value: TextAlign | undefined; label: string; icon: React.ReactNode}[] = [
  {value: undefined, label: 'Style', icon: <span className="seg-word">Auto</span>},
  {value: 'left', label: 'Left', icon: <IconAlignLeft />},
  {value: 'center', label: 'Center', icon: <IconAlignCenter />},
  {value: 'right', label: 'Right', icon: <IconAlignRight />},
];

const kindName = (kind: TextKind, count: number): string => `${kind === 'end' ? 'end card' : kind}${count === 1 ? '' : 's'}`;

// Copies this text's font, size and colors to the others of its kind, as one undo step. It asks first when
// that replaces any of their own; any change to the edit takes the question back.
const CopyTypography: React.FC<{edit: EditDoc; text: TextItem; update: Update}> = ({edit, text, update}) => {
  const [asked, setAsked] = useState<EditDoc | null>(null); // the edit the question is about
  const trigger = useRef<HTMLButtonElement>(null);
  const byKeyboard = useRef(false);
  const question = useId();
  if (asked && asked !== edit) setAsked(null);
  const {peers, changed, overwritten} = countPeers(edit, text);
  if (!peers) return null;

  const apply = (): void => update((e) => applyTypography(e, text.id));
  const start = (e: React.MouseEvent): void => {
    if (!overwritten) return apply();
    byKeyboard.current = e.detail === 0;
    setAsked(edit);
  };
  // Focus goes back to the button only if the keyboard opened the question (see focusRelease.ts).
  const cancel = (): void => {
    setAsked(null);
    if (byKeyboard.current) requestAnimationFrame(() => trigger.current?.focus());
  };
  // Enter and Space press the focused button, not the editor's type and play; Escape closes only the question.
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter' || e.key === ' ') return e.stopPropagation();
    if (e.key !== 'Escape' || !asked) return;
    e.stopPropagation();
    cancel();
  };

  return (
    <div className="field col typo-copy" role="group" aria-label="Font, size and colors" data-field="copy-typography" onKeyDown={onKeyDown}>
      <span role="status">Font, size and colors{changed ? '' : ` match ${peers === 1 ? 'the' : `all ${peers}`} other ${kindName(text.kind, peers)}`}</span>
      {!changed ? null : asked ? (
        <div className="typo-ask" role="group" aria-labelledby={question}>
          <p id={question}>This replaces custom font, size or colors on {overwritten} {kindName(text.kind, overwritten)}.</p>
          <div className="insp-btns">
            <button autoFocus onClick={cancel}>Cancel</button>
            <button className="primary" onClick={apply}>Apply to {changed} {kindName(text.kind, changed)}</button>
          </div>
        </div>
      ) : (
        <div className="insp-btns">
          <button ref={trigger} onClick={start} title="Hidden ones too. Words, timing and position stay as they are">Apply to {changed} other {kindName(text.kind, changed)}</button>
        </div>
      )}
    </div>
  );
};

// Every kind but the end card (which always sits at the end) may stick to a clip.
const isClipKind = (k: TextKind) => k !== 'end';

export const TextInspector: React.FC<Props> = ({edit, text: t, frame, update, endGroup, onSelect, onType}) => {
  const fps = edit.fps;
  const set = (key: string, patch: Partial<TextItem>) => update((e) => patchText(e, t.id, patch), {group: `${t.id}:${key}`});
  const span = textSpan(edit, t);
  const missing = isClipKind(t.kind) && !!t.clip && !span;
  const index = edit.texts.findIndex((x) => x.id === t.id);
  const pct = (v: number | undefined) => (v == null ? undefined : v * 100);
  const frac = (v: number | undefined) => (v == null ? undefined : Math.round(v * 10) / 1000);

  // A new kind drops what only the old kind had (a label's time, a title's sub, a popup's title bar and
  // button) and keeps the frames the text shows on: when the new kind would show it elsewhere (a title
  // or popup lasts 2 s without a length where other clip words run to their clip's end; the end card
  // sits at the end and never sticks to a clip), its start and length are written first.
  const changeKind = (kind: TextKind) =>
    update((e) => {
      const drop: Partial<TextItem> = {kind, ...(kind === 'end' ? {start: undefined, clip: undefined} : {}), ...(kind !== 'label' ? {time: undefined} : {}), ...(kind !== 'title' ? {sub: undefined} : {}), ...(kind !== 'popup' ? {bar: undefined, button: undefined} : {})};
      const cur = e.texts.find((x) => x.id === t.id);
      if (!cur) return e;
      const plain = patchText(e, t.id, drop);
      const was = textSpan(e, cur);
      const now = textSpan(plain, plain.texts.find((x) => x.id === t.id)!);
      if (!was || (now && now.from === was.from && now.len === was.len)) return plain;
      return patchText(anchorText(e, t.id, kind === 'end' ? null : cur.clip ?? null), t.id, drop);
    });

  // A new align moves the anchor (x is the left edge, centre or right edge), so x moves with it and the
  // text stays where it is on screen. Not drawn at the playhead: only the align changes (without an x,
  // the text then sits on that side of its kind's default box).
  const changeAlign = (align: TextAlign | undefined) => {
    const look = lookFor(edit.style);
    const from = placementOf(t, look, edit.width, edit.height).align;
    const to = placementOf({...t, align}, look, edit.width, edit.height).align;
    const box = from !== to ? measureBlock(t.id, edit) : null;
    const at = {left: 0, center: 0.5, right: 1};
    const x = box ? Math.round(((box.x + at[to] * box.width) / edit.width) * 10000) / 10000 : undefined;
    update((e) => patchText(e, t.id, x != null ? {align, x} : {align}));
  };

  return (
    <aside className="inspector" data-panel="text">
      <h3>
        <span className={`kind ${t.kind}`}>{t.kind}</span>
        <span className="insp-sub">{textName(t)}</span>
        <span className="insp-id" title="The text's id in edit.json">{t.id}</span>
      </h3>
      <div className="row">
        <label className="field col grow">
          <span>Kind</span>
          <select data-field="kind" value={t.kind} onChange={(e) => changeKind(e.target.value as TextKind)}>
            {TEXT_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </label>
        <button className="field-btn" onClick={() => onType(t.id)} title="Type on the video (Enter)">Type on video</button>
      </div>
      {t.kind === 'label' ? (
        <label className="field col">
          <span>Time (bold first line)</span>
          <input value={t.time ?? ''} placeholder="9:57 am" onChange={(e) => set('time', {time: e.target.value})} onBlur={endGroup} />
        </label>
      ) : null}
      <label className="field col">
        <span>Text (*stars* highlight a word)</span>
        <textarea rows={2} value={t.text} onChange={(e) => set('text', {text: e.target.value})} onBlur={endGroup} />
      </label>
      {t.kind === 'title' ? (
        <label className="field col">
          <span>Sub (typed under the title)</span>
          <input value={t.sub ?? ''} onChange={(e) => set('sub', {sub: e.target.value || undefined})} onBlur={endGroup} />
        </label>
      ) : null}
      {t.kind === 'popup' ? (
        <>
          <label className="field col">
            <span>Title bar</span>
            <input data-field="bar" value={t.bar ?? ''} placeholder={POPUP_WORDS.bar} onChange={(e) => set('bar', {bar: e.target.value || undefined})} onBlur={endGroup} />
          </label>
          <label className="field col">
            <span>Button</span>
            <input data-field="button" value={t.button ?? ''} placeholder={POPUP_WORDS.button} onChange={(e) => set('button', {button: e.target.value || undefined})} onBlur={endGroup} />
          </label>
        </>
      ) : null}

      <Section panel="text" title="When">
        {isClipKind(t.kind) ? (
          <>
            <label className="field check">
              <input
                type="checkbox"
                checked={!!t.clip}
                onChange={(e) => {
                  const target = e.target.checked ? (clipAtFrame(edit, span?.from ?? frame) ?? clipAtFrame(edit, frame))?.clip.id : null;
                  if (e.target.checked && !target) return;
                  update((ed) => anchorText(ed, t.id, target ?? null));
                }}
              />
              <span>Sticks to clip</span>
            </label>
            {t.clip ? (
              <select className="insp-wide" aria-label="The clip it sticks to" value={t.clip} onChange={(e) => update((ed) => anchorText(ed, t.id, ed.clips.find((c) => String(c.id) === e.target.value)?.id ?? e.target.value))}>
                {missing ? <option value={t.clip}>{t.clip} (missing)</option> : null}
                {edit.clips.map((c, i) => <option key={c.id} value={c.id}>{i + 1} · {c.src.replace(/^raw\//, '')}</option>)}
              </select>
            ) : null}
          </>
        ) : null}
        <div className="row">
          {t.kind !== 'end' ? (
            <OptNum label={t.clip ? 'Start (s into clip)' : 'Start (s)'} field="start" value={t.start} placeholder="0" min={0} onChange={(v) => set('start', {start: v && v > 0 ? v : undefined})} onBlur={endGroup} />
          ) : null}
          <OptNum
            label="Duration (s)"
            field="dur"
            value={t.dur}
            placeholder={t.clip && !hasOwnLength(t.kind) ? 'whole clip' : t.kind === 'end' ? '1.5' : '2'}
            min={0}
            onChange={(v) => set('dur', {dur: v})}
            onBlur={endGroup}
          />
        </div>
        {t.clip && t.dur != null && !hasOwnLength(t.kind) ? (
          <button className="link" onClick={() => update((e) => patchText(e, t.id, {dur: undefined}))}>auto: until the clip ends</button>
        ) : null}
        <p className="muted small" data-text-when>
          {missing
            ? `Stuck to clip ${t.clip}, which doesn't exist: not drawn.`
            : t.hidden
              ? 'Hidden: kept but not drawn.'
              : span && span.len > 0
                ? `On screen ${(span.from / fps).toFixed(2)}–${((span.from + span.len) / fps).toFixed(2)}s`
                : 'Never on screen (no time left).'}
        </p>
        {t.clip && !missing ? <button className="link" onClick={() => onSelect({kind: 'clip', id: t.clip!})}>select its clip</button> : null}
      </Section>

      <Section panel="text" title="Look">
        <div className="row">
          <OptNum label="x %" field="x" value={pct(t.x)} placeholder="style" step={0.5} onChange={(v) => set('x', {x: frac(v)})} onBlur={endGroup} />
          <OptNum label="y %" field="y" value={pct(t.y)} placeholder="style" step={0.5} onChange={(v) => set('y', {y: frac(v)})} onBlur={endGroup} />
          <OptNum label="width %" field="w" value={pct(t.w)} placeholder="style" step={0.5} min={5} onChange={(v) => set('w', {w: frac(v)})} onBlur={endGroup} />
        </div>
        <div className="field col">
          <span>Align</span>
          <div className="seg" role="group" aria-label="Align" data-field="align">
            {ALIGNS.map((a) => (
              <button key={a.label} data-align={a.value ?? 'style'} className={t.align === a.value ? 'on' : ''} aria-pressed={t.align === a.value} title={a.value ? `Align ${a.value}` : "The style's own alignment"} onClick={() => changeAlign(a.value)}>
                {a.icon}
              </button>
            ))}
          </div>
        </div>
        <OptNum label="Size %" field="scale" value={t.scale == null ? undefined : t.scale * 100} placeholder="100" step={5} min={20} max={500} slider={{min: 20, max: 300, step: 5, rest: 100}} onChange={(v) => set('scale', {scale: v == null ? undefined : Math.min(5, Math.max(0.2, v / 100))})} onBlur={endGroup} />
        <label className="field col">
          <span>Font</span>
          <select value={t.font ?? ''} onChange={(e) => update((ed) => patchText(ed, t.id, {font: (e.target.value || undefined) as FontName | undefined}))}>
            <option value="">style ({edit.style ?? 'clean'})</option>
            {FONT_NAMES.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
        </label>
        <div className="row">
          {(['color', 'highlight'] as const).map((k) => (
            <label key={k} className="field col">
              <span>{k === 'color' ? 'Color' : 'Highlight (*stars*)'}</span>
              <span className="row">
                <input type="color" value={t[k] ?? (k === 'color' ? '#ffffff' : '#ffe14d')} onChange={(e) => set(k, {[k]: e.target.value.toUpperCase()})} onBlur={endGroup} />
                {t[k] ? <button className="link" onClick={() => update((ed) => patchText(ed, t.id, {[k]: undefined}))}>style</button> : <span className="muted small">style</span>}
              </span>
            </label>
          ))}
        </div>
        {LOOK_KEYS.some((k) => t[k] != null) ? (
          <button className="link" onClick={() => update((e) => patchText(e, t.id, Object.fromEntries(LOOK_KEYS.map((k) => [k, undefined]))))}>reset look to the style</button>
        ) : null}
        <CopyTypography edit={edit} text={t} update={update} />
      </Section>

      <Section panel="text" title="Layer">
        <label className="field check">
          <input type="checkbox" checked={!!t.hidden} onChange={(e) => update((ed) => patchText(ed, t.id, {hidden: e.target.checked || undefined}))} />
          <span>Hidden (kept, not drawn)</span>
        </label>
        <div className="insp-btns">
          <button disabled={index >= edit.texts.length - 1} onClick={() => update((e) => moveText(e, t.id, 1))} title="Draw above the next text">
            <IconUp size={13} />
            Bring forward
          </button>
          <button disabled={index <= 0} onClick={() => update((e) => moveText(e, t.id, -1))} title="Draw below the previous text">
            <IconDown size={13} />
            Send back
          </button>
        </div>
      </Section>

      <Section panel="text" title="Note">
        <textarea rows={2} value={t.note ?? ''} placeholder="Not shown in the video" aria-label="Note (not shown in video)" onChange={(e) => set('note', {note: e.target.value || undefined})} onBlur={endGroup} />
      </Section>
    </aside>
  );
};
