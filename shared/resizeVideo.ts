import type {EditDoc} from './types.ts';
import {sizeHint, validFormat, videoSize, type VideoFormat} from './videoFormat.ts';
import {sourcePrivacyProblem, sourceRulesForEdit, SourcePrivacyError, type SourceRule} from './sourcePrivacy.ts';

type Resize = {edit: EditDoc; problem?: string};

// A mask is drawn over the framed recording. A different crop could move
// the subject outside its box, even though the normalized box is unchanged.
export function resizeVideo(edit: EditDoc, format: VideoFormat, rules: readonly SourceRule[] = []): Resize {
  if (!validFormat(format)) return {edit, problem: sizeHint};
  const {width, height} = videoSize(format);
  if (edit.width === width && edit.height === height) return {edit};
  const resized = {...edit, width, height};
  if (rules.length || edit.clips.some(c => c.blur?.length)) {
    try {
      const problem = sourcePrivacyProblem(resized, [...rules, ...sourceRulesForEdit(edit)]);
      if (problem) return {edit, problem};
    } catch (error) {
      if (error instanceof SourcePrivacyError) return {edit, problem:error.message};
      throw error;
    }
  }
  return {edit:resized};
}
