import {randomUUID} from 'node:crypto';
import {withAutoCaptions, type Heard} from '../shared/captions.ts';
import {styleAutoCaptions, styleNewClip} from '../shared/desktopStyle.ts';
import {keepsCuts, type MatchChoices, type MatchPreview} from '../shared/referenceMatch.ts';
import {extractPattern} from '../shared/referencePattern.ts';
import {hasContent, type EditDoc, type MediaInfo, type Transition} from '../shared/types.ts';
import {montageVisuals} from '../shared/visualRhythm.ts';
import {InvalidSuggestion, planEdit} from './assistantPlan.ts';
import type {MatchSource} from './assistantStyle.ts';
import {describeReference} from './finishedReference.ts';
import {shotRhythm, ShotRhythmError, type ShotWindow} from './shotRhythm.ts';
import {validate} from './validate.ts';
import type {MomentCosts} from './montageMoments.ts';

// Styles follow the measured beat, even when two takes share it. Keep the
// original reference for comparison and saving a reusable pattern.
function windowStyles(reference:MatchSource, windows:ShotWindow[], fps:number):MatchSource {
  function align<T extends {frames:number; transition?:Transition}>(shots:T[]):T[] {
    return windows.map(({index,frames},i) => {
      const shot = {...shots[index],frames};
      if (windows[i-1]?.index === index) delete shot.transition;
      return shot;
    });
  }
  if (reference.kind === 'cut') return {...reference,fps,shots:align(reference.shots)};
  const pattern = extractPattern(reference);
  return {kind:'file',...pattern,fps,shots:align(pattern.shots)};
}

export function localMatch({edit, reference, media, match, heard, moments}:{
  edit:EditDoc; reference:MatchSource; media:MediaInfo[]; match:MatchChoices; heard:Heard; moments?:MomentCosts;
}):Omit<MatchPreview,'scope'> {
  const changes:string[] = [];
  let before = edit;
  let style = reference;
  if (match.montage && (match.keepCuts || hasContent(edit))) {
    throw new ShotRhythmError('Match shot rhythm needs an empty timeline with Keep my cuts off.');
  }
  const rhythm = match.montage ? shotRhythm({fps:edit.fps,media,reference,moments,preserveOrder:match.preserveOrder}) : undefined;
  if (!edit.clips.length) {
    const main = media[0];
    if (!main) throw new InvalidSuggestion('Add an unprotected recording as your main take.');
    const takes = match.keepCuts ? [main] : media;
    const windows = rhythm?.windows ?? takes.map(({src,duration}) => ({src,in:0,out:duration}));
    const clips = windows.map(({src,in:start,out}) => {
      const clip = {id:randomUUID(),src,in:start,out};
      return match.parts.includes('shots') ? styleNewClip(clip,edit.preset) : clip;
    });
    before = {...edit,clips};
    if (rhythm) {
      style = windowStyles(reference,rhythm.windows,edit.fps);
      if (match.ticks) {
        const ticks = clips.flatMap(({id},i) =>
          i && rhythm.windows[i-1].index !== rhythm.windows[i].index ?
            [{id:randomUUID(),clip:id,start:0,src:'tick',volume:.32}] : []).slice(0,128);
        if (ticks.length) {
          before = {...before,sounds:[...edit.sounds ?? [],...ticks]};
          changes.push('Add ' + ticks.length + (ticks.length === 1 ? ' editable tick' : ' editable ticks') +
            ' on reference cuts using Cue sounds.');
        }
      }
      const sources = media.length === 1 ? 'one recording' : rhythm.used + ' of ' + media.length + ' selected recordings';
      changes.push(clips.length + (clips.length === 1 ? ' editable shot' : ' editable shots') + ' from ' + sources);
      changes.push('Camera audio follows the cuts. Check for clipped words.');
      if (rhythm.total < rhythm.requested) changes.push('Fit the rhythm to ' + (rhythm.total/edit.fps).toFixed(2) +
        ' s of available footage without looping.');
      if (rhythm.merged) changes.push('Merge ' + rhythm.merged +
        (rhythm.merged === 1 ? ' reference shot' : ' reference shots') + ' shorter than one frame.');
      if (rhythm.splits) changes.push('Add ' + rhythm.splits +
        (rhythm.splits === 1 ? ' extra cut' : ' extra cuts') + ' where recordings ran short.');
    } else {
      changes.push(takes.length === 1 ? 'Start with the full main take' : 'Assemble ' + takes.length + ' recordings in order');
    }
  }
  if (match.parts.includes('text') && !before.texts.some(item => item.kind === 'caption')) {
    before = styleAutoCaptions(before,withAutoCaptions(before,heard,'lines',randomUUID));
    const count = before.texts.filter(item => item.kind === 'caption').length;
    if (count) changes.push('Add ' + count + ' lines from your transcript');
  }
  // The style pass must leave the allocated source frames and audio intact.
  const choices = rhythm ? {keepCuts:true,parts:match.parts.filter(part => part !== 'rhythm' && part !== 'overlays')} : match;
  const operations = rhythm && !choices.parts.length ? [] : [{op:'matchReference'}];
  const plan = planEdit({before, reference:style, media, match:choices, operations, policy:'Review', selection:null});
  let after = plan?.after ?? before;
  const punch = match.parts.includes('rhythm'), overlays = match.parts.includes('overlays');
  if (rhythm && (punch || overlays)) {
    after = {...after,clips:montageVisuals(after,rhythm.windows,{punch,overlays,media})};
  }
  if (match.keepCuts && !keepsCuts(edit,after,media[0])) throw new InvalidSuggestion('This proposal changed locked footage.');
  validate(after);
  const added = after.clips.flatMap(clip => clip.visuals ?? []).length - edit.clips.flatMap(clip => clip.visuals ?? []).length;
  if (added < 0) changes.push('Remove ' + -added + ' previous visual ' + (added === -1 ? 'accent' : 'accents'));
  if (added > 0) changes.push('Place ' + added + (added === 1 ? ' visual accent' : ' visual accents') + ' over the original audio');
  return {after, changes:[...changes,...plan?.changes ?? []], summary:describeReference(reference),
    lengths:reference.shots.map(shot => shot.frames), referenceFps:reference.fps,
    pattern:reference.kind === 'file' ? extractPattern(reference) : undefined};
}
