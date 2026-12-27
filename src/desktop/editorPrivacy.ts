import {recordingSources} from '../../shared/visuals.ts';
import {
  protectedSource, sourcePrivacyProblem, sourcePrivacyRepair, sourceRulesForEdit, SourcePrivacyError, type SourceRule,
} from '../../shared/sourcePrivacy.ts';
import type {EditDoc, MediaInfo} from '../../shared/types.ts';

type Coverage = {
  media: MediaInfo[];
  rules: SourceRule[];
  problem: string | null;
  repair: ReturnType<typeof sourcePrivacyRepair>;
};

// Withhold the whole player until coverage is known. The compositor can decode frames
// for the next shot and a transition before the playhead reaches them.
export function editorPrivacy(edit: EditDoc, media: MediaInfo[], saved?: readonly SourceRule[]): Coverage {
  const closed = {media:[], rules:[], repair:null};
  if (!saved) return {...closed, problem:'Checking footage and privacy masks…'};
  try {
    const local = sourceRulesForEdit(edit);
    const rules = [...saved, ...local];
    const hidden = protectedSource(rules);
    const safe = media.map(row => row.protected || hidden(row.src) ? {...row, protected:true, thumb:null} : row);
    const available = new Set(safe.filter(item => !item.missing).map(item => item.src));
    if ([...recordingSources(edit)].some(src => !available.has(src))) {
      return {media:safe, rules, repair:null, problem:'A recording is missing or no longer selected. Relink it in Library or choose it in Media.'};
    }
    const problem = sourcePrivacyProblem(edit, saved);
    return {media:safe, rules, problem, repair: problem ? sourcePrivacyRepair(edit, saved) : null};
  } catch (error) {
    if (error instanceof SourcePrivacyError) return {...closed, problem:error.message};
    throw error;
  }
}
