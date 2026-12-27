import React from 'react';
import {matchParts, type MatchChoices, type MatchPart} from '../../shared/referenceMatch.ts';

const labels: Record<MatchPart,string> = {
  shots:'Color', motion:'Camera moves', transitions:'Transitions', text:'Captions',
  titles:'Titles', rhythm:'Punch-ins', overlays:'Silent inserts',
};

export function MatchControls({value, onChange, firstCut, disabled, requireValid}:{
  value:MatchChoices; onChange:(value:MatchChoices) => void; firstCut:boolean; disabled?:boolean; requireValid?:boolean;
}):React.ReactElement {
  const {parts,keepCuts} = value;
  return <div className="cue-match-controls">
    <strong>What to match</strong>
    <div className="cue-choices">{matchParts.map(part => <label key={part}>
      <input type="checkbox" checked={parts.includes(part)}
        disabled={disabled || (requireValid && keepCuts && parts.length === 1 && parts.includes(part))}
        onChange={event => onChange({...value,parts:event.target.checked ?
          [...parts,part] : parts.filter(name => name !== part)})}/>{labels[part]}
    </label>)}</div>
    <label><input type="checkbox" checked={keepCuts} disabled={disabled || (requireValid && !parts.length)}
      onChange={event => onChange({...value,keepCuts:event.target.checked})}/> Keep my cuts</label>
    <p>{keepCuts ? firstCut ? 'Keep the first recording in full, including its audio.' :
      'Protect shot order, timing and camera audio.' : firstCut ?
        'Use all selected takes in order and match their lengths where possible.' : 'Preview shorter shots where possible.'}
      {keepCuts && firstCut && parts.includes('rhythm') && ' Punch-ins follow the reference rhythm throughout the take.'}
      {parts.includes('overlays') && ' Extra footage in this video can appear over your main take.'}</p>
    {keepCuts && !parts.length && <p role="alert">Choose at least one part to match.</p>}
  </div>;
}
