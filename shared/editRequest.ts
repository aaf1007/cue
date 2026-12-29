import type {EditPolicy} from './assistant.ts';

const homePrefix = 'Make a first cut of this vertical reel from the recordings I just added. ';
const homeDefault = 'Start with a strong hook, keep the camera sound and attach any labels to their shots.';
export const firstCutRequest = (words: string): string => homePrefix + (words.trim() || homeDefault);

function normalizeRequest(message: string): string {
  const brief = message.startsWith(homePrefix) ? message.slice(homePrefix.length) : message;
  return brief.toLowerCase().replaceAll('’', "'").trim().replace(/\s+/g, ' ')
    .replace(/^(?:(?:hey |hi )?cue[,! ]+)?(?:please |pls )?(?:(?:can|could|would|will) (?:you|u) )?(?:please |pls )?/, '');
}

// Keep clear questions and requests to leave the video untouched read-only,
// even if the provider accidentally includes timeline operations.
export function requestPolicy(message: string, policy: EditPolicy): EditPolicy {
  if (policy !== 'Edit') return policy;
  const request = normalizeRequest(message);
  const question = /^(?:just )?(?:what|when|where|why|which|who|how|should (?:i|we)|do (?:you|u) think|is (?:it|this|the)|does (?:it|this|the)|explain|tell me|review|critique)\b/;
  const feedback = /^(?:just )?(?:give me |i (?:(?:only|just) )?want )?(?:some )?(?:editing )?(?:advice|feedback|suggestions?|tips|a critique|a review)\b/;
  const untouched = /\b(?:no (?:edits?|changes)|(?:advice|feedback|suggestions?) only|(?:do not|don't|never) (?:make (?:any )?(?:edits?|changes)|(?:edit|change|modify|touch|apply)(?:$|[.,!?]| (?:yet|anything|(?:my|the) (?:video|timeline|cut)|it|this)\b)))/;
  if (question.test(request) || feedback.test(request) || untouched.test(request)) return 'Ask';
  if (/^(?:preview|propose|suggest|show me a preview)\b|\b(?:for review|before (?:applying|making changes))\b/.test(request)) return 'Review';
  return 'Edit';
}

// Local assembly is only a fallback for an unconstrained first cut. Preserve
// exclusions, length limits and other specific instructions for the provider.
export function plainFirstCut(message: string, {direct=false}={}): boolean {
  if (message === firstCutRequest('')) return true;
  const request = normalizeRequest(message).replace(/[- ]+/g, ' ').replace(/[.!?]+$/, '');
  if (!/^(?:make|create|build|assemble|cut|edit|put together|turn) /.test(request)) return false;
  const target = request.replace(/^(?:put together|\w+) (?:me )?/, '')
    .replace(/^(?:these|my|the) (?:clips|recordings|videos|footage) into /, '')
    .replace(/ (?:from|using|with) (?:my|these|the|this|all) (?:clips|footage|recordings|videos)$/, '')
    .replace(/^(?:a|an|the|my|this) /, '');
  // These broader creative prompts may produce a preview, never an automatic fallback edit.
  if (direct && /^(?:(?:quiet|cinematic|short|vertical) )*(?:reel|video|montage|story|edit)(?: with a strong opening)?$/.test(target)) return true;
  return /^(?:(?:short|quick|rough|first|diml|ditl|day in (?:my|the) life|vertical) )*(?:cut|video|reel|montage|vlog|edit|diml|ditl|day in (?:my|the) life)$/.test(target);
}
