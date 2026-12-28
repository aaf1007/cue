import {demoForBrand,isLaunch} from './launchRequest.ts';
import {numberedShot,preservesShot,wholeShotLabel} from './shotNumber.ts';
import type {SpokenWord} from './captions.ts';
import {maxReferenceStills} from './storyboard.ts';
import {isPictureSrc} from './cards.ts';
import {allLayers,sceneSpans} from './motionTimeline.ts';
import {SceneError, type MotionScene, type SceneLayer} from './scene.ts';
import {clipSpans} from './timing.ts';
import {clipSpeed, type EditDoc} from './types.ts';
import type {MotionTargets} from './motionReview.ts';
import {validFormat, videoSize, type VideoFormat} from './videoFormat.ts';

export const motionParts = ['timing','movement','layout','typography','palette','sound'] as const;
export type MotionPart = typeof motionParts[number];
export type MotionTarget = {scene:string; layer?:string};
export type MotionBrief = {
  message:string;
  mode:'compose'|'overlay'|'revise';
  format:'project'|VideoFormat;
  seconds:number;
  at:number;
  brand:string;
  copy:string;
  brandNotes?:string;
  accent:string;
  logo?:string;
  pictures:string[];
  parts:MotionPart[];
  starts?:number[];
  referenceRevision?:string;
  stills:number[];
  target?:MotionTarget;
  word?:string;
};

// Review metadata only. Neither playback nor export needs the original workflow.
export type ShotOrigin = {
  scene:string;
  kind:'planned'|'local'|'fallback'|'title';
  reference?:number;
  uncertain?:boolean;
};
export type MotionProposal = {
  origins?:ShotOrigin[];
  after:EditDoc;
  changes:string[];
  warnings:string[];
  targets:MotionTargets;
  scope?:string;
  previewId?:string;
};
export type MotionRequest = {
  project:string;
  base:string;
  brief:MotionBrief;
  reference?:string;
  conversation?:string;
  motionPreview?:string;
};

const numbers = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'];
const parseNumber = (word:string):number => Number(word) || Math.max(0,numbers.indexOf(word.toLowerCase()));

const quantity = String.raw`(\d+(?:\.\d+)?|${numbers.slice(1).join('|')})`;
const durationPattern = new RegExp(String.raw`\b${quantity}[-\s]?(?:s|seconds?)\b`,'i');
const sequencePattern = new RegExp(String.raw`\b${quantity}\s+${durationPattern.source}\s+(?:(?:animated|silent|separate)\s+)?(?:scenes|shots|clips)\b`,'i');

export function outputFormat(message:string):VideoFormat|undefined {
  // The last explicit aspect is the destination in “adapt 16:9 to 9:16”.
  const ratio = [...message.matchAll(/\b(?:9\s*:\s*16|1\s*:\s*1|16\s*:\s*9|4\s*:\s*5|4\s*:\s*3|21\s*:\s*9)\b/g)].at(-1);
  const pixels = [...message.matchAll(/\b(\d{2,5})\s*(?:x|×|by)\s*(\d{2,5})(?:\s*px)?\b/gi)].at(-1);
  if (pixels && (!ratio || pixels.index > ratio.index)) {
    const size = {width:Number(pixels[1]), height:Number(pixels[2])};
    if (validFormat(size)) return size;
  }
  const fourK = /\b4k\b/i.test(message);
  switch (ratio?.[0].replace(/\s/g,'')) {
    case '9:16': return fourK ? 'portrait4k' : 'portrait';
    case '16:9': return fourK ? 'landscape4k' : 'landscape';
    case '1:1': return 'square';
    case '4:5': return 'feed';
    case '4:3': return 'classic';
    case '21:9': return 'wide';
  }
  // Shape, subject and camera descriptions often contain the same words.
  const names = [...message.matchAll(/\b(portrait|vertical|square|landscape|horizontal)\b/gi)];
  const format = names.findLast(match=>{
    const before = message.slice(0,match.index);
    const after = message.slice(before.length+match[0].length).trimEnd();
    return /^[-\s]+(?:video|animation|format|orientation|canvas|output|version|aspect|film|clip|launch|trailer)\b/i.test(after) ||
      (/(?:^|\b(?:in|to|for|it|format|output|deliver|render|export|use|canvas|orientation))\s*[:=]?\s*$/i.test(before) &&
       /^(?:$|[.!?,;]|\s+(?:for|with|and|using|at|without)\b)/i.test(after));
  })?.[0].toLowerCase();
  if (format==='portrait' || format==='vertical') return fourK ? 'portrait4k' : 'portrait';
  if (format==='square') return 'square';
  if (fourK) return 'landscape4k';
  if (format) return 'landscape';
}

export function motionPreferences(message:string):Partial<Pick<MotionBrief,'format'|'seconds'>> {
  const sequence = message.match(sequencePattern);
  const length = message.match(durationPattern);
  const duration = sequence ? parseNumber(sequence[1])*parseNumber(sequence[2]) : length && parseNumber(length[1]);
  const format = outputFormat(message);
  return {...(duration && {seconds:Math.min(60,Math.max(.1,duration))}), ...(format && {format})};
}

// Only prefill names in a clear brand position. A destination or generic
// description in “make a trailer for …” is not an approved end title.
export const brandPlaceholder = 'Your brand';
function motionBrand(message:string):string|undefined {
  const named = /\b(?:brand(?: name)?\s*(?:[:=]|is\b)|(?:app|product|brand|company)\s+(?:named|called))\s*/i.exec(message);
  const prefix = named ?? demoForBrand.exec(message) ?? /\b(?:launch(?: video| film| trailer)?|trailer|brand reveal|logo reveal|promo video)\s+for\s+/i.exec(message);
  if (!prefix) {
    const leading = /(?:^|\b(?:a|an|the)\s+)(\p{Lu}[\p{L}\d-]*(?: +\p{Lu}[\p{L}\d-]*){0,2}) +launch\b/u.exec(message);
    return leading && leading[1].length<=64 && !/^(A|The|New|Product|Brand|Video|App|Logo|Quick|Short|Make|Create|Design|My)$/i.test(leading[1])
      ? leading[1] : undefined;
  }
  const rest = message.slice(prefix.index+prefix[0].length).trimStart();
  const quoted = /^["“]([^"”\u0000-\u001f]{1,64})["”]/.exec(rest);
  if (quoted) return quoted[1].trim() || undefined;
  const name = rest.split(/[,.!?;:\n]|\s+(?:in|with|on|for|using|that|like|to|and (?:then|use|keep|make|match|add|show)|based on|from|at|without)\b/i,1)[0].trim();
  if (!name || name.length>64 || /[\u0000-\u001f]/.test(name)) return;
  if (!named && (!/^\p{Lu}/u.test(name) || /^(?:your|my|our|the|a|an|instagram|youtube|tiktok|reels|shorts|linkedin|social media)\b/i.test(name))) return;
  return name;
}

export function suggestedBrand(message:string,approved?:string):string {
  return motionBrand(message) ?? approved ?? (isLaunch(message) ? brandPlaceholder : 'Cue');
}

// Only suggest color measurements on a clear request. Matching a reference's
// style often means keeping the new brand's own colors. Stills stay opt-in.
function requestsPalette(message:string):boolean {
  // Normalize common ways of naming a palette or source, then look within
  // one direction at a time. "No captions, same colors" still asks for color.
  const text = message.toLowerCase().replace(/["“][^"”]*["”]|(?:^|\s)'[^']*'/g,' ').replace(/’/g,"'")
    .replace(/\bcolou?r(?:ing|s)?(?:\s+(?:palette|scheme))?\b/g,'palette')
    .replace(/\b(?:(?:test|attached|reference|source|example)\s+)?(?:video|film|clip)\b|\b(?:source|example)\b/g,'reference')
    .replace(/\breference's\b/g,'reference').replace(/\s+/g,' ')
    .replace(/\b(?:pacing|timing|motion|layout) and palette\b|\bpalette and (?:pacing|timing|motion|layout)\b/g,'palette');
  if (/[?:]\s*(?:absolutely )?(?:no|not)\b/.test(text)) return false;
  let requested = false;
  for (const phrase of text.split(/[,;.!?\n]|\bbut\b/)) {
    if (!phrase.includes('palette')) continue;
    if (/\b(?:no|not|never|avoid|skip|ignore|without|except|stop|refrain|rather than|instead of)\b|n't\b/.test(phrase)) return false;
    const fromSource = /\bpalette (?:used |the same |should )?(?:as|of|from|in|to|match) (?:in )?(?:(?:the|this|that|my) )?reference(?:$| (?:and|for|throughout)\b)/.test(phrase.trim());
    if (fromSource && /\b(?:same|use|copy|match|keep|follow)\b/.test(phrase)) requested = true;
    if (/\b(?:use|match|keep|copy|follow) (?:the |this |that )?(?:[\p{L}\d-]+ )?(?:reference|its) palette\b/u.test(phrase) ||
        /\bmatch (?:the )?palette$/.test(phrase.trim())) requested = true;
  }
  return requested;
}

export function suggestedMotionParts(message:string, current:readonly MotionPart[]=motionParts):MotionPart[] {
  const palette = requestsPalette(message);
  return motionParts.filter(part=>part==='palette' ? palette : current.includes(part));
}

export function defaultMotion(message:string,approved?:string):MotionBrief {
  const brand = suggestedBrand(message,approved);
  return {message,mode:'compose',format:'project',seconds:7,...motionPreferences(message),
    at:0,brand,copy:'',accent:'#ff623f',pictures:[],parts:suggestedMotionParts(message),stills:[]};
}

export {isLaunch};
export const isLaunchFilm = (brief:MotionBrief):boolean => brief.mode==='compose' && isLaunch(brief.message);
export const isMotionRequest = (text:string):boolean => isLaunch(text) ||
  /\b(?:animat(?:e|ed|ion)|motion graphics?|kinetic|logo|waveform|skyline|storyboard|route across|shot .{1,12}background)\b/i.test(text);

export function readMotionBrief(input:unknown):MotionBrief {
  const value = input as MotionBrief;
  const plain = (text:unknown,max:number):text is string => typeof text === 'string' && text.length <= max && !/[\u0000-\u001f]/.test(text);
  const frames = (items:number[], max:number):boolean => Array.isArray(items) && items.length <= max &&
    new Set(items).size === items.length && items.every(frame => Number.isSafeInteger(frame) && frame >= 0);
  if (!value || typeof value !== 'object' || Object.keys(value).some(key =>
    !['message','mode','format','seconds','at','brand','copy','brandNotes','accent','logo','pictures','parts','starts','referenceRevision','stills','target','word'].includes(key)) ||
    typeof value.message !== 'string' || !value.message.trim() || value.message.length > 8000 || value.message.includes('\0') ||
    !['compose','overlay','revise'].includes(value.mode) || (value.format!=='project' && !validFormat(value.format)) ||
    !Number.isFinite(value.seconds) || value.seconds < .1 || value.seconds > 60 || !Number.isSafeInteger(value.at) || value.at < 0 ||
    !plain(value.brand,64) || !value.brand.trim() || !plain(value.copy,120) || !plain(value.accent,7) || !/^#[a-f0-9]{6}$/i.test(value.accent) ||
    (value.brandNotes !== undefined && (typeof value.brandNotes!=='string' || value.brandNotes.length>2000 || value.brandNotes.includes('\0'))) ||
    (value.logo !== undefined && !isPictureSrc(value.logo)) || !Array.isArray(value.pictures) || value.pictures.length > 6 ||
    !value.pictures.every(isPictureSrc) || !Array.isArray(value.parts) || !value.parts.every(part=>motionParts.includes(part)) ||
    new Set(value.parts).size !== value.parts.length || !frames(value.stills,maxReferenceStills) ||
    (value.starts !== undefined && (!frames(value.starts,4096) || value.starts[0] !== 0 ||
      value.starts.some((frame,i,starts)=>i>0 && frame<=starts[i-1]))) ||
    (value.referenceRevision !== undefined && !plain(value.referenceRevision,256)) ||
    (value.word !== undefined && !plain(value.word,100)) ||
    (value.target !== undefined && (!value.target || !plain(value.target.scene,96) || !value.target.scene.trim() ||
      (value.target.layer !== undefined && (!plain(value.target.layer,96) || !value.target.layer.trim())) ||
      Object.keys(value.target).some(key=>key!=='scene' && key!=='layer')))) {
    throw new SceneError('Check the motion brief, duration, selection and brand assets.');
  }
  return value;
}

function normalizedWords(value:string):string {
  return ' '+value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()+' ';
}

// “Keep the timing and the motif” constrains the edit. The conjunction
// joins two things to preserve, without requesting a change to either one.
function requestedChanges(message:string):string {
  return message.split(/[;,!?]|\.(?=\s|$)|\b(?:and|but|then|while)\s+(?=(?:change|move|make|set|recolou?r|rotate|resize|turn|hide|show)\b)/i)
    .map(part=>part.replace(/\b(?:(?:and|but|while)\s+)?(?:keep(?:ing)?|preserv(?:e|ing)|leav(?:e|ing)|without (?:changing|touching)|(?:do not|don['’]t) (?:change|touch))\b.*/i,'').trim())
    .filter(Boolean).join('; ');
}

export const motionColors:Readonly<Record<string,string>> = {
  blue:'#2563eb',red:'#dc2626',orange:'#f97316',pink:'#ec4899',green:'#16a34a',teal:'#0d9488',yellow:'#facc15',
  white:'#ffffff',black:'#000000',cream:'#f7edd4',violet:'#6d28d9',purple:'#9333ea',navy:'#131f47',
};

export function backgroundRequest(message:string):'none'|'keep'|'only'|'mixed' {
  // “Make shot seven blue” means its backdrop. Keep requests that mention
  // any layer or a second operation on the normal selection path.
  const paint = /^(?:(?:can|could|would) you )?(?:please )?(?:make|turn|change|set) (.+?) (?:to )?(#[0-9a-f]{6}|[a-z]+)[.!?]?$/i.exec(message.trim());
  if (paint && wholeShotLabel(paint[1]) && (paint[2].startsWith('#') || Object.hasOwn(motionColors,paint[2].toLowerCase()))) return 'only';
  if (!/\b(?:background|backdrop)\b/i.test(message)) return 'none';
  if (/\b(?:keep(?:ing)?|preserv(?:e|ing)|leav(?:e|ing)|without (?:changing|touching)|do not (?:change|touch)|don['’]t (?:change|touch))\s+(?:(?:the|its|current|original)\s+)*(?:background|backdrop)\b|\b(?:background|backdrop)\s+(?:unchanged|untouched|intact|as is)\b/i.test(message)) return 'keep';
  const changes = requestedChanges(message);
  if (!/\b(?:background|backdrop)\b/i.test(changes)) return 'keep';
  if (/\bonly\b/i.test(changes)) return 'only';
  return /\b(?:and|also|then|plus)\b|;\s*(?:change|move|set|make|recolou?r|resize|rotate|turn|hide|show)\b/i.test(changes) ? 'mixed' : 'only';
}

// Match the visible strip. Array order is the stacking order and can change
// independently when a scene is moved on the timeline.
function requestedShot(edit:EditDoc,message:string):string|null|undefined {
  const scenes = sceneSpans(edit).sort((a,b)=>a.from-b.from).map(item=>item.scene);
  const changes = requestedChanges(message);
  const number = numberedShot(changes);
  if (number===null) return null;
  if (number!==undefined) return scenes[number-1]?.id ?? null;
  if (/\bmiddle (?:shot|scene)\b/i.test(changes)) return scenes.length%2===1 ? scenes[Math.floor(scenes.length/2)].id : null;
  // This also runs on each keystroke. "Final" alone can become "final keyframe".
  if (/\b(?:last|final)\s+(?:shot|scene|mark|logo|title|card)\b|\bthe ending\b|\bending\s*[.!?]?$/i.test(changes)) return scenes.at(-1)?.id;
  // The subject can have a different name in each shot. An instruction to
  // preserve every earlier shot identifies the final instance unambiguously.
  const preserve = message.match(/\b(?:keep|preserve|leave)\s+(?:the\s+)?first\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:shots|scenes)\b/i);
  if (preserve && parseNumber(preserve[1]) === scenes.length - 1 &&
      /\b(?:last|final)\s+(?!keyframes?\b|frames?\b)\w+/i.test(message)) return scenes.at(-1)?.id;
  const words = normalizedWords(changes);
  const named = scenes.filter(item=>words.includes(normalizedWords(item.name)));
  return named.length===1 ? named[0].id : undefined;
}

export function namedShot(edit:EditDoc,message:string):string|undefined {
  return requestedShot(edit,message) ?? undefined;
}

// A layer in "keep the logo unchanged" is not permission to edit it.
// "The disc of the sun" names the child, with its group supplying context.
function requestedLayers(scene:MotionScene, message:string):SceneLayer[] {
  const words = normalizedWords(requestedChanges(message));
  const matches = allLayers(scene.layers).filter(item=>[item.name,item.id].some(value=>value && value.length>1 &&
    words.includes(normalizedWords(value))));
  return matches.filter(item=>item.type!=='group' || !allLayers(item.layers).some(child=>matches.includes(child)));
}

type MotionSelection = {scene:MotionScene; layer?:SceneLayer; requested:SceneLayer[]};

export function motionSelection(edit:EditDoc, message:string, selected?:MotionTarget):MotionSelection|undefined {
  const scenes = edit.scenes ?? [];
  const named = requestedShot(edit,message);
  if (named===null) throw new SceneError('Choose a unique shot that exists in the timeline.');
  if (selected && named && selected.scene!==named) throw new SceneError('The named shot differs from the selection. Select that shot and try again.');
  const scene = scenes.find(item=>item.id===(named??selected?.scene)) ?? (!selected && scenes.length===1 ? scenes[0] : undefined);
  if (!scene && selected) throw new SceneError('Choose a shot in the timeline.');
  if (!scene) return;
  const index = sceneSpans(edit).sort((a,b)=>a.from-b.from).findIndex(shot=>shot.scene.id===scene.id);
  if (preservesShot(message,index)) throw new SceneError('This message asks to keep that shot. Choose another shot or clarify the change.');
  const background = backgroundRequest(message);
  const requested = background==='only' ? [] : requestedLayers(scene,message);
  if (selected?.layer !== undefined) {
    if (background==='only' || background==='mixed') throw new SceneError('Select the whole shot to change its background.');
    const layer = allLayers(scene.layers).find(item=>item.id===selected.layer);
    if (!layer) throw new SceneError('Choose a layer in this shot.');
    if (!requested.length) return {scene,layer,requested};
    if (requested.length===1 && allLayers([layer]).includes(requested[0])) return {scene,layer:requested[0],requested};
    if (requested.includes(layer) && layer.name && requested.every(item=>item.name===layer.name)) return {scene,layer,requested};
    throw new SceneError('The named layer differs from the selection. Select that layer and try again.');
  }
  if (requested.length>1 && new Set(requested.map(item=>normalizedWords(item.name??item.id))).size!==requested.length) {
    throw new SceneError('More than one layer has this name. Select the layer to change.');
  }
  const layer = requested.length===1 && background!=='mixed' ? requested[0] : undefined;
  return {scene,layer,requested};
}

export function resolveTarget(edit:EditDoc, message:string, selected?:MotionTarget):MotionTarget|undefined {
  const result = motionSelection(edit,message,selected);
  if (result) return {scene:result.scene.id,...(result.layer && {layer:result.layer.id})};
}

// Only local word timing is used. The agent receives the resulting frame and never the transcript.
export function speechFrame(edit:EditDoc, speech:Record<string,SpokenWord[]>, phrase:string):number|undefined {
  const normalize = (word:string) => word.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
  const words = phrase.trim().split(/\s+/).map(normalize).filter(Boolean);
  if (!words.length) return;
  for (const {clip,from,len} of clipSpans(edit)) {
    const source = speech[clip.src]?.filter(word => word.from >= clip.in && word.to <= clip.out) ?? [];
    const hit = source.find((_,i)=>words.every((word,j)=>source[i+j] && normalize(source[i+j].text)===word));
    if (hit) return from + Math.min(len-1, Math.round((hit.from-clip.in) * edit.fps / clipSpeed(clip)));
  }
}

export function motionSize(edit:EditDoc, brief:MotionBrief):Pick<EditDoc,'width'|'height'> {
  if (edit.clips.length || edit.scenes?.length || brief.format === 'project') return {width:edit.width,height:edit.height};
  const {width,height} = videoSize(brief.format);
  // A ratio alone preserves an existing resolution. Explicit pixels and 4K override it.
  if (typeof brief.format==='string' && !brief.format.endsWith('4k') && edit.width*height===edit.height*width) {
    return {width:edit.width,height:edit.height};
  }
  return {width,height};
}
