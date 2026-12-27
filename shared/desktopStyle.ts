import {defaultMatch} from './referenceMatch.ts';
import {measuredLine, validPattern, type ReferencePattern} from './referencePattern.ts';
import {visualRhythm} from './visualRhythm.ts';
import {captionWay} from './captions.ts';
import {validateMotionDesign, type MotionDesign} from './motionDesign.ts';
import {bindMotion} from './originalMotion.ts';
import {motionPlan} from './texts.ts';
import {
  FONT_NAMES, LOOK_TYPES, STYLE_NAMES, TEXT_MOTIONS,
  type Clip, type EditDoc, type FontName, type LookType, type StyleName, type TextItem, type TextMotion,
} from './types.ts';

export const PACING = ['Relaxed', 'Balanced', 'Fast'] as const;
export type DesktopStyle = {
  id: string;
  title: string;
  version: number;
  style: StyleName;
  font: FontName;
  color: string;
  highlight: string;
  scale: number;
  y: number;
  enter: TextMotion;
  grade: LookType | null;
  pacing: typeof PACING[number];
  instructions: string;
  design?: MotionDesign;
  pattern?: ReferencePattern;
};

export type DrawingTarget = {
  captionId: string;
  first: number;
  count: number;
  timing?: MotionDesign['timing']; // optional clock for this instance only
};
export class StyleError extends Error {}

const defaults = {version: 1, color: '#ffffff'};
export const STARTER_STYLES: DesktopStyle[] = [
  {...defaults, id: 'bold', title: 'Bold', style: 'bold', font: 'Montserrat', highlight: '#ffdc59',
    scale: 1.1, y: .56, enter: 'pop', pacing: 'Fast', grade: null,
    instructions: 'Lead with action. Use short lines and leave a beat after the final word.'},
  {...defaults, id: 'clean', title: 'Clean', style: 'clean', font: 'Inter', highlight: '#ffffff',
    scale: .88, y: .52, enter: 'none', pacing: 'Balanced', grade: null,
    instructions: 'Use simple cuts and short captions. Leave space around the subject.'},
  {...defaults, id: 'serif', title: 'Serif', style: 'serif', font: 'Instrument Serif', highlight: '#fff3d6',
    scale: 1.1, y: .5, enter: 'fade', pacing: 'Relaxed', grade: 'film',
    instructions: 'Let each landscape fill the frame. Keep the opening wide and hold the last shot.'},
  {...defaults, id: 'typewriter', title: 'Typewriter', style: 'typewriter', font: 'Special Elite', highlight: '#ffbe82',
    scale: .83, y: .55, enter: 'type', pacing: 'Balanced', grade: 'film',
    instructions: 'Use the footage like a journal. Keep natural sound between entries.'},
  {...defaults, id: 'pixel', title: 'Pixel', style: 'pixel', font: 'Silkscreen', highlight: '#bdf879',
    scale: .9, y: .55, enter: 'words', pacing: 'Fast', grade: 'cool',
    instructions: 'Cut on movement and use a one-word caption for each step.'},
  {...defaults, id: 'handwritten', title: 'Handwritten', style: 'handwritten', font: 'Caveat', highlight: '#ffdd69',
    scale: 1.11, y: .5, enter: 'rise', pacing: 'Relaxed', grade: 'warm',
    instructions: 'Keep the candid moments. Leave a little room before and after each line.'},
];

export const isStarter = (id: string): boolean => STYLE_NAMES.some(name => name === id);
const fields = new Set([...Object.keys(STARTER_STYLES[0]), 'design', 'pattern']);
const hex = (value: unknown): boolean => typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value);
const unsafe = /[\p{Cc}<>\\]|(?:^|\s)(?:~?\/|\.{1,2}\/)|(?:https?|file|data|javascript):|(?:raw|pictures|mezz|proxies|sounds|thumbs|mattes)\//iu;

export function validateDesktopStyle(value: unknown): asserts value is DesktopStyle {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).some(key => !fields.has(key))) throw new StyleError('Unsupported style data.');
  const s = value as DesktopStyle;
  if (typeof s.id !== 'string' || !(isStarter(s.id) || /^s-[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(s.id)) ||
    !Number.isSafeInteger(s.version) || s.version < 1 || !STYLE_NAMES.includes(s.style) ||
    (isStarter(s.id) && (s.style !== s.id || s.version !== 1))) throw new StyleError('Invalid style identity or version.');
  if (typeof s.title !== 'string' || !s.title.trim() || s.title.length > 64 || unsafe.test(s.title))
    throw new StyleError('Give your style a name of up to 64 characters without paths or links.');
  if (typeof s.instructions !== 'string' || s.instructions.length > 2000 || unsafe.test(s.instructions.replace(/[\r\n\t]/g, ' ')))
    throw new StyleError('Keep instructions under 2,001 characters and omit paths and links.');
  if (!FONT_NAMES.includes(s.font) || !hex(s.color) || !hex(s.highlight) || !TEXT_MOTIONS.includes(s.enter) ||
    !Number.isFinite(s.scale) || s.scale < .65 || s.scale > 1.45 || !Number.isFinite(s.y) || s.y < .15 || s.y > .85)
    throw new StyleError('Unsupported caption settings.');
  if (!PACING.includes(s.pacing) || (s.grade !== null && !LOOK_TYPES.includes(s.grade)))
    throw new StyleError('Unsupported grade or pacing.');
  if ('pattern' in s && (!s.pattern || !validPattern(s.pattern))) throw new StyleError('Invalid reference measurements.');
  if ('design' in s) validateMotionDesign(s.design);
}

export function withCaptionDrawing(style: DesktopStyle, caption: TextItem): DesktopStyle {
  if (caption.kind !== 'caption' || !caption.originalMotion || caption.hidden) throw new StyleError('Choose a visible caption with a drawing.');
  const {design} = caption.originalMotion;
  validateMotionDesign(design);
  return {...style, design: structuredClone(design)};
}

// Each edit carries the complete revision. Reopening it never consults the gallery.
export function pinDesktopStyle(edit: EditDoc, style: DesktopStyle): EditDoc {
  validateDesktopStyle(style);
  return {...edit, style: style.style, preset: structuredClone(style)};
}

export function styleGuidance(edit: EditDoc): string {
  const s = edit.preset;
  if (!s) return '';
  validateDesktopStyle(s);
  return [`Preferred pacing: ${s.pacing}.`, s.instructions.trim()].filter(Boolean).join('\n');
}

function captionSettings({font, color, highlight, scale, y, enter}: DesktopStyle) {
  return {font, color, highlight, scale, y, enter};
}

function gradeClip(clip: Clip, grade: DesktopStyle['grade']): Clip {
  if (grade) return {...clip, effects: {...clip.effects, look: {type: grade}}};
  if (!clip.effects?.look) return clip;
  const {look, ...rest} = clip.effects;
  const {effects, ...shot} = clip;
  return Object.keys(rest).length ? {...shot, effects: rest} : shot;
}

export function styleNewText(item: TextItem, preset?: DesktopStyle, edit?: EditDoc): TextItem {
  if (!preset || item.kind !== 'caption' || (preset.pattern?.choices && !preset.pattern.choices.parts.includes('text'))) return item;
  if (preset.pattern) {
    if (!preset.pattern.caption || !edit) return item;
    return {...measuredLine(edit, 'caption', preset.pattern.caption), ...item};
  }
  return {...captionSettings(preset), ...item};
}

export function styleNewClip(clip: Clip, preset?: DesktopStyle): Clip {
  if (!preset?.grade || clip.effects?.look || (preset.pattern?.choices && !preset.pattern.choices.parts.includes('shots'))) return clip;
  return gradeClip(clip, preset.grade);
}

// withAutoCaptions carries the first line's position and colours across a rerun.
// Keep its animation and size too, except for the one-word mode's enlarged type.
export function styleAutoCaptions(previous: EditDoc, next: EditDoc): EditDoc {
  if (!previous.preset) return next;
  const first = previous.texts.find(item => item.auto);
  if (!first) return styleNewItems(previous, next);
  const scale = first.scale === 1.5 && captionWay(previous) === 'single' ? previous.preset.scale : first.scale;
  const settings = {...(first.enter && {enter: first.enter}), ...(scale !== undefined && {scale})};
  return {...next, texts: next.texts.map(item => item.auto ? {...settings, ...item} : item)};
}

// Only call for creation. Splits, copies and restored versions can also introduce new ids.
export function styleNewItems(previous: EditDoc, next: EditDoc): EditDoc {
  const s = next.preset;
  if (!s || previous.preset?.id !== s.id || previous.preset.version !== s.version) return next;
  validateDesktopStyle(s);
  const existingText = new Set(previous.texts.map(item => item.id));
  const existingShots = new Set(previous.clips.map(shot => shot.id));
  let changed = false;
  const texts = next.texts.map(item => {
    if (existingText.has(item.id)) return item;
    const styled = styleNewText(item, s, next);
    changed ||= styled !== item;
    return styled;
  });
  const clips = next.clips.map(clip => {
    if (existingShots.has(clip.id)) return clip;
    const styled = styleNewClip(clip, s);
    changed ||= styled !== clip;
    return styled;
  });
  return changed ? {...next, texts, clips} : next;
}

export function applyDesktopStyle(edit: EditDoc, style: DesktopStyle, target?: DrawingTarget): EditDoc {
  const pinned = pinDesktopStyle(edit, style);
  const {design,pattern} = style;
  const {parts} = pattern?.choices ?? defaultMatch;
  if (pattern) pinned.style = edit.style;
  if (design && (!target || edit.texts.filter(t => t.id === target.captionId && t.kind === 'caption' && !t.hidden).length !== 1))
    throw new StyleError('Select a visible caption and choose replacement words for the drawing.');
  const texts = edit.texts.map(item => {
    if (item.kind !== 'caption' || !parts.includes('text')) return item;
    const updated = pattern ? pattern.caption && !item.hidden ? {...item,...measuredLine(edit,'caption',pattern.caption)} : {...item}
      : {...item, ...captionSettings(style)};
    if (design && target && item.id === target.captionId && !item.hidden) {
      const {first, count, timing} = target;
      const instance = timing ? {...design, timing} : design;
      updated.originalMotion = bindMotion(item, instance, {first, count, fps: edit.fps});
    }
    return updated;
  });
  const result = {...pinned, clips: pattern ? edit.clips : edit.clips.map(clip => gradeClip(clip, style.grade)), texts};
  if (pattern) {
    const {shots,title} = pattern;
    if (parts.includes('rhythm')) {
      result.clips = visualRhythm(result, shots.map(shot => shot.frames), {
        referenceFps:pattern.fps, punch:true, overlays:false, media:[],
      });
    }
    const index = (at:number) => Math.round(at * (shots.length - 1) / Math.max(1,result.clips.length - 1));
    result.clips = result.clips.map((clip,i) => {
      const {effects,transition} = shots[index(i)];
      const look = parts.includes('shots') && (style.grade ? {type:style.grade} : effects?.look);
      const move = parts.includes('motion') && effects?.move;
      return {...clip, ...((look || move) && {effects:{...clip.effects,...(look && {look}),...(move && {move})}}),
        ...(parts.includes('transitions') && i > 0 && index(i) !== index(i-1) && transition && {transition})};
    });
    if (title && parts.includes('titles')) result.texts = result.texts.map(item => item.kind !== 'title' || item.hidden ? item :
      {...item,...measuredLine(edit,'title',title)});
  }
  if (design && target) {
    const {issues, drawings} = motionPlan(result);
    const problem = issues.find(issue => !issue.repairable || issue.textId === target.captionId);
    if (problem) throw new StyleError(problem.msg);
    if (![...drawings.keys()].some(item => item.id === target.captionId))
      throw new StyleError('Adjust the timing to fit the selected caption.');
  }
  return result;
}
