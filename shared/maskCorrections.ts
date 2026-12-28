import type {SourceRule} from './sourcePrivacy.ts';

export type MaskShape = Pick<SourceRule, 'width' | 'height' | 'fit' | 'zoom' | 'box'>;
export type MaskCorrection = {
  token: string;
  shot: number; // One-based position in the reviewed cut.
  previous: MaskShape[];
  current: MaskShape[];
  stillProtected: boolean;
  remainingProblem: string | null;
};
export type MaskCorrectionReview = {
  base: string;
  choices: MaskCorrection[];
  warning: string;
  limitation: string | null;
};
export type MaskCorrectionResult = Pick<MaskCorrectionReview, 'base'> & Pick<MaskCorrection, 'stillProtected' | 'remainingProblem'>;
