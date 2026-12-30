import {backgroundRequest, isLaunchFilm, motionSelection, type MotionProposal} from '../shared/motionBrief.ts';
import {hasLocks} from '../shared/motionTimeline.ts';
import {SceneError, validateScene, type MotionScene, type ShotRendering} from '../shared/scene.ts';
import type {SkillRef} from '../shared/skillRouting.ts';
import {describeEngine, engineInput, renderEngineShot, UnsupportedShot, type GraphicsEngine} from './graphicsPlugin.ts';
import {assembleFilm, filmShots, localFilm, NoLocalArtwork, replaceScene, type FilmInput, type FilmShot} from './motionFilm.ts';
import {keepArtwork, missingContent} from './shotFit.ts';

type Run = {
  engine: GraphicsEngine;
  skill: SkillRef;
  seed: number;
  mode?: ShotRendering['mode'];
  signal: AbortSignal;
  confirm: () => Promise<void>;
};

function revisionTarget(film: FilmInput, skill: SkillRef, digest: string): {shot: FilmShot; count: number} {
  const {edit,brief} = film;
  const selected = motionSelection(edit,brief.message,brief.target);
  if (!selected || selected.layer || selected.requested.length || backgroundRequest(brief.message) !== 'none') {
    throw new SceneError('Select a whole shot to regenerate. Use the layer or background controls for smaller changes.');
  }
  const {scene} = selected;
  if (hasLocks(scene)) throw new SceneError('The selected shot or one of its layers is locked.');
  // Only the schedule indices are reused. The caller must review the current
  // kit and permissions again. Saved project data never selects code to run.
  const recipe = scene.source && JSON.parse(scene.source)?.engine;
  if (!recipe || recipe.digest !== digest || recipe.skill !== skill.id || recipe.pin !== skill.version ||
      !Number.isInteger(recipe.count) || recipe.count < 1 || recipe.count > 128 ||
      !Number.isInteger(recipe.index) || recipe.index < 0 || recipe.index >= recipe.count) {
    throw new SceneError('Regeneration needs the original skill and engine version. This shot is still editable locally.');
  }
  const {id,from,frames,clip,height,width} = scene;
  return {shot:{id,from,frames,clip,height,width,index:recipe.index,start:from},count:recipe.count};
}

function schedule(film: FilmInput, skill: SkillRef, digest: string, mode?:ShotRendering['mode']) {
  const revision = film.brief.mode === 'revise' ? revisionTarget(film,skill,digest) : undefined;
  const shots = revision ? [revision.shot] : filmShots(film);
  const count = revision?.count ?? shots.length;
  const native=new Map<string,MotionScene>();
  const keep=new Map<number,string>();
  if (mode && !revision) {
    try {
      for (const scene of localFilm(film).after.scenes ?? []) native.set(scene.id,scene);
    } catch (error) {
      if (!(error instanceof NoLocalArtwork)) throw error;
    }
    for (const shot of shots) {
      const reason=keepArtwork({film,shot,count,mode,native:native.get(shot.id)});
      if (reason) keep.set(shot.index,reason);
    }
  }
  return {revision,shots,count,native,keep};
}

export function reviewEngineFilm(film: FilmInput, {engine,skill,seed,mode}: Omit<Run,'signal'|'confirm'>) {
  const manifest = describeEngine(engine);
  const {shots,count,keep} = schedule(film,skill,manifest.digest,mode);
  const inputs = shots.filter(shot=>!keep.has(shot.index)).map(shot=>engineInput({engine,film,shot,count,seed}));
  return {engine:manifest,skill,inputs,output:'editable-layers',mode,
    cue:Array.from(keep,([index,reason])=>({shot:index+1,reason}))};
}

export async function renderEngineFilm(film: FilmInput, run: Run): Promise<MotionProposal> {
  const {engine,skill,seed,confirm} = run;
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new SceneError('Choose a valid engine seed.');
  const signal = AbortSignal.any([run.signal,AbortSignal.timeout(45_000)]);
  signal.throwIfAborted();
  const {digest,id,version,permissions} = describeEngine(engine);
  const {revision,shots,count,native,keep} = schedule(film,skill,digest,run.mode);
  const pin={id,version,digest,skill:skill.id,pin:skill.version};
  const scenes: MotionScene[] = [];
  let bytes = 0;
  for (const shot of shots) {
    signal.throwIfAborted();
    await confirm();
    const original=native.get(shot.id);
    const position={index:shot.index,count,mode:run.mode ?? 'prefer',launch:isLaunchFilm(film.brief)};
    let scene:MotionScene|undefined;
    if (!keep.has(shot.index)) {
      try {
        scene = await renderEngineShot({engine,film,shot,count,seed,signal});
      } catch (error) {
        if (!(error instanceof UnsupportedShot) || !original) throw error;
        keep.set(shot.index,'unsupported by '+id);
      }
    }
    if (original) {
      const missing=scene && missingContent(film,original,scene);
      if (missing) keep.set(shot.index,missing);
      if (keep.has(shot.index)) {
        scenes.push({...original,rendering:{...position,by:'cue'}});
        continue;
      }
    }
    if (!scene) throw new SceneError('No compatible artwork for this shot.');
    const {brand,copy,accent,logo,pictures} = film.brief;
    const recipe = {...pin,index:shot.index,count,seed,
      ...(permissions.includes('brand') && {brand,copy,accent}),
      ...(permissions.includes('pictures') && {logo,pictures})};
    const source = JSON.stringify({...JSON.parse(scene.source!),engine:recipe});
    const saved = validateScene({...scene,source,rendering:{...position,by:pin}});
    bytes += Buffer.byteLength(JSON.stringify(saved));
    if (bytes > 3_500_000) throw new SceneError('Engine output is too large to save. Choose a shorter sequence.');
    scenes.push(saved);
  }
  await confirm();
  signal.throwIfAborted();
  const engineLabel = id+' '+version;
  if (revision) return replaceScene(film.edit,scenes[0],['Regenerated '+scenes[0].name+' with '+engineLabel]);
  const used=new Map(scenes.map((scene,i)=>[i,scene] as const).filter(([i])=>!keep.has(i)));
  const result = assembleFilm(film,shots,scenes,[],used);
  result.origins?.forEach((origin,index)=>{
    if (origin.kind==='fallback' && keep.has(index)) origin.kind='local';
  });
  if (used.size) result.changes.unshift('Rendered with '+engineLabel);
  for (const [index,reason] of keep) result.changes.push('Shot '+(index+1)+' · Cue · '+reason);
  return result;
}
