import React from 'react';
import {checkEdit, clipTexts, patchText, removeText, textName, anchorText, clipAtFrame} from '../../shared/texts.ts';
import {STYLE_NAMES, VOLUME_MAX, clipFadeIn, clipFadeOut, clipFrames, clipSpeed, clipVolume, type Clip, type EditDoc, type MediaInfo, type StyleName, type TextKind} from '../../shared/types.ts';
import type {Sel, Update} from './EditView.tsx';
import {TextInspector} from './TextInspector.tsx';
import {NumInput} from './NumInput.tsx';
import {IconTrash} from './icons.tsx';
import {AddTextMenu, Section, type AddItem} from './InspectorParts.tsx';
import {forgetMuted} from './muteMemory.ts';

type Props = {
  project: string;
  edit: EditDoc;
  media: MediaInfo[];
  selection: Sel;
  frame: number;
  update: Update;
  endGroup: () => void;
  onSelect: (s: Sel) => void;
  onAddText: (kind: TextKind, clipId?: string) => void;
  onType: (id: string) => void;
  revealAudio: React.Ref<() => void>;
};

type Slider = {min: number; max: number; step: number};

// A number field, with a slider beside it when `slider` is given (one undo step per drag: the slider's
// release ends the group, as the field's blur does).
const Num: React.FC<{label: string; field?: string; value: number; step?: number; min?: number; max?: number; slider?: Slider; onChange: (v: number) => void; onBlur?: () => void}> = ({label, field, value, step = 0.05, min, max, slider, onChange, onBlur}) => (
  <label className="field">
    <span>{label}</span>
    {slider ? (
      <span className="slider-row">
        <input type="range" min={slider.min} max={slider.max} step={slider.step} value={Math.min(slider.max, Math.max(slider.min, value))} onChange={(e) => onChange(Number(e.target.value))} onPointerUp={onBlur} onKeyUp={onBlur} onBlur={onBlur} aria-label={label} />
        <NumInput field={field} step={step} min={min} max={max} value={value} onValue={(v) => v != null && onChange(v)} onBlur={onBlur} />
      </span>
    ) : (
      <NumInput field={field} step={step} min={min} max={max} value={value} onValue={(v) => v != null && onChange(v)} onBlur={onBlur} />
    )}
  </label>
);

// The camera audio as the video plays it: muted, or its level in dB and its fades.
function audioSummary(c: Clip): string {
  if (c.muted) return 'Muted: this clip plays no camera audio.';
  const v = clipVolume(c);
  const level = v === 0 ? 'silent' : v === 1 ? 'recorded level' : `${v > 1 ? '+' : '−'}${Math.abs(20 * Math.log10(v)).toFixed(1)} dB`;
  const fades = [clipFadeIn(c) ? `fades in over ${clipFadeIn(c)} s` : '', clipFadeOut(c) ? `fades out over ${clipFadeOut(c)} s` : ''].filter(Boolean);
  return [level[0].toUpperCase() + level.slice(1), ...fades].join(', ') + '.';
}

const TextList: React.FC<{edit: EditDoc; ids: string[]; onSelect: (s: Sel) => void}> = ({edit, ids, onSelect}) => (
  <div className="text-list">
    {ids.map((id) => {
      const t = edit.texts.find((x) => x.id === id)!;
      return (
        <button key={id} className={`text-item ${t.hidden ? 'hidden' : ''}`} onClick={() => onSelect({kind: 'text', id})} title={id}>
          <span className={`kind ${t.kind}`}>{t.kind}</span> {textName(t)}
        </button>
      );
    })}
  </div>
);

export const Inspector: React.FC<Props> = ({project, edit, media, selection, frame, update, endGroup, onSelect, onAddText, onType, revealAudio}) => {
  // The zoom's focus point while its field is being typed in: "1.5" reads 1 (no zoom) on the way.
  const zoomFocus = React.useRef<{clip: string; x: number; y: number} | null>(null);
  const text = selection?.kind === 'text' ? edit.texts.find((t) => t.id === selection.id) : undefined;
  if (text) return <TextInspector key={text.id} edit={edit} text={text} frame={frame} update={update} endGroup={endGroup} onSelect={onSelect} onType={onType} />;
  const clip = selection?.kind === 'clip' ? edit.clips.find((c) => c.id === selection.id) : undefined;

  const setClip = (patch: Partial<Clip>, group?: string) =>
    update((e) => ({...e, clips: e.clips.map((c) => (c.id === clip?.id ? {...c, ...patch} : c))}), group ? {group: `${clip?.id}:${group}`} : undefined);
  // Volume and fades: a value back at its default (full volume, no fade) leaves the field out of the doc.
  const setAudio = (key: 'volume' | 'fadeIn' | 'fadeOut', v: number) => {
    const value = key === 'volume' ? Math.round(Math.min(VOLUME_MAX, Math.max(0, v)) * 100) / 100 : Math.round(Math.max(0, v) * 100) / 100;
    const unset = key === 'volume' ? value === 1 : value === 0;
    update((e) => ({
      ...e,
      clips: e.clips.map((c) => {
        if (c.id !== clip?.id) return c;
        const next: Clip = {...c, [key]: value};
        if (unset) delete next[key];
        return next;
      }),
    }), {group: `${clip?.id}:${key}`});
  };

  if (!clip) {
    const warnings = checkEdit(edit);
    const cards = edit.texts.filter((t) => !t.clip || t.kind === 'end');
    const at = clipAtFrame(edit, frame);
    const missingCards: AddItem[] = [
      ...(!edit.texts.some((t) => t.kind === 'title' && !t.clip) ? [{kind: 'title' as const, label: 'Title', title: 'The opening title, from 0:00', add: () => onAddText('title')}] : []),
      ...(!edit.texts.some((t) => t.kind === 'end') ? [{kind: 'end' as const, label: 'End card', title: 'The end card, over the last seconds', add: () => onAddText('end')}] : []),
    ];
    return (
      <aside className="inspector" data-panel="video">
        <h3>Video</h3>
        <p className="muted small insp-hint">Select a clip or a text on the timeline or the video to edit it.</p>
        <label className="field col">
          <span>Text style (fonts)</span>
          <select value={edit.style ?? 'clean'} onChange={(e) => update((ed) => ({...ed, style: e.target.value as StyleName}))}>
            {STYLE_NAMES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <Section panel="video" title="Texts not on a clip">
          <TextList edit={edit} ids={cards.map((t) => t.id)} onSelect={onSelect} />
          {missingCards.length ? <AddTextMenu items={missingCards} /> : null}
        </Section>
        {warnings.length ? (
          <div className="warnings" data-warnings>
            <h4>Needs a look</h4>
            {warnings.map((w, i) => (
              <div key={i} className="warning">
                <span>{w.msg}</span>
                {w.textId ? <button className="link" onClick={() => onSelect({kind: 'text', id: w.textId!})}>select</button> : null}
                {w.fix === 'missing-clip' ? (
                  <>
                    <button className="link" onClick={() => update((e) => removeText(e, w.textId!))}>delete it</button>
                    {at ? (
                      <button className="link" onClick={() => update((e) => patchText(anchorText(e, w.textId!, null), w.textId!, {clip: at.clip.id, start: undefined, dur: undefined}))}>
                        stick to {at.clip.id} (at the playhead)
                      </button>
                    ) : null}
                  </>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        <Section panel="video" title="Project brief">
          <textarea
            rows={6}
            value={edit.notes ?? ''}
            placeholder="What this video is, the hook, what to fix…"
            aria-label="Project brief and notes"
            onChange={(e) => update((ed) => ({...ed, notes: e.target.value}), {group: 'notes'})}
            onBlur={endGroup}
          />
        </Section>
      </aside>
    );
  }

  const m = media.find((x) => x.src === clip.src);
  const idx = edit.clips.findIndex((c) => c.id === clip.id);
  const clipLen = clipFrames(clip, edit.fps) / edit.fps; // output seconds: the longest a fade can be
  const words = clipTexts(edit, clip.id);
  return (
    <aside key={clip.id} className="inspector" data-panel="clip">
      <h3>
        Clip {idx + 1}
        <span className="muted small insp-sub">{clip.src.replace(/^raw\//, '')}</span>
        <span className="insp-id" title="The clip's id in edit.json">{clip.id}</span>
      </h3>
      <label className="field col">
        <span>Source</span>
        <select value={clip.src} onChange={(e) => setClip({src: e.target.value})}>
          {media.map((x) => <option key={x.src} value={x.src}>{x.src}</option>)}
          {!m ? <option value={clip.src}>{clip.src}</option> : null}
        </select>
      </label>
      <div className="row">
        <Num label="In (s)" field="in" value={clip.in} min={0} max={clip.out - 0.05} onChange={(v) => setClip({in: Math.max(0, Math.min(v, clip.out - 0.05))}, 'in')} onBlur={endGroup} />
        <Num label="Out (s)" field="out" value={clip.out} min={clip.in + 0.05} max={m?.duration} onChange={(v) => setClip({out: Math.max(clip.in + 0.05, Math.min(v, m?.duration ?? v))}, 'out')} onBlur={endGroup} />
      </div>
      <p className="muted small">{((clip.out - clip.in) / clipSpeed(clip)).toFixed(2)}s on the timeline, from {m ? `${m.duration.toFixed(1)}s` : '?'}{m?.hdr ? ' · HDR source' : ''}</p>
      <Section panel="clip" title="Words on this clip">
        {words.length ? <TextList edit={edit} ids={words.map((t) => t.id)} onSelect={onSelect} /> : <p className="muted small">none yet</p>}
        <AddTextMenu
          items={[
            {kind: 'label', label: 'Label', add: () => onAddText('label', clip.id)},
            {kind: 'caption', label: 'Caption', add: () => onAddText('caption', clip.id)},
            {kind: 'bubble', label: 'Bubble', add: () => onAddText('bubble', clip.id)},
            {kind: 'popup', label: 'Popup', title: 'A reminder dialog a cursor clicks away', add: () => onAddText('popup', clip.id)},
            {kind: 'title', label: 'Title', title: "A big title from this clip's start", add: () => onAddText('title', clip.id)},
          ]}
        />
      </Section>
      <Section panel="clip" title="Speed and zoom">
        <div className="col-fields">
          <Num label="Speed (×)" field="speed" value={clipSpeed(clip)} step={0.25} min={0.25} max={8} slider={{min: 0.25, max: 4, step: 0.05}} onChange={(v) => setClip({speed: v > 0 ? v : 1}, 'speed')} onBlur={endGroup} />
          <Num
            label="Zoom (×)" field="zoom" value={clip.zoom?.scale ?? 1} step={0.05} min={1} max={3} slider={{min: 1, max: 3, step: 0.05}}
            onChange={(v) => {
              if (clip.zoom) zoomFocus.current = {clip: clip.id, x: clip.zoom.x, y: clip.zoom.y};
              const f = clip.zoom ?? (zoomFocus.current?.clip === clip.id ? zoomFocus.current : null);
              setClip({zoom: v > 1 ? {scale: v, x: f?.x ?? 0.5, y: f?.y ?? 0.5} : null}, 'zoom');
            }}
            onBlur={() => {
              zoomFocus.current = null;
              endGroup();
            }}
          />
        </div>
        {clip.zoom ? (
          <div className="row">
            <Num label="Focus x" value={clip.zoom.x} step={0.05} min={0} max={1} onChange={(v) => setClip({zoom: {...clip.zoom!, x: v}}, 'zx')} onBlur={endGroup} />
            <Num label="Focus y" value={clip.zoom.y} step={0.05} min={0} max={1} onChange={(v) => setClip({zoom: {...clip.zoom!, y: v}}, 'zy')} onBlur={endGroup} />
          </div>
        ) : null}
      </Section>
      <Section panel="clip" title="Blur boxes">
        {clip.blur?.length ? <p className="muted small">While paused, drag a box on the video to move it or a corner to resize it, or set x, y, w and h here.</p> : null}
        {(clip.blur ?? []).map((b, i) => (
          <div key={i} className="insp-card" role="group" aria-label={`Blur box ${i + 1}`}>
            <div className="insp-card-head">
              <b>Blur {i + 1}</b>
              <span className="muted small" title="Seconds of the source footage">{(b.from ?? clip.in).toFixed(2)}–{(b.to ?? clip.out).toFixed(2)} s</span>
              <div className="spacer" />
              <button className="icon-btn" onClick={() => setClip({blur: clip.blur!.filter((_, j) => j !== i)})} title="Remove this blur box" aria-label={`Remove blur box ${i + 1}`}>
                <IconTrash size={14} />
              </button>
            </div>
            <div className="row grid4">
              {(['x', 'y', 'w', 'h'] as const).map((k) => (
                <Num key={k} label={k} value={b[k]} step={0.02} min={0} max={1} onChange={(v) => setClip({blur: clip.blur!.map((x, j) => (j === i ? {...x, [k]: v} : x))}, `blur${i}${k}`)} onBlur={endGroup} />
              ))}
            </div>
            <div className="row">
              {(['from', 'to'] as const).map((k) => (
                <Num key={k} label={`${k} (s)`} value={b[k] ?? (k === 'from' ? clip.in : clip.out)} step={0.05} min={clip.in} max={clip.out} onChange={(v) => setClip({blur: clip.blur!.map((x, j) => (j === i ? {...x, [k]: v} : x))}, `blur${i}${k}`)} onBlur={endGroup} />
              ))}
            </div>
          </div>
        ))}
        <button className="add-chip wide" onClick={() => setClip({blur: [...(clip.blur ?? []), {x: 0.25, y: 0.35, w: 0.5, h: 0.2}]})}>+ blur box (hide a screen or logo)</button>
      </Section>
      <Section panel="clip" title="Audio" reveal={revealAudio}>
        <label className="field check">
          <input
            type="checkbox"
            checked={!!clip.muted}
            onChange={(e) => {
              forgetMuted(project, edit, clip.id); // a mute set by hand is the creator's: the track speaker leaves it
              setClip({muted: e.target.checked});
            }}
          />
          <span>Mute camera audio</span>
        </label>
        <Num label="Volume (%)" field="volume" value={Math.round(clipVolume(clip) * 100)} step={5} min={0} max={VOLUME_MAX * 100} slider={{min: 0, max: VOLUME_MAX * 100, step: 1}} onChange={(v) => setAudio('volume', v / 100)} onBlur={endGroup} />
        <div className="row">
          <Num label="Fade in (s)" field="fadeIn" value={clipFadeIn(clip)} step={0.1} min={0} max={clipLen} onChange={(v) => setAudio('fadeIn', Math.min(v, clipLen))} onBlur={endGroup} />
          <Num label="Fade out (s)" field="fadeOut" value={clipFadeOut(clip)} step={0.1} min={0} max={clipLen} onChange={(v) => setAudio('fadeOut', Math.min(v, clipLen))} onBlur={endGroup} />
        </div>
        <p className="muted small" data-audio-summary>{audioSummary(clip)}</p>
      </Section>
      <Section panel="clip" title="Note">
        <textarea rows={3} value={clip.note ?? ''} placeholder="Why this clip was picked. Not shown in the video." aria-label="Note (not shown in video)" onChange={(e) => setClip({note: e.target.value}, 'note')} onBlur={endGroup} />
      </Section>
    </aside>
  );
};
