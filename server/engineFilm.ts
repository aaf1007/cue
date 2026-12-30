import type {EngineReview} from '../shared/engineReview.ts';
import {isLaunchFilm, type MotionProposal} from '../shared/motionBrief.ts';
import {revisionTarget} from './shotRenderer.ts';
import {SceneError, validateScene, type MotionScene, type ShotRendering} from '../shared/scene.ts';
import type {SkillRef} from '../shared/skillRouting.ts';
import {describeEngine, engineInput, renderEngineShot, UnsupportedShot, type GraphicsEngine} from './graphicsPlugin.ts';
import {assembleFilm, customSketch, filmShots, localFilm, NoLocalArtwork, reframe, replaceScene, type FilmInput, type FilmShot} from './motionFilm.ts';
import {keepArtwork, missingContent} from './shotFit.ts';

type Run = {
  engine: GraphicsEngine;
  skill: SkillRef;
  seed: number;
  mode?: ShotRendering['mode'];
  override?: boolean;
  baseline?:Pick<MotionProposal,'after'|'origins'|'warnings'>;
  signal: AbortSignal;
  confirm: () => Promise<void>;
};

function schedule(film:FilmInput, engine:EngineReview['engine'], {skill,mode,override,baseline}:Pick<Run,'skill'|'mode'|'override'|'baseline'>) {
  const revision = film.brief.mode === 'revise' ? revisionTarget(film,{...skill,engine},override) : undefined;
  const slots = revision ? [revision.shot] : filmShots(film);
  const planned=baseline?.after.scenes?.slice(film.edit.scenes?.length ?? 0);
  const shots=planned ? planned.map(({id,from,frames,width,height,clip},index)=>{
    const slot=slots[index] ?? slots[0];
    return {id,from,frames,width,height,...(clip && {clip}),index,reference:slot.reference,start:slot.start+from-slot.from};
  }) : slots;
  const count = revision?.rendering.count ?? shots.length;
  const native=new Map<string,MotionScene>();
  const keep=new Map<number,string>();
  if (mode && !revision) {
    try {
      for (const scene of planned ?? localFilm(film).after.scenes ?? []) native.set(scene.id,scene);
    } catch (error) {
      if (!(error instanceof NoLocalArtwork)) throw error;
    }
    for (const shot of shots) {
      const authored=baseline?.origins?.[shot.index]?.kind==='planned';
      const reason=keepArtwork({film,shot,count,mode,native:native.get(shot.id)}) ??
        (mode==='auto' && authored ? 'custom artwork' : undefined);
      if (reason) keep.set(shot.index,reason);
    }
  }
  return {revision,shots,count,native,keep};
}

export function reviewEngineFilm(film: FilmInput, {engine,skill,seed,mode,override,baseline}: Omit<Run,'signal'|'confirm'>):Omit<EngineReview,'token'> {
  const manifest = describeEngine(engine);
  const {shots,count,keep} = schedule(film,manifest,{skill,mode,override,baseline});
  const inputs = shots.filter(shot=>!keep.has(shot.index)).map(shot=>engineInput({engine,film,shot,count,seed}));
  return {engine:manifest,skill,inputs,output:'editable-layers',mode,...(override && {override}),
    cue:Array.from(keep,([index,reason])=>({shot:index+1,reason}))};
}

export async function renderEngineFilm(film: FilmInput, run: Run): Promise<MotionProposal> {
  const {engine,skill,seed,confirm} = run;
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new SceneError('Choose a valid engine seed.');
  const signal = AbortSignal.any([run.signal,AbortSignal.timeout(45_000)]);
  signal.throwIfAborted();
  const manifest = describeEngine(engine);
  const {digest,id,version,permissions} = manifest;
  const {revision,shots,count,native,keep} = schedule(film,manifest,run);
  // Graphics-only timelines have no clip id to identify their overlays.
  const drawing:FilmInput=revision?.rendering.overlay ? {...film,brief:{...film.brief,mode:'overlay'}} : film;
  const pin={id,version,digest,skill:skill.id,pin:skill.version};
  const {brand,copy,accent,logo,pictures}=film.brief;
  const kit={
    ...(permissions.includes('brand') && {brand,copy,accent}),
    ...(permissions.includes('pictures') && {...(logo && {logo}),pictures}),
  };
  const scenes: MotionScene[] = [];
  const warnings:string[]=[];
  const launch=isLaunchFilm(film.brief);
  const sketch=!launch && customSketch(film.brief.message);
  let bytes = 0;
  for (const shot of shots) {
    signal.throwIfAborted();
    await confirm();
    let original=native.get(shot.id);
    const position=revision?.rendering ?? {index:shot.index,count,mode:run.mode ?? 'prefer',launch,
      ...(sketch && {sketch}),...(film.brief.mode==='overlay' && {overlay:true})};
    const context={...position,candidate:pin,seed,kit,...(revision && run.override &&
      {automatic:revision.rendering.automatic ?? revision.rendering.by})};
    let scene:MotionScene|undefined;
    if (!keep.has(shot.index)) {
      try {
        scene = await renderEngineShot({engine,film:drawing,shot,count,seed,signal});
      } catch (error) {
        if (!(error instanceof UnsupportedShot) || !run.mode || revision) throw error;
        if (!original) {
          original=reframe(film,shot);
          warnings.push('Shot '+(shot.index+1)+' uses a moving mark because '+id+' declined the requested artwork.');
        }
        keep.set(shot.index,'unsupported by '+id);
      }
    }
    if (original) {
      const missing=scene && missingContent(film,original,scene);
      if (missing) keep.set(shot.index,missing);
      if (keep.has(shot.index)) {
        scenes.push({...original,rendering:{...context,by:'cue'}});
        continue;
      }
    }
    if (!scene) throw new SceneError('No compatible artwork for this shot.');
    const recipe = {...pin,index:shot.index,count,seed,...kit};
    const source = JSON.stringify({...JSON.parse(scene.source!),engine:recipe});
    const saved = validateScene({...scene,source,rendering:{...context,by:pin,...(run.override && {preference:pin})}});
    bytes += Buffer.byteLength(JSON.stringify(saved));
    if (bytes > 3_500_000) throw new SceneError('Engine output is too large to save. Choose a shorter sequence.');
    scenes.push(saved);
  }
  await confirm();
  signal.throwIfAborted();
  const engineLabel = id+' '+version;
  if (revision) return replaceScene(film.edit,scenes[0],['Regenerated '+scenes[0].name+' with '+engineLabel]);
  const used=new Map(scenes.map((scene,i)=>[i,scene] as const).filter(([i])=>!keep.has(i)));
  const result = assembleFilm(film,shots,scenes,warnings,used);
  result.warnings=[...new Set([...run.baseline?.warnings ?? [],...result.warnings])];
  result.origins?.forEach((origin,index)=>{
    if (origin.kind==='fallback' && keep.has(index)) origin.kind=run.baseline?.origins?.[index]?.kind ?? 'local';
  });
  if (used.size) result.changes.unshift('Rendered with '+engineLabel);
  for (const [index,reason] of keep) result.changes.push('Shot '+(index+1)+' · Cue · '+reason);
  return result;
}
