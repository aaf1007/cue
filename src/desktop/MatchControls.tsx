import React from 'react';
import {matchParts, type MatchChoices, type MatchPart} from '../../shared/referenceMatch.ts';

const labels: Record<MatchPart,string> = {
  shots:'Color', motion:'Camera moves', transitions:'Transitions', text:'Captions',
  titles:'Titles', rhythm:'Punch-ins', overlays:'Silent inserts',
};

export function MatchControls({value, onChange, firstCut, allowMontage, disabled, requireValid}:{
  value:MatchChoices; onChange:(value:MatchChoices) => void; firstCut:boolean; allowMontage?:boolean; disabled?:boolean; requireValid?:boolean;
}):React.ReactElement {
  const {parts,keepCuts,montage} = value;
  const group = React.useId();
  return <div className="cue-match-controls">
    <strong>What to match</strong>
    <div className="cue-choices">{matchParts.map(part => <label key={part}>
      <input type="checkbox" checked={parts.includes(part)}
        disabled={disabled || (requireValid && keepCuts && parts.length === 1 && parts.includes(part))}
        onChange={event => onChange({...value,parts:event.target.checked ?
          [...parts,part] : parts.filter(name => name !== part)})}/>{labels[part]}
    </label>)}</div>
    {firstCut && allowMontage ? <>
      <strong>First cut</strong>
      <div role="radiogroup" aria-label="First cut" className="cue-choices">
        <label><input type="radio" name={group} checked={keepCuts} disabled={disabled || (requireValid && !parts.length)}
          onChange={() => onChange({parts,keepCuts:true})}/>Keep my cuts</label>
        <label><input type="radio" name={group} checked={!keepCuts && !montage} disabled={disabled}
          onChange={() => onChange({parts,keepCuts:false})}/>Trim in order</label>
        <label><input type="radio" name={group} checked={!!montage} disabled={disabled}
          onChange={() => onChange({parts,keepCuts:false,montage:true,preserveOrder:true})}/>Match shot rhythm</label>
      </div>
      {montage && <div className="cue-choices">
        <label><input type="checkbox" checked={!!value.preserveOrder} disabled={disabled}
          onChange={event => onChange({...value,preserveOrder:event.target.checked})}/>Keep recording order</label>
        <label><input type="checkbox" checked={!!value.ticks} disabled={disabled}
          onChange={event => onChange({...value,ticks:event.target.checked})}/>Add ticks on cuts</label>
      </div>}
    </> : <label><input type="checkbox" checked={keepCuts} disabled={disabled || (requireValid && !parts.length)}
      onChange={event => onChange({parts,keepCuts:event.target.checked})}/> Keep my cuts</label>}
    <p>{montage ? 'Cut between moments from your recordings to follow the reference. Camera audio is cut too, including speech.' :
      keepCuts ? firstCut ? 'Keep the first recording in full, including its audio.' :
      'Protect shot order, timing and camera audio.' : firstCut ?
        'Use all selected takes in order and match their lengths where possible.' : 'Preview shorter shots where possible.'}
      {keepCuts && firstCut && parts.includes('rhythm') && ' Punch-ins follow the reference rhythm throughout the take.'}
      {parts.includes('overlays') && ' Unused recordings can appear as silent inserts.'}</p>
    {keepCuts && !parts.length && <p role="alert">Choose at least one part to match.</p>}
  </div>;
}
