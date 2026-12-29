import {requestPolicy} from '../../shared/editRequest.ts';
import {numberedShot} from '../../shared/shotNumber.ts';
import {backgroundRequest, brandPlaceholder, isLaunchFilm, motionPreferences, suggestedBrand, suggestedMotionParts,
  type MotionBrief, type MotionPart} from '../../shared/motionBrief.ts';
import type {Storyboard} from '../../shared/storyboard.ts';
import type {MotionChoice} from './motionChoices.ts';

type Pitch = {idea:string; question?:string; options?:string[]; part?:MotionPart; writingLine?:boolean};

// This first turn happens on the Mac, before the user decides whether to
// share any pictures. Only describe things we measured or the creator told us.
export function motionPitch(brief:MotionBrief, board?:Storyboard):Pitch {
  const {brand,mode,parts} = brief;
  const launch = isLaunchFilm(brief);
  const name = brand===brandPlaceholder ? 'your brand' : brand;
  if (mode==='revise') return {idea:'Pick a shot in the strip or name it in your message. I’ll keep the rest of the edit in place.'};
  if (mode==='overlay') return {idea:'I’d build this over your footage and keep the camera sound. You can anchor it to a frame or a spoken word.'};
  const first = board?.shots[0];
  const last = board?.shots.at(-1);
  const short = board && board.shots.filter(shot=>shot.fromFrame < board.fps).length;
  let idea = '';
  if (board && first && last) {
    const length = (last.fromFrame+last.frames)/board.fps;
    const count = board.shots.length;
    const duration = Number(length.toFixed(2));
    idea = count===1 ? `I found one continuous ${duration}s shot. ` :
      `I found ${count} shots in ${duration}s. ` +
      (short && short>=4 && length>1 ? `${short} start in the first second. ` :
        `The opening lasts ${Number((first.frames/board.fps).toFixed(2))}s. `);
  }
  if (launch) {
    idea += short && short>=4 && parts.includes('timing')
      ? `I’d hold the mark in the center while the scenes change behind it, then give ${name} a quiet closing shot.`
      : `I’d build the movement around one recognizable mark and let it settle beside the name at the end.`;
  } else if (board && first && last) {
    idea += first===last ? 'I’d introduce the subject in one move and hold the final pose.' :
      last.frames>first.frames*2 ? 'I’d open with movement, then use that longer last shot to let the idea land.' :
        'I’d carry one visual detail across the cuts so the new scenes feel connected.';
  } else {
    idea = 'I’d start with one clear shape, show how it changes and hold the last pose long enough to read.';
  }
  if (launch && brand===brandPlaceholder && !brief.message.includes(later)) {
    return {idea,question:'What name should appear at the end?',options:[later]};
  }
  if (board && first && !/\b(?:palette|colou?rs?|colou?ring)\b/i.test(brief.message) && first.palette.length) {
    return {idea,question:'I’d carry these colors through the cut. Does that fit your brand?',part:'palette',
      options:['Match its colors','Use my colors']};
  }
  if (board && board.shots.length>1 && !/\b(?:pacing|pace|timing|cuts?|rhythm)\b/i.test(brief.message)) {
    return {idea,question:'I’d keep the original cuts. Does that pace feel right?',part:'timing',options:['Keep the rhythm','Use new timing']};
  }
  if (launch && !brief.copy && !/\b(?:name only|name alone|no (?:tagline|closing line))\b/i.test(brief.message)) {
    if (brief.message.split('\n').includes(addLine)) {
      return {idea,question:'What should the line under the name say?',options:['Name only'],writingLine:true};
    }
    return {idea,question:'I’d end on the name alone. Should I keep it that way?',options:['Name only',addLine]};
  }
  return {idea};
}

const later = 'Decide on a name later';
const addLine = 'Add a line';
const unsure = /^(?:(?:i(?:['’]m| am)?|we(?:['’]re| are)?) )?(?:not (?:quite )?sure|unsure|undecided|don['’]?t know|do not know|haven['’]t decided|no idea|maybe|idk|skip|you decide|later|decide on a name later)(?: yet| for now)?[.!?]*$/i;

// A short answer is meaningful only against the current question. Keep
// explicit requests and anything with additional instructions for review.
export function pitchReply(brief:MotionBrief, pitch:Pitch, reply:string):string|undefined {
  const text = reply.trim();
  if (!text || !pitch.question) return;
  const answer = text.toLowerCase().replace(/[.!]+$/,'').trim();
  const exact = pitch.options?.find(item=>item.toLowerCase()===answer);
  if (exact) return exact;
  if (pitch.options?.includes(later) && unsure.test(text)) return later;
  if (motionQuestion(text)) return;
  const yes = /^(?:y|yes|yeah|yep|ok|okay|sure|sounds good|that works|go ahead|do that|the first one|a|same|keep it|you decide)(?: please)?$/.test(answer);
  const no = /^(?:n|no|nope|nah|the second one|b)$/.test(answer);
  if (pitch.part && pitch.options) {
    if (yes || no) return pitch.options[no?1:0];
    if (pitch.part==='palette') {
      if (/^(?:(?:yeah|yes|use|keep|match) )?(?:(?:the )?(?:same|reference|its) )?(?:colou?rs?|colou?ring|palette)(?: please)?$/.test(answer) ||
          /^(?:the reference|match it|same as (?:the )?reference)$/.test(answer)) return pitch.options[0];
      if (/^(?:my|our|brand|own) (?:brand )?(?:palette|colou?rs?)$/.test(answer)) return pitch.options[1];
    }
    if (pitch.part==='timing') {
      if (/^(?:same (?:timing|pacing|cuts)|(?:match|keep) (?:the |its )?(?:cuts|timing|rhythm|pace))$/.test(answer)) return pitch.options[0];
      if (/^(?:new timing|different pace|change the timing)$/.test(answer)) return pitch.options[1];
    }
  }
  if (pitch.options?.includes('Name only')) {
    if (/^(?:just the name|name alone|no tagline|no line|skip)$/.test(answer)) return 'Name only';
    if (!pitch.writingLine) return yes ? 'Name only' : no ? addLine : undefined;
    if (no || unsure.test(text)) return 'Name only';
    if (!yes && text.length<=120 && !/["“”\n]|\b(?:shot|scene) \d|^(?:make|change|keep|add|use|set|end with|instead|please)\b/i.test(text)) {
      return 'End with “'+text+'”';
    }
    return;
  }
  if (!yes && !no && !pitch.part && brief.brand===brandPlaceholder && refineMotionBrief(brief,text).brand!==brief.brand) return text;
}

// Sample the first measured color in each shot, skipping near-duplicates.
export function referenceColors(board:Storyboard):string[] {
  const colors:string[] = [];
  for (const shot of board.shots) {
    const color = shot.palette[0];
    if (!/^#[0-9a-f]{6}$/i.test(color)) continue;
    const rgb = (hex:string)=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
    const swatch = rgb(color);
    if (colors.some(item=>Math.hypot(...rgb(item).map((v,i)=>v-swatch[i]))<48)) continue;
    colors.push(color);
    if (colors.length===8) break;
  }
  return colors;
}

// Only a standalone acceptance takes this path. An explicit edit gets a
// fresh selection and never inherits the other shots mentioned in an answer.
export function acceptsSuggestion(message:string):boolean {
  return /^(?:(?:yes|yeah|okay|ok)[, ]+)?(?:do (?:it|that)|try (?:it|that)|go (?:ahead|with that)|(?:use|apply) (?:it|that|(?:this|that|your) (?:direction|idea|suggestion|recommendation)))[.!]?$/i.test(message.trim());
}

// Only infer the response format from the recommendation. Its nouns,
// numbers and quoted examples must never become selection instructions.
export function suggestedRevision(answer:string):string {
  const sentences = answer.split(/[.!?]\s+|\n/);
  const actions = sentences.filter(line=>/\b(?:change|make|set|move|recolou?r|turn|use|resize|rotate|hide|show|try)\b/i.test(line));
  const change = actions.length===1 ? actions[0] : answer;
  return backgroundRequest(change)==='only' ? 'Use the suggested background.' : 'Use the suggestion.';
}

export function motionQuestion(text:string):boolean {
  return requestPolicy(text,'Edit')==='Ask' || /^(?:can|could|would) (?:i|we) (?:see|discuss|talk|try talking|compare)\b/i.test(text.trim()) ||
    /\?\s*$/.test(text) && !/^(?:(?:please|hey) )?(?:can|could|would|will) (?:you|we) (?:make|change|set|add|move|animate|draw|use|keep|try)\b/i.test(text.trim());
}

export function referenceQuestionShot(text:string, board:Storyboard, viewed:number):number|undefined {
  const number = numberedShot(text);
  if (number!==undefined) return number ?? undefined;
  if (/\b(?:last|final|closing) (?:shot|scene|card|frame)\b/i.test(text)) return board.shots.length;
  if (/\bopening (?:shot|scene|frame)\b/i.test(text)) return 1;
  if (/\b(?:this (?:shot|frame|scene|one|cut)|here|(?:does|is) this work(?:ing)?)\b/i.test(text)) return viewed;
}

export function withPart(brief:MotionBrief, part:MotionPart, enabled:boolean):MotionBrief {
  const parts = brief.parts.filter(item=>item!==part);
  if (enabled) parts.push(part);
  return {...brief,parts};
}

// Carry the existing brief into a refinement. A text reply can never opt
// into sharing images or replace the selected brand pictures.
export function refineMotionBrief(brief:MotionBrief, reply:string):MotionBrief {
  const text = reply.trim();
  if (!text) return brief;
  const message = [brief.message,text].filter(Boolean).join('\n');
  const next:MotionBrief = {...brief,message,...motionPreferences(text)};
  if (brief.mode==='compose') {
    const name = text.replace(/^(?:call it|it['’]s|the name is)\s+/i,'');
    if (/\bbrand(?: name)?\s*(?:[:=]|is\b)/i.test(text)) next.brand = suggestedBrand(text,brief.brand);
    else if (brief.brand===brandPlaceholder && (name!==text || !brief.message.includes(later)) && !unsure.test(text) && !motionQuestion(text) && name.length<=64 && /^[\p{L}\d][\p{L}\d '&.-]*$/u.test(name) &&
      (name!==text || !/^(?:add|use|no|just|please|make|change|keep|match|skip|set|end|go|yes|you|same|do|start|try|let|decide|name only|not|maybe|yeah|sure|ok|okay|sounds good)\b/i.test(name))) next.brand = name;
    const line = /(?:^|\b(?:end with|tagline|closing line|copy)(?: is| should be)?[: ]+)[“"]([^"”\n]{1,120})["”]/i.exec(text);
    if (line) next.copy = line[1];
    if (/^name only$/i.test(text)) next.copy = '';
  }
  if (/\b(?:our|my|brand|own) (?:brand )?(?:colou?rs?|palette)\b|\b(?:skip|ignore|avoid|don't match) (?:the |its )?(?:colou?rs?|palette)\b/i.test(text)) {
    return withPart(next,'palette',false);
  }
  if (suggestedMotionParts(text).includes('palette') || /^(?:match|use|keep) (?:its|the same) colou?rs?[.!]?$/i.test(text)) {
    return withPart(next,'palette',true);
  }
  if (/^(?:keep the rhythm|match the cuts|same timing)[.!]?$/i.test(text)) return withPart(next,'timing',true);
  if (/^(?:use new timing|change the timing)[.!]?$/i.test(text)) return withPart(next,'timing',false);
  return next;
}

// Only a complete answer may take the shortcut. “Softer, and change shot
// three” still needs the full request and its review.
export function choiceReply(choice:MotionChoice|undefined, text:string):'A'|'B'|'decide'|'rest'|undefined {
  if (!choice) return;
  const answer = text.toLowerCase().trim().replace(/[.!]+$/,'').replace(/^(?:please |let’s |let's |go with |try )/,'');
  if (/^(?:you decide|your call|yes|yeah|yep|ok|okay|sure|sounds good|that works|go ahead|do that)$/.test(answer)) return 'decide';
  if (answer==='handle the rest') return 'rest';
  if (['a','the first one',choice.A.toLowerCase()].includes(answer)) return 'A';
  if (['b','the second one',choice.B.toLowerCase()].includes(answer)) return 'B';
  if (choice.kind==='opening' && /^(?:the )?(?:logo|initial) only$/.test(answer)) return 'B';
  if (choice.kind==='sound' && /^(?:make (?:it|them) )?(?:quieter|softer)(?: ticks| clicks)?$/.test(answer)) return 'B';
}
