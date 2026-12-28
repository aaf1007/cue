import {isLaunchFilm, type MotionBrief, type MotionProposal} from '../../shared/motionBrief.ts';
import {hasLocks, requireLocks, validateTimeline} from '../../shared/motionTimeline.ts';
import {SceneError} from '../../shared/scene.ts';
import type {EditDoc, Sound} from '../../shared/types.ts';
import type {Decision} from './directionBook.ts';

type Kind = 'opening'|'sound';
type Answer = 'A'|'B';
type Choice = {
  kind:Kind; question:string; pitch:string; A:string; B:string; recommend:Answer;
  answer?:Answer; delegated?:boolean;
};
type Opening = Choice & {kind:'opening'; scene:string; artwork:Map<string,boolean|undefined>};
type SoundMix = Choice & {kind:'sound'; levels:Map<string,Sound['volume']>};
export type MotionChoice = Opening | SoundMix;

export function motionChoices(before:EditDoc,proposal:MotionProposal,brief:MotionBrief):MotionChoice[] {
  const {after,origins} = proposal;
  const choices:MotionChoice[] = [];
  const first = after.scenes?.find(s=>s.id===origins?.[0]?.scene);
  if (first && !before.scenes?.some(s=>s.id===first.id) && isLaunchFilm(brief) &&
      origins && origins.length>1 && first.layers.some(l=>l.id==='mark' && !l.hidden) && !hasLocks(first)) {
    const artwork = new Map(first.layers.filter(l=>!l.hidden && l.id!=='mark' &&
      l.id!=='paper' && l.name!=='Logo backing').map(l=>[l.id,l.hidden]));
    if (artwork.size) {
      const fast = first.frames/after.fps < .25;
      const mark = brief.logo || brief.brand.toLowerCase()==='cue' ? 'logo' : 'initial';
      choices.push({kind:'opening',scene:first.id,artwork,A:'Full scene',B:'Just the '+mark,
        question:'How should '+brief.brand+' first appear?',
        pitch:'“'+first.name+'” lasts '+(first.frames/after.fps).toFixed(2)+'s. '+
          (fast?'I’d let the '+mark+' read alone before the faster cuts.':'I’d open on the moving artwork to establish the setting.'),
        recommend:fast?'B':'A'});
    }
  }
  // Never change imported audio, previously accepted ticks or the linked camera track.
  const added = after.sounds?.filter(sound=>sound.src==='tick' && !sound.muted &&
    !before.sounds?.some(s=>s.id===sound.id)) ?? [];
  if (added.length && !/\b(?:quieter|louder|soft(?:er)?|subtle|volume)\b/i.test(brief.message)) {
    const dense = added.length>5;
    choices.push({kind:'sound',levels:new Map(added.map(s=>[s.id,s.volume])),A:'Full level',B:'Softer',
      question:'How prominent should the cut sounds be?',
      pitch:(added.length===1?'One tick marks a cut. ':added.length+' ticks follow the cuts. ')+
        (dense?'I’d soften them so the pictures carry the rhythm.':'I’d keep them clear to emphasize the changes.'),
      recommend:dense?'B':'A'});
  }
  return choices;
}

export function tryMotionChoice(edit:EditDoc,choice:MotionChoice,answer:Answer):EditDoc {
  let after:EditDoc;
  if (choice.kind==='opening') {
    const first = edit.scenes?.find(s=>s.id===choice.scene);
    if (!first || hasLocks(first)) throw new SceneError('Unlock the opening and its layers to switch versions.');
    const layers = first.layers.map(layer=>{
      if (!choice.artwork.has(layer.id)) return layer;
      const hidden = answer==='B' || choice.artwork.get(layer.id);
      if (hidden!==undefined) return {...layer,hidden};
      const {hidden:_,...visible} = layer;
      return visible;
    });
    after = {...edit,scenes:edit.scenes!.map(s=>s===first ? {...s,layers} : s)};
  } else {
    const sounds = edit.sounds?.map(sound=>{
      if (!choice.levels.has(sound.id)) return sound;
      const original = choice.levels.get(sound.id);
      return {...sound,volume:answer==='B' ? (original ?? 1)*.4 : original};
    });
    after = {...edit,sounds};
  }
  requireLocks(edit,after);
  validateTimeline(after);
  return after;
}

export function motionDecisions(choices:MotionChoice[],turn:string):Decision[] {
  return choices.map(choice=>({
    turn:turn+'-'+choice.kind,question:choice.question,answer:choice[choice.answer ?? 'A'],
    ...(!choice.answer || choice.delegated ? {delegated:true,explanation:choice.delegated ? choice.pitch :
      'Kept the proposed version with the rest of the edit.'} : {}),
  }));
}
