import {backgroundRequest, motionSelection, type MotionProposal} from '../shared/motionBrief.ts';
import {hasLocks} from '../shared/motionTimeline.ts';
import {SceneError, validateScene, type MotionScene} from '../shared/scene.ts';
import type {SkillRef} from '../shared/skillRouting.ts';
import {describeEngine, engineInput, renderEngineShot, type GraphicsEngine} from './graphicsPlugin.ts';
import {assembleFilm, filmShots, replaceScene, type FilmInput, type FilmShot} from './motionFilm.ts';

type Run = {
  engine: GraphicsEngine;
  skill: SkillRef;
  seed: number;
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

function schedule(film: FilmInput, skill: SkillRef, digest: string) {
  const revision = film.brief.mode === 'revise' ? revisionTarget(film,skill,digest) : undefined;
  const shots = revision ? [revision.shot] : filmShots(film);
  const count = revision?.count ?? shots.length;
  return {revision,shots,count};
}

export function reviewEngineFilm(film: FilmInput, {engine,skill,seed}: Omit<Run,'signal'|'confirm'>) {
  const manifest = describeEngine(engine);
  const {shots,count} = schedule(film,skill,manifest.digest);
  const inputs = shots.map(shot=>engineInput({engine,film,shot,count,seed}));
  return {engine:manifest,skill,inputs,output:'editable-layers'};
}

export async function renderEngineFilm(film: FilmInput, run: Run): Promise<MotionProposal> {
  const {engine,skill,seed,confirm} = run;
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new SceneError('Choose a valid engine seed.');
  const signal = AbortSignal.any([run.signal,AbortSignal.timeout(45_000)]);
  signal.throwIfAborted();
  const {digest,id,version,permissions} = describeEngine(engine);
  const {revision,shots,count} = schedule(film,skill,digest);
  const scenes: MotionScene[] = [];
  let bytes = 0;
  for (const shot of shots) {
    signal.throwIfAborted();
    await confirm();
    const scene = await renderEngineShot({engine,film,shot,count,seed,signal});
    const {brand,copy,accent,logo,pictures} = film.brief;
    const recipe = {id,version,digest,skill:skill.id,pin:skill.version,index:shot.index,count,seed,
      ...(permissions.includes('brand') && {brand,copy,accent}),
      ...(permissions.includes('pictures') && {logo,pictures})};
    const source = JSON.stringify({...JSON.parse(scene.source!),engine:recipe});
    const saved = validateScene({...scene,source});
    bytes += Buffer.byteLength(JSON.stringify(saved));
    if (bytes > 3_500_000) throw new SceneError('Engine output is too large to save. Choose a shorter sequence.');
    scenes.push(saved);
  }
  await confirm();
  signal.throwIfAborted();
  const engineLabel = id+' '+version;
  if (revision) return replaceScene(film.edit,scenes[0],['Regenerated '+scenes[0].name+' with '+engineLabel]);
  const result = assembleFilm(film,shots,scenes,[],new Map(scenes.map((scene,i)=>[i,scene])));
  result.changes.unshift('Rendered with '+engineLabel);
  return result;
}
