import {delegation} from '../shared/direction.ts';
import type {DesktopRequest, DirectionNotes} from '../shared/desktopAgent.ts';

// Precise edits still follow the ordinary Ask, Review and Edit policies.
export function guided(req: DesktopRequest): boolean {
  if (req.direction?.mode !== 'direct' || req.policy === 'Ask' || delegation(req.message)) return false;
  const request = req.message.trim().replace(/^(?:(?:can|could|would) you )?(?:please )?/i, '');
  return !/^(?:trim|remove|delete|mute|unmute|split|crop|set|rename|rotate|move|replace|change|add)\b[^.!?\n]*(?:\d|\b(?:seconds?|frames?|title|caption|clip|volume|color|sound|shot)\b)[.!]?$/i.test(request);
}

// A draft can contain shots that do not exist in the saved edit. Only
// compare those locks with the verified preview used for this revision.
export function effectiveLocks(req:DesktopRequest):string[] {
  return [...new Set([...req.direction?.locks ?? [],...req.revise?.holds ?? []])];
}

export function creativeDirection(req: DesktopRequest, aliases: Map<string,string>): string {
  if (!req.direction) return '';
  const {only} = req.direction;
  const locked = effectiveLocks(req).flatMap(id => aliases.get(id) ?? []);
  const target = only && aliases.get(only);
  const instructions = [
    'Use the selected creative guidance or Cue’s built-in direction workflow. Respect explicit creator decisions, locks, the brief and authorized evidence. Review the result for framing, timing, legibility, audio continuity and unsupported assumptions. Never claim to have watched a render.',
    locked.length && 'Preserve these shots exactly including position, timing, sound and all overlapping layers: '+locked.join(', ')+'. Explain conflicting requests without editing.',
    target && 'Edit only '+target+' and its attached layers. Preserve every other shot and all unrelated audio.',
  ];
  if (req.motion) {
    instructions.push(guided(req) ? 'Direct with me. Make each shot a concrete editable proposal for review. Use its name to describe the specific action for the storyboard.' :
      'Quick draft. Decide any missing creative details and follow the approved brand brief.');
  } else if (req.policy !== 'Ask') {
    instructions.push(
      'Keep the JSON response format. You may include "assumptions" (short string array). Identify uncertainties, especially when evidence is timing only.',
      guided(req)
        ? 'Direct with me. Pitch a specific direction in text, grounded in the available material. Build a playable proposal in operations now. After the pitch, put a single question about a specific shot, timing or sound choice in the "question" field. Keep questions out of text. Skip known answers. No questionnaire. For a first cut choose an opening and, if suitable, identify a contrasting later shot for an optional silent teaser with "teaserShot" (its one-based position in the proposed cut). Preserve narration.'
        : delegation(req.message) === 'choice'
          ? 'The creator delegates this choice only. Resolve the pending question, explain the choice and keep all prior decisions.'
          : 'Make the requested changes directly. For Quick draft, choose the direction, skip the interview, finish the cut and identify the assumptions you made.',
    );
  }
  return instructions.filter(Boolean).join('\n');
}

export function directionNotes(answer: Record<string,unknown>, req: DesktopRequest): DirectionNotes | undefined {
  if (!req.direction || req.policy === 'Ask') return;
  const question = guided(req) && typeof answer.question === 'string' ? answer.question.trim().split(/(?<=\?)/,1)[0].slice(0,500) : undefined;
  const assumptions = Array.isArray(answer.assumptions) ? answer.assumptions
    .filter((a): a is string => typeof a === 'string' && !!a.trim()).slice(0,5).map(a => a.trim().slice(0,300)) : [];
  const teaserShot = guided(req) && typeof answer.teaserShot === 'number' && Number.isSafeInteger(answer.teaserShot) &&
    answer.teaserShot > 1 ? answer.teaserShot : undefined;
  return {question, assumptions, teaserShot};
}
