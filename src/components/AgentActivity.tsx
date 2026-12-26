import React, {createContext, useContext, useEffect, useState} from 'react';
import {focusFrame, targetFrame, type AgentRole, type AgentTarget} from '../../shared/assistant.ts';
import {findSound, soundName, soundSpan} from '../../shared/sounds.ts';
import {clipSpans, textSpan} from '../../shared/texts.ts';
import type {EditDoc, MediaInfo} from '../../shared/types.ts';
import {plainName} from '../util.ts';
import {IconCursor} from './icons.tsx';
import {clock} from './projectList.ts';

export type Activity = {role: AgentRole; target: AgentTarget; pending: boolean};
// The clip, text or sound that goes with a message. when: its time in the video, '' while it isn't in it.
type Attached = {target: AgentTarget; project: string; name: string; when: string; poster?: {src: string; at: number; media?: MediaInfo}};
type ActivityState = {
  project?: string;
  pointers: Activity[];
  hidden: boolean;
  cut?: {project: string; clips: number; sources: number};
  selection?: Attached;
};
const ActivityContext = createContext<{
  state: ActivityState;
  setState: React.Dispatch<React.SetStateAction<ActivityState>>;
}>({state: {pointers: [], hidden: false}, setState: () => {}});

export function ActivityProvider({children}: {children: React.ReactNode}): React.ReactElement {
  const [state, setState] = useState<ActivityState>({pointers: [], hidden: false});
  return <ActivityContext.Provider value={{state, setState}}>{children}</ActivityContext.Provider>;
}

export const useActivity = () => useContext(ActivityContext);

export function useAssistantSelection({project, edit, media, target}: {project: string; edit: EditDoc | null; media: MediaInfo[]; target: AgentTarget | null}): void {
  const {setState} = useActivity();
  const clips = edit?.clips.length;
  const clip = target?.kind === 'clip' ? edit?.clips.find(c => c.id === target.id) : undefined;
  const text = target?.kind === 'text' ? edit?.texts.find(t => t.id === target.id) : undefined;
  const sound = target?.kind === 'sound' && edit ? findSound(edit, target.id) : undefined;
  const span = !edit ? undefined : clip ? clipSpans(edit).find(s => s.clip.id === clip.id) : text ? textSpan(edit, text) : sound ? soundSpan(edit, sound) : undefined;
  const name = clip ? clip.src.split('/').at(-1)! : text ? plainName(text) : sound ? soundName(sound) : '';
  const [from, to] = edit && span && span.len > 0 ? [clock(span.from / edit.fps), clock((span.from + span.len) / edit.fps)] : [];
  const when = !from ? '' : from === to ? (span!.len / edit!.fps).toFixed(2) + ' s' : from + '–' + to;
  const src = clip?.src;
  const recording = src ? media.find(m => m.src === src) : undefined;
  const at = clip ? (clip.in + clip.out) / 2 : 0;
  useEffect(() => {
    const selection = target && name ? {target, project, name, when, poster: src ? {src, at, media: recording} : undefined} : undefined;
    const cut = clips === undefined ? undefined : {project, clips, sources: media.length};
    setState(prev => ({...prev, selection, cut}));
  }, [project, target, name, when, src, at, recording, clips, media.length, setState]);
}

type Props = {edit: EditDoc; project: string; pad: number; pps: number; onFocus: (target: AgentTarget, frame: number) => void};

// A pin marks an actual selection sent for review or an id returned by the agent.
// No synthetic cursor movement, and no pin if the referenced shot disappears.
export function AgentPointers({edit, project, pad, pps, onFocus}: Props): React.ReactElement | null {
  const {state} = useActivity();
  if (state.project !== project || state.hidden || !state.pointers.length) return null;
  const positions: number[] = [];
  return <>
    {state.pointers.map(({role, target, pending}) => {
      const frame = targetFrame(edit, target);
      if (frame == null) return null;
      const left = pad + frame * pps / edit.fps;
      const stacked = positions.some(x => Math.abs(x - left) < 85);
      positions.push(left);
      return <button key={role} className="agent-pointer" data-role={role} data-pending={pending}
        style={{left, top: stacked ? 25 : 3}}
        title={role + (pending ? ' is reviewing ' : ' referenced ') + target.kind + ' ' + target.id}
        onClick={event => {event.stopPropagation(); onFocus(target, focusFrame(edit, target) ?? frame);}}>
        <IconCursor size={15}/><span>{role}</span>
      </button>;
    })}
  </>;
}
