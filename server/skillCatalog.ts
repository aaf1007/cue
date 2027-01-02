import {defaultMotion} from '../shared/motionBrief.ts';
import {catalogSource, findStarter, releases, type Starter, type StarterId} from '../shared/skillCatalog.ts';
import {emptyEdit} from '../shared/types.ts';
import {renderEngineShot, type GraphicsEngine, type TimingEngine} from './graphicsPlugin.ts';
import {contentPin, readGuidance, type SkillBundle} from './skillImport.ts';
import {manifest, SkillImportError} from './skillImportSource.ts';

const instructions: Record<StarterId,string> = {
  'day-in-the-life':`Ask which moments matter and what changed by the end. Work only with the approved recordings.
Open with a specific action from the strongest moment, saving its resolution. Return to the start and keep the rest chronological.
Let a sound, movement or repeated shape connect each change of place. Cut waiting time before cutting a reaction.
Use short captions for genuine changes in time or place. Do not invent timestamps or dialogue.
Check the crop for faces, keep captions away from app controls and finish by resolving the opening action.`,
  'one-take-tutorial':`Identify the outcome and the hardest step. Ask for a missing prerequisite when needed.
Start on the completed result, then show the controls in the order the viewer must use them.
Remove repeated attempts and loading pauses. Keep the pointer approach, actual click and resulting state together.
Use one plain verb per callout. Leave a beat to read each label. Do not cover the control the viewer needs.
End on the visible saved result. Check the instructions once through with audio muted.`,
  'chapter-labels':`Ask for the chapter order and a short label for each part. Match chapter boundaries to changes in the demonstration.
Use one transparent overlay shot per chapter. Keep the labels concise and the action visible.
For the optional Chapter Stamp engine, put labels of up to 22 characters in the approved copy field in shot order, separated by | characters.
It uses the brand or a chapter number when a label is missing. Check every number, word and contrast before accepting.
With guidance alone, use native text and shapes, keeping the number and title separately editable.`,
  'pacing-check':`Ask what the viewer needs to see or read before the next cut. Preserve locked moments and narration order.
Look for shots shorter than a third of a second, holds of four seconds or more and runs of three equal shot lengths.
Treat these as questions. A quick insert may land on a beat and a long hold may show an important change.
Point to a specific shot and explain the tradeoff before suggesting a trim. Do not claim the local analyzer ran in chat.`,
};

function pacing(id:string):TimingEngine {
  return {api:1,id,version:'1.0.0',operation:'analyze-timing',permissions:['shot-lengths'],
    source:`({fps,frames}) => frames.flatMap((length,i) => {
      const shot = i+1;
      if (length*3 < fps) return [{shot,flag:'brief'}];
      if (length >= fps*4) return [{shot,flag:'long'}];
      if (frames[i-1] === length && frames[i-2] === length && frames[i-3] !== length) return [{shot,flag:'repeated'}];
      return [];
    })`};
}

function stamp(id: string): GraphicsEngine {
  return {api:1,id,version:'1.0.0',operation:'render-shot',permissions:['brand'],
    source:`({width, height, shot, copy, brand, accent}) => {
      const title = (copy || '').split('|')[shot-1]?.trim() || (brand || '').trim() || 'Chapter ' + shot;
      const label = title.replace(/\\s+/g,' ');
      if (Array.from(label).length > 22) return {unsupported:true};
      const unit = Math.min(width, height) / 360;
      const size = Math.min(17, 156 / Math.max(1, Array.from(label).length));
      const x = width * .08, y = height * .14;
      return {name:'Chapter ' + shot, layers:[
        {type:'rect',id:'plate',x:x+123*unit,y,width:246*unit,height:46*unit,rx:8*unit,fill:'#142039'},
        {type:'rect',id:'chip',x:x+24*unit,y,width:36*unit,height:32*unit,rx:5*unit,fill:'#ffffff'},
        {type:'text',id:'number',x:x+24*unit,y,text:String(shot).padStart(2,'0'),size:14*unit,weight:700,fill:'#142039'},
        {type:'text',id:'title',x:x+141*unit,y,text:label,size:size*unit,weight:650,fill:'#ffffff'},
        {type:'rect',id:'accent',x:x+122*unit,y:y+22*unit,width:224*unit,height:3*unit,fill:accent || '#ff7840'}
      ]};
    }`};
}

// Only the shipped names resolve. No folder, URL, edit or media is accepted here.
function resolve(body: unknown, fields: string[]): Starter {
  const starter = findStarter((body as {id?:unknown} | null)?.id);
  if (!starter || !body || Object.keys(body).some(field => !fields.includes(field))) {
    throw new SkillImportError('Choose a skill from the Cue catalog.');
  }
  return starter;
}

export function catalogProblem(skill:SkillBundle):string|undefined {
  if (!skill.source.startsWith('Cue catalog · ')) return;
  const starter = findStarter(skill.id);
  const release = starter && skill.source === catalogSource(starter.id)
    && releases[starter.id].find(entry=>entry.pin===skill.version);
  if (!release) return 'This version is no longer in Cue’s catalog.';
  if (release.withdrawn) return 'Cue withdrew this version. '+release.withdrawn;
  // Keeping only guidance removes the runtime, but preserves the package
  // pin for later reinstalls. Verify those bytes separately.
  const {version,engineUnavailable,...contents}=skill;
  const expected = !skill.runtime && release.guidesOnly || version;
  if (contentPin(contents)!==expected) return 'This catalog copy changed after review.';
}

export async function catalogSkill(body: unknown): Promise<SkillBundle> {
  const starter = resolve(body,['id']);
  const {id,name,description} = starter;
  const source = manifest(catalogSource(id));
  source.add('SKILL.md',async () => ['---','name: ' + name,'description: ' + description,'---',instructions[id]].join('\n'));
  if ('engine' in starter) source.add('cue-engine.json',async () => JSON.stringify(stamp(starter.engine)));
  if ('analyzer' in starter) source.add('cue-engine.json',async () => JSON.stringify(pacing(starter.analyzer)));
  const skill = await readGuidance(source);
  const problem = catalogProblem(skill);
  if (problem) throw new SkillImportError(problem);
  const operation='engine' in starter ? 'render-shot' : 'analyzer' in starter ? 'analyze-timing' : undefined;
  if (skill.id !== id || skill.version!==releases[id][0].pin ||
      skill.runtime?.operation !== operation || skill.omitted.length > (skill.runtime ? 1 : 0)) {
    throw new SkillImportError('This starter is incompatible with this version of Cue.');
  }
  return skill;
}

export async function sampleChapter(body: unknown, signal: AbortSignal) {
  const starter = resolve(body,['id','index']);
  const {index} = body as {index:number};
  if (!('engine' in starter) || !Number.isInteger(index) || index < 0 || index >= starter.steps.length) {
    throw new SkillImportError('Choose a sample chapter.');
  }
  const {runtime} = await catalogSkill({id:starter.id});
  if (runtime?.operation!=='render-shot') throw new SkillImportError('This engine is unavailable.');
  const brief = {...defaultMotion(starter.brief), copy:starter.steps.map(([title]) => title).join('|'), accent:'#ff8746'};
  const shot = {index, id:'sample', start:0, from:0, frames:1, width:640, height:360};
  const scene = await renderEngineShot({engine:runtime, film:{edit:emptyEdit(), brief}, shot,
    count:starter.steps.length, seed:1, signal});
  return scene;
}
