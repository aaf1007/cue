import React, {createContext, useContext, useEffect, useState} from 'react';
import {focusFrame, targetFrame, type AgentRole, type AgentTarget} from '../../shared/assistant.ts';
import type {EditDoc} from '../../shared/types.ts';
import {IconCursor} from './icons.tsx';

export type Activity = {role: AgentRole; target: AgentTarget; pending: boolean};
type ActivityState = {
  project?: string;
  pointers: Activity[];
  hidden: boolean;
  cut?: {project: string; clips: number; sources: number};
  selection?: {target: AgentTarget; label: string; project: string};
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

export function useAssistantSelection(project: string, edit: EditDoc | null, target: AgentTarget | null, sources: number): void {
  const {setState} = useActivity();
  const clips = edit?.clips.length;
  let label = '';
  if (edit && target?.kind === 'clip') {
    const index = edit.clips.findIndex(c => c.id === target.id);
    if (index >= 0) label = 'Clip ' + (index + 1) + ' · ' + edit.clips[index].src.split('/').at(-1);
  } else if (edit && target?.kind === 'text') {
    const text = edit.texts.find(t => t.id === target.id);
    if (text) label = text.kind[0].toUpperCase() + text.kind.slice(1) + ' · ' + (text.text || text.time || 'Empty text');
  }
  useEffect(() => {
    const selection = target && label ? {target, label, project} : undefined;
    const cut = clips === undefined ? undefined : {project, clips, sources};
    setState(prev => ({...prev, selection, cut}));
  }, [project, target, label, clips, sources, setState]);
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
