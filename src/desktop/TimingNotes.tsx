import React from 'react';
import type {TimingInput,TimingNote} from '../../shared/timingAnalysis.ts';

const meaning:Record<TimingNote['flag'],string> = {
  brief:'Quick flash',long:'Long hold',faster:'Pace picks up',slower:'Pace slows down',repeated:'Repeated length',
};

type Props={notes:TimingNote[];input:TimingInput;first?:number;onJump?:(index:number)=>void};
export function TimingNotes({notes,input,first=1,onJump}:Props) {
  return <div role="status" className="cue-timing-notes">
    {notes.length ? <ul>{notes.map(({shot,flag})=>{
      const number=first+shot-1;
      const label='Shot '+number+' · '+(input.frames[shot-1]/input.fps).toFixed(2)+'s';
      return <li key={shot}>
        {onJump ? <button type="button" className="cue-pill" title={'Jump to shot '+number}
          onClick={()=>onJump(number-1)}>{label}</button> : <strong>{label}</strong>} · {meaning[flag]}
      </li>;
    })}</ul> : <p>No pacing flags for these shots.</p>}
  </div>;
}
