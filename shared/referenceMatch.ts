import {clipSpeed, hasContent, type Clip, type EditDoc} from './types.ts';

export const matchParts = ['shots', 'motion', 'transitions', 'text', 'titles', 'rhythm', 'overlays'] as const;
export type MatchPart = typeof matchParts[number];
export type MatchChoices = {keepCuts:boolean; parts:MatchPart[]; montage?:true; preserveOrder?:boolean; ticks?:boolean};
export const defaultMatch: MatchChoices = {
  keepCuts:true, parts:['shots', 'motion', 'transitions', 'text', 'titles', 'rhythm'],
};

export function validMatch(value: unknown): value is MatchChoices {
  const match = value as MatchChoices;
  return !!match && typeof match.keepCuts === 'boolean' && Array.isArray(match.parts) &&
    (!match.keepCuts || match.parts.length > 0) && match.parts.every(item => matchParts.includes(item)) &&
    new Set(match.parts).size === match.parts.length &&
    Object.keys(match).every(k => k === 'parts' || k === 'keepCuts' ||
      (match.montage === true && !match.keepCuts && (k === 'montage' ||
        ((k === 'preserveOrder' || k === 'ticks') && typeof match[k] === 'boolean'))));
}

// A saved first-cut preference must never unlock an existing timeline.
export function matchForEdit(edit:EditDoc, match:MatchChoices = edit.preset?.pattern?.choices ?? defaultMatch):MatchChoices {
  // A timing-only preset has no permitted work left on an existing cut.
  // Keep Preview disabled until the creator chooses a style component.
  return !match.keepCuts && hasContent(edit) ? {keepCuts:true,parts:match.parts} : match;
}

// Compare the whole result. An agent can retime a recording via a split, a
// speed change or a sequence of otherwise valid operations.
export function keepsCuts(before: EditDoc, after: EditDoc, main?: Pick<Clip, 'src'> & {duration:number}): boolean {
  const baseline: Clip[] = before.clips.length ? before.clips :
    main ? [{id:'',src:main.src,in:0,out:main.duration}] : [];
  return before.fps === after.fps && baseline.length === after.clips.length && baseline.every((clip, i) => {
    const shot = after.clips[i];
    return (!clip.id || clip.id === shot.id) && clip.src === shot.src && clip.in === shot.in &&
      Math.abs(clip.out - shot.out) < .000001 && clipSpeed(clip) === clipSpeed(shot) &&
      !!clip.muted === !!shot.muted && (clip.volume ?? 1) === (shot.volume ?? 1) &&
      (clip.fadeIn ?? 0) === (shot.fadeIn ?? 0) && (clip.fadeOut ?? 0) === (shot.fadeOut ?? 0);
  });
}

export type ReferenceLayout = {y:number; height:number; color?:string};
export type MatchSummary = {
  shots:number; seconds:number; medianSeconds:number; looks:string[];
  moves?:import('./types.ts').MoveType[]; transitions?:import('./types.ts').TransitionType[];
  captionY?:number; titleY?:number; textUnavailable?:true;
};

export type MatchSetup = {
  motion?:boolean;
  match:MatchChoices;
  reference?:import('./desktopAgent.ts').DesktopReference;
};
export type MatchPreview = {
  after:EditDoc;
  changes:string[];
  summary:MatchSummary;
  lengths:number[];
  referenceFps:number;
  pattern?:import('./referencePattern.ts').ReferencePattern;
  scope:string;
};
