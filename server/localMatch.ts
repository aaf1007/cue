import {randomUUID} from 'node:crypto';
import {withAutoCaptions, type Heard} from '../shared/captions.ts';
import {styleAutoCaptions, styleNewClip} from '../shared/desktopStyle.ts';
import {keepsCuts, type MatchChoices, type MatchPreview} from '../shared/referenceMatch.ts';
import {extractPattern} from '../shared/referencePattern.ts';
import type {EditDoc, MediaInfo} from '../shared/types.ts';
import {InvalidSuggestion, planEdit} from './assistantPlan.ts';
import type {MatchSource} from './assistantStyle.ts';
import {describeReference} from './finishedReference.ts';
import {validate} from './validate.ts';

export function localMatch({edit, reference, media, match, heard}:{
  edit:EditDoc; reference:MatchSource; media:MediaInfo[]; match:MatchChoices; heard:Heard;
}):Omit<MatchPreview,'scope'> {
  const changes:string[] = [];
  let before = edit;
  if (!edit.clips.length) {
    const main = media[0];
    if (!main) throw new InvalidSuggestion('Add an unprotected recording as your main take.');
    const takes = match.keepCuts ? [main] : media;
    const clips = takes.map(({src,duration}) => {
      const clip = {id:randomUUID(),src,in:0,out:duration};
      return match.parts.includes('shots') ? styleNewClip(clip,edit.preset) : clip;
    });
    before = {...edit,clips};
    changes.push(takes.length === 1 ? 'Start with the full main take' : 'Assemble ' + takes.length + ' recordings in order');
  }
  if (match.parts.includes('text') && !before.texts.some(item => item.kind === 'caption')) {
    before = styleAutoCaptions(before,withAutoCaptions(before,heard,'lines',randomUUID));
    const count = before.texts.filter(item => item.kind === 'caption').length;
    if (count) changes.push('Add ' + count + ' lines from your transcript');
  }
  const plan = planEdit({before, reference, media, match, operations:[{op:'matchReference'}], policy:'Review', selection:null});
  const after = plan?.after ?? before;
  if (match.keepCuts && !keepsCuts(edit,after,media[0])) throw new InvalidSuggestion('This proposal changed locked footage.');
  validate(after);
  const added = after.clips.flatMap(clip => clip.visuals ?? []).length - edit.clips.flatMap(clip => clip.visuals ?? []).length;
  if (added < 0) changes.push('Remove ' + -added + ' previous visual ' + (added === -1 ? 'accent' : 'accents'));
  if (added > 0) changes.push('Place ' + added + (added === 1 ? ' visual accent' : ' visual accents') + ' over the original audio');
  return {after, changes:[...changes,...plan?.changes ?? []], summary:describeReference(reference),
    lengths:reference.shots.map(shot => shot.frames), referenceFps:reference.fps,
    pattern:reference.kind === 'file' ? extractPattern(reference) : undefined};
}
