// The properties of one sound on the timeline.
import React, {useLayoutEffect, useRef, useState} from 'react';
import {anchorSound, framesLeft, lastSoundIn, patchSound, playedSounds, skippedFrames, soundName, soundPart, soundSeconds, soundSpan} from '../../shared/sounds.ts';
import {VOLUME_MAX, clipFrames, type EditDoc, type Sound} from '../../shared/types.ts';
import {soundUrl} from '../api.ts';
import type {Sel, Update} from './EditView.tsx';
import {Check, Num, OptNum, Section, StickTo} from './InspectorParts.tsx';
import {SoundWave} from './SoundLane.tsx';
import {IconPlay} from './icons.tsx';

// All of the file, with what the video doesn't play of it dimmed.
const Whole: React.FC<{project: string; sound: Sound; fps: number; from: number; len: number}> = ({project, sound, fps, from, len}) => {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const size = new ResizeObserver(() => setWidth(box.current?.clientWidth ?? 0));
    size.observe(box.current!);
    return () => size.disconnect();
  }, []);
  const seconds = soundSeconds(sound);
  const at = (frame: number): string => `${Math.min(100, (frame / fps / seconds) * 100)}%`;
  return (
    <div className="sound-whole" ref={box}>
      {width ? <SoundWave url={soundUrl(project, sound.src)} part={{...soundPart(sound, 0, seconds * fps, fps), fadeIn: 0, fadeOut: 0}} fps={fps} pps={width / seconds} /> : null}
      <i className="trim-out" style={{left: 0, width: at(from)}} />
      <i className="trim-out" style={{left: at(from + len), right: 0}} />
    </div>
  );
};

type Props = {
  project: string;
  edit: EditDoc;
  sound: Sound;
  frame: number;
  update: Update;
  endGroup: () => void;
  onSelect: (s: Sel) => void;
  onPlay: (id: string) => void; // the video around it, once
};

export const SoundInspector: React.FC<Props> = ({project, edit, sound, frame, update, endGroup, onSelect, onPlay}) => {
  const {fps} = edit;
  const {id} = sound;
  const span = soundSpan(edit, sound);
  const heard = playedSounds(edit).find((one) => one.sound.id === id);
  const file = soundSeconds(sound);
  const left = framesLeft(sound, fps);
  const len = Math.min(left, span?.len ?? left);
  const played = len / fps;
  const round = (v: number): number => Math.round(v * 100) / 100;
  // A value back at its default (0, full volume) leaves the field out of the doc.
  const set = (key: 'start' | 'dur' | 'in' | 'volume' | 'fadeIn' | 'fadeOut', value: number | undefined, rest = 0) =>
    update((e) => patchSound(e, id, {[key]: value === rest ? undefined : value}), {group: `${id}:${key}`});
  const seconds = (frames: number): string => (frames / fps).toFixed(2);
  const when = !span ? 'Not heard. Its clip is gone.'
    : sound.muted ? 'Muted.'
    : sound.volume === 0 ? 'Not heard. Its volume is 0%.'
    : heard ? `Plays ${seconds(heard.from)}–${seconds(heard.from + clipFrames(heard.part, fps))} s`
    : 'Not heard. It is outside the video.';
  return (
    <aside className="inspector" data-panel="sound" aria-label={`Sound: ${soundName(sound)}`}>
      <Section panel="sound" title="Sound">
        <div className="sound-card">
          <button type="button" className="icon-btn" aria-label="Play it in the video" title={heard ? 'Play it in the video' : when} disabled={!heard} onClick={() => onPlay(id)}><IconPlay size={14} /></button>
          <b>{soundName(sound)}</b>
          <span>{file.toFixed(2)} s</span>
        </div>
        <Whole project={project} sound={sound} fps={fps} from={skippedFrames(sound, fps)} len={len} />
        <Check label="Mute" checked={!!sound.muted} onChange={(muted) => update((e) => patchSound(e, id, {muted: muted || undefined}))} />
        <Num label="Volume" unit="%" field="soundVolume" value={Math.round((sound.volume ?? 1) * 100)} step={5} min={0} max={VOLUME_MAX * 100} slider={{min: 0, max: VOLUME_MAX * 100, step: 1}}
          onChange={(v) => set('volume', Math.min(VOLUME_MAX, Math.max(0, Math.round(v) / 100)), 1)} onBlur={endGroup} />
        <div className="row">
          {(['fadeIn', 'fadeOut'] as const).map((key) => (
            <Num key={key} label={key === 'fadeIn' ? 'Fade in' : 'Fade out'} unit="s" field={`sound-${key}`} value={sound[key] ?? 0} step={0.05} min={0} max={round(played)} slider={{min: 0, max: played, step: 0.01}}
              onChange={(v) => set(key, round(Math.min(played, Math.max(0, v))))} onBlur={endGroup} />
          ))}
        </div>
      </Section>
      <Section panel="sound" title="Timing">
        <StickTo edit={edit} clip={sound.clip} missing={!span} at={[span?.from ?? frame, frame]} onChange={(clip) => update((e) => anchorSound(e, id, clip ?? undefined))} />
        <div className="row">
          <OptNum label="Start" unit="s" field="soundStart" value={sound.start} placeholder="0" step={0.1} onChange={(v) => set('start', v)} onBlur={endGroup} />
          <OptNum label="Length" unit="s" field="soundLength" value={sound.dur} placeholder={String(round(left / fps))} min={0} step={0.1}
            onChange={(v) => set('dur', v && v > 0 && v < left / fps ? v : undefined)} onBlur={endGroup} />
        </div>
        <Num label="Trim start" unit="s" field="soundIn" value={sound.in ?? 0} step={0.05} min={0} max={round(lastSoundIn(file))} slider={{min: 0, max: lastSoundIn(file), step: 0.01}}
          onChange={(v) => set('in', Math.min(lastSoundIn(file), Math.max(0, v)))} onBlur={endGroup} />
        <p className="muted small" data-sound-when>{when}</p>
        {sound.clip && span ? <button className="link" onClick={() => onSelect({kind: 'clip', id: sound.clip!})}>Go to its clip</button> : null}
      </Section>
      <Section panel="sound" title="Note">
        <textarea rows={2} value={sound.note ?? ''} placeholder="Not heard in the video" aria-label="Note (not in the video)" onChange={(e) => update((doc) => patchSound(doc, id, {note: e.target.value || undefined}), {group: `${id}:note`})} onBlur={endGroup} />
      </Section>
    </aside>
  );
};
