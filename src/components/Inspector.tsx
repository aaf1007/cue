import React from 'react';
import {hasPartialMask} from '../../shared/blur.ts';
import {updateClip} from '../../shared/captionTiming.ts';
import {BlurTiming} from './BlurTiming.tsx';
import {findSound, patchSound, removeSound} from '../../shared/sounds.ts';
import {checkEdit, clipTexts, patchText, removeText, anchorText, clipAtFrame} from '../../shared/texts.ts';
import {CLIP_FITS, VOLUME_MAX, clipFadeIn, clipFadeOut, clipFrames, clipSpeed, clipVolume, type Clip, type EditDoc, type MediaInfo, type TextKind} from '../../shared/types.ts';
import {plainName} from '../util.ts';
import type {Sel, Update} from './EditView.tsx';
import {SlipControl, SourcePicker, TrimStrip} from './ClipSource.tsx';
import {SoundInspector} from './SoundInspector.tsx';
import {TextInspector} from './TextInspector.tsx';
import {BackdropSection} from './Backdrop.tsx';
import type {Mattes} from '../mattes.ts';
import {IconPlus, IconTrash} from './icons.tsx';
import {AddTextMenu, Check, Num, Pad, Section, type AddItem} from './InspectorParts.tsx';
import {forgetMuted} from './muteMemory.ts';
import type {ClipTab, TextTab} from './WorkspaceChrome.tsx';

type Props = {
  project: string;
  edit: EditDoc;
  media: MediaInfo[];
  mattes: Mattes;
  selection: Sel;
  clipTab: ClipTab; // what of the selected clip or text it shows (the strip beside the video picks)
  textTab: TextTab;
  frame: number;
  update: Update;
  endGroup: () => void;
  onSelect: (s: Sel) => void;
  onAddText: (kind: TextKind, clipId?: string) => void;
  onType: (id: string) => void;
  onPlay: React.ComponentProps<typeof TextInspector>['onPlay'];
  onPlaySound: (id: string) => void;
  revealAudio: React.Ref<() => void>;
};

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
        <button key={id} className={`text-item k-${t.kind} ${t.hidden ? 'hidden' : ''}`} onClick={() => onSelect({kind: 'text', id})} title={id}>
          <span className="kind">{t.kind}</span><span>{plainName(t)}</span>
        </button>
      );
    })}
  </div>
);

export const Inspector: React.FC<Props> = ({project, edit, media, mattes, selection, clipTab, textTab, frame, update, endGroup, onSelect, onAddText, onType, onPlay, onPlaySound, revealAudio}) => {
  // The zoom's focus point while its field is being typed in: "1.5" reads 1 (no zoom) on the way.
  const zoomFocus = React.useRef<{clip: string; x: number; y: number} | null>(null);
  const text = selection?.kind === 'text' ? edit.texts.find((t) => t.id === selection.id) : undefined;
  if (text) return <TextInspector key={text.id} project={project} tab={textTab} edit={edit} text={text} frame={frame} update={update} endGroup={endGroup} onSelect={onSelect} onType={onType} onPlay={onPlay} />;
  const sound = selection?.kind === 'sound' ? findSound(edit, selection.id) : undefined;
  if (sound) return <SoundInspector key={sound.id} project={project} edit={edit} sound={sound} frame={frame} update={update} endGroup={endGroup} onSelect={onSelect} onPlay={onPlaySound} />;
  const clip = selection?.kind === 'clip' ? edit.clips.find((c) => c.id === selection.id) : undefined;

  const setClip = (patch: Partial<Clip>, group?: string) =>
    update(e => clip ? updateClip(e, clip.id, c => {
      if ('fit' in patch && hasPartialMask(c)) return c;
      return {...c, ...patch};
    }) : e, group ? {group: `${clip?.id}:${group}`} : undefined);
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
      <aside className="inspector" data-panel="video" aria-label="Video">
        {warnings.length ? (
          <div className="insp-sec" data-warnings>
            <h3>Needs a look</h3>
            <div className="warnings">
              {warnings.map((w, i) => (
                <div key={i} className="warning">
                  <span>{w.msg}</span>
                  {w.textId ? <button className="link" onClick={() => onSelect({kind: 'text', id: w.textId!})}>select</button> : null}
                  {w.soundId ? <button className="link" onClick={() => onSelect({kind: 'sound', id: w.soundId!})}>select</button> : null}
                  {w.fix === 'missing-clip' ? (
                    <>
                      <button className="link" onClick={() => update((e) => (w.soundId ? removeSound(e, w.soundId) : removeText(e, w.textId!)))}>delete it</button>
                      {at ? (
                        <button className="link" onClick={() => update((e) => (w.soundId ? patchSound(e, w.soundId, {clip: at.clip.id, start: undefined})
                          : patchText(anchorText(e, w.textId!, null), w.textId!, {clip: at.clip.id, start: undefined, dur: undefined})))}>
                          stick to clip {edit.clips.findIndex((c) => c.id === at.clip.id) + 1}
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}
        <Section panel="video" title="Project brief">
          <textarea
            rows={8}
            value={edit.notes ?? ''}
            placeholder="What this video is, the hook, what to fix"
            aria-label="Project brief and notes"
            onChange={(e) => update((ed) => ({...ed, notes: e.target.value}), {group: 'notes'})}
            onBlur={endGroup}
          />
        </Section>
        <Section panel="video" title="Title and end card">
          <TextList edit={edit} ids={cards.map((t) => t.id)} onSelect={onSelect} />
          {missingCards.length ? <AddTextMenu items={missingCards} /> : null}
        </Section>
      </aside>
    );
  }

  const m = media.find((x) => x.src === clip.src);
  const idx = edit.clips.findIndex((c) => c.id === clip.id);
  const clipLen = clipFrames(clip, edit.fps) / edit.fps; // output seconds: the longest a fade can be
  const words = clipTexts(edit, clip.id);
  const length = ((clip.out - clip.in) / clipSpeed(clip)).toFixed(2);
  const masked = hasPartialMask(clip);
  const zoom = clip.zoom;
  const focus = (patch: {x?: number; y?: number}, group: string) => setClip({zoom: {...zoom!, ...patch}}, group);
  const tabs: Record<ClipTab, React.ReactNode> = {
    video: (
      <>
        <Section panel="clip" title="Source">
          <SourcePicker project={project} clip={clip} media={media} update={update} />
        </Section>
        <Section panel="clip" title="Trim">
          {m && m.duration > 0 ? <TrimStrip project={project} edit={edit} clip={clip} recording={m} frame={frame} update={update} endGroup={endGroup} /> : null}
          <div className="row">
            <Num label="In" unit="s" field="in" value={clip.in} min={0} max={clip.out - 0.05} onChange={(v) => setClip({in: Math.max(0, Math.min(v, clip.out - 0.05))}, 'in')} onBlur={endGroup} />
            <Num label="Out" unit="s" field="out" value={clip.out} min={clip.in + 0.05} max={m?.duration} onChange={(v) => setClip({out: Math.max(clip.in + 0.05, Math.min(v, m?.duration ?? v))}, 'out')} onBlur={endGroup} />
          </div>
          <SlipControl clip={clip} recording={m} fps={edit.fps} update={update} />
          <p className="muted small">{length} s on screen</p>
        </Section>
        <Section panel="clip" title="Note">
          <textarea rows={3} value={clip.note ?? ''} placeholder="Not shown in the video" aria-label="Note (not shown in video)" onChange={(e) => setClip({note: e.target.value}, 'note')} onBlur={endGroup} />
        </Section>
      </>
    ),
    transform: (
      <>
        <Section panel="clip" title="Framing">
          <div className="field">
            <div className="seg" role="group" aria-label="Clip framing" data-field="fit">
              {CLIP_FITS.map(fit => {
                const selected = (clip.fit ?? 'fill') === fit;
                return <button key={fit} type="button" aria-pressed={selected} disabled={masked}
                  title={fit === 'fit' ? 'Show the whole recording with black bars' : 'Crop the edges to fill the canvas'}
                  onClick={() => {
                    if (selected || masked) return;
                    setClip({fit: fit === 'fit' ? fit : undefined});
                  }}>{fit === 'fit' ? 'Fit' : 'Fill'}</button>;
              })}
            </div>
            <span className="muted small">{masked ? 'A partial privacy mask locks framing. Moving the picture could reveal what it hides.'
              : clip.fit === 'fit' ? 'Shows the whole video with black bars before zoom.' : 'Crops the edges to fill the canvas.'}</span>
          </div>
        </Section>
        <BackdropSection clip={clip} mattes={mattes} update={update} endGroup={endGroup} />
        <Section panel="clip" title="Zoom">
          <Num
            label="Scale" unit="x" field="zoom" value={zoom?.scale ?? 1} step={0.05} min={1} max={3} slider={{min: 1, max: 3, step: 0.05}}
            onChange={(v) => {
              if (zoom) zoomFocus.current = {clip: clip.id, x: zoom.x, y: zoom.y};
              const f = zoom ?? (zoomFocus.current?.clip === clip.id ? zoomFocus.current : null);
              setClip({zoom: v > 1 ? {scale: v, x: f?.x ?? 0.5, y: f?.y ?? 0.5} : null}, 'zoom');
            }}
            onBlur={() => {
              zoomFocus.current = null;
              endGroup();
            }}
          />
        </Section>
        <Section panel="clip" title="Focus">
          <Pad x={zoom?.x ?? 0.5} y={zoom?.y ?? 0.5} disabled={!zoom} title={zoom ? 'Drag to the part of the shot to zoom in on' : 'Zoom in first'} onMove={(x, y) => focus({x, y}, 'focus')} onDone={endGroup} />
          <div className="row">
            <Num label="Focus x" value={zoom?.x ?? 0.5} step={0.05} min={0} max={1} slider={{min: 0, max: 1, step: 0.01}} disabled={!zoom} onChange={(x) => focus({x}, 'zx')} onBlur={endGroup} />
            <Num label="Focus y" value={zoom?.y ?? 0.5} step={0.05} min={0} max={1} slider={{min: 0, max: 1, step: 0.01}} disabled={!zoom} onChange={(y) => focus({y}, 'zy')} onBlur={endGroup} />
          </div>
        </Section>
      </>
    ),
    speed: (
      <Section panel="clip" title="Speed">
        <Num label="Playback" unit="x" field="speed" value={clipSpeed(clip)} step={0.25} min={0.25} max={8} slider={{min: 0.25, max: 4, step: 0.05}} onChange={(v) => setClip({speed: v > 0 ? v : 1}, 'speed')} onBlur={endGroup} />
        <p className="muted small">{length} s on screen</p>
      </Section>
    ),
    audio: (
      <Section panel="clip" title="Audio" reveal={revealAudio}>
        <Check label="Mute camera audio" checked={!!clip.muted} onChange={(muted) => {
          forgetMuted(project, edit, clip.id); // a mute set by hand is the creator's: the track speaker leaves it
          setClip({muted});
        }} />
        <Num label="Volume" unit="%" field="volume" value={Math.round(clipVolume(clip) * 100)} step={5} min={0} max={VOLUME_MAX * 100} slider={{min: 0, max: VOLUME_MAX * 100, step: 1}} onChange={(v) => setAudio('volume', v / 100)} onBlur={endGroup} />
        <div className="row">
          <Num label="Fade in" unit="s" field="fadeIn" value={clipFadeIn(clip)} step={0.1} min={0} max={clipLen} slider={{min: 0, max: clipLen, step: 0.05}} onChange={(v) => setAudio('fadeIn', Math.min(v, clipLen))} onBlur={endGroup} />
          <Num label="Fade out" unit="s" field="fadeOut" value={clipFadeOut(clip)} step={0.1} min={0} max={clipLen} slider={{min: 0, max: clipLen, step: 0.05}} onChange={(v) => setAudio('fadeOut', Math.min(v, clipLen))} onBlur={endGroup} />
        </div>
        <p className="muted small" data-audio-summary>{audioSummary(clip)}</p>
      </Section>
    ),
    blur: (
      <Section panel="clip" title="Blur boxes">
        {(clip.blur ?? []).map((b, i) => (
          <div key={i} className="insp-card" role="group" aria-label={`Blur box ${i + 1}`}>
            <div className="insp-card-head">
              <b title="While paused, drag it on the video">Box {i + 1}</b>
              <span className="muted small" title="Seconds of the source footage">{(b.from ?? clip.in).toFixed(2)}–{(b.to ?? clip.out).toFixed(2)} s</span>
              <div className="spacer" />
              <button className="icon-btn" onClick={() => setClip({blur: clip.blur!.filter((_, j) => j !== i)})} title="Remove this blur box" aria-label={`Remove blur box ${i + 1}`}>
                <IconTrash />
              </button>
            </div>
            <BlurTiming edit={edit} clip={clip} box={b} index={i} frame={frame} onChange={(box) => setClip({blur: clip.blur!.map((x, j) => (j === i ? box : x))})} />
          </div>
        ))}
        <button className="add-chip wide" title="Hide a screen or a logo" onClick={() => setClip({blur: [...(clip.blur ?? []), {x: 0.25, y: 0.35, w: 0.5, h: 0.2}]})}>
          <IconPlus />
          Add blur box
        </button>
      </Section>
    ),
    words: (
      <Section panel="clip" title="Words on this clip">
        {words.length ? <TextList edit={edit} ids={words.map((t) => t.id)} onSelect={onSelect} /> : null}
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
    ),
  };
  return <aside key={clip.id + clipTab} className="inspector" data-panel="clip" data-tab={clipTab} aria-label={`Clip ${idx + 1}`}>{tabs[clipTab]}</aside>;
};
