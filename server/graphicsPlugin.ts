import {sampleArtwork, type EngineInput} from '../shared/engineReview.ts';
import {defaultMotion} from '../shared/motionBrief.ts';
import {emptyEdit} from '../shared/types.ts';
import type {EngineManifest} from '../shared/skillLibrary.ts';
import {createHash} from 'node:crypto';
import {SceneError, type MotionScene} from '../shared/scene.ts';
import {approved, mapLayers} from './motionDirector.ts';
import type {FilmInput, FilmShot} from './motionFilm.ts';
import {compileScene, runGraphicsWorker} from './sceneCompiler.ts';

export type GraphicsEngine = EngineManifest & {source: string};

export function readEngine(value: unknown): GraphicsEngine {
  const engine = value as GraphicsEngine;
  if (!engine || typeof engine !== 'object' || Object.keys(engine).some(key =>
    !['api','id','version','operation','permissions','source'].includes(key)) ||
    engine.api !== 1 || engine.operation !== 'render-shot' ||
    typeof engine.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(engine.id) ||
    typeof engine.version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(engine.version) ||
    !Array.isArray(engine.permissions) || engine.permissions.length > 2 ||
    !engine.permissions.every(permission => permission === 'brand' || permission === 'pictures') ||
    new Set(engine.permissions).size !== engine.permissions.length ||
    typeof engine.source !== 'string' || !engine.source.trim() || Buffer.byteLength(engine.source) > 128 * 1024) {
    throw new SceneError('Incompatible graphics engine. Use the version 1 render-shot API with supported permissions.');
  }
  return engine;
}

export function describeEngine(engine: GraphicsEngine): EngineManifest & {digest: string} {
  const {source, ...manifest} = readEngine(engine);
  const digest = createHash('sha256').update(JSON.stringify([manifest,source])).digest('hex');
  return {...manifest, digest};
}

type RenderOptions = {
  engine: GraphicsEngine; film: FilmInput; shot: FilmShot; count: number; seed: number; signal: AbortSignal;
};

// Review and execution derive exactly the same scene. This path has no
// project ID, library path, provider request or client-supplied assets.
export function sampleShot(engine:GraphicsEngine):Omit<RenderOptions,'signal'> {
  const brief = {...defaultMotion('Sample'),brand:'Cue',copy:'First take',accent:'#286df8',
    logo:sampleArtwork.logo,pictures:[sampleArtwork.image1]};
  const shot = {id:'sample',index:0,start:0,from:0,frames:60,width:640,height:360};
  return {engine,film:{brief,edit:emptyEdit()},shot,count:1,seed:1};
}

export function engineInput({engine, film, shot, count, seed}: Omit<RenderOptions,'signal'>): EngineInput {
  const {permissions} = readEngine(engine);
  const {frames, width = 1920, height = 1080, index} = shot;
  const {brand, copy, accent} = film.brief;
  const assets = permissions.includes('pictures') ? approved(film) : new Map<string,string>();
  // Construct the guest input from scratch. Even with both permissions, no
  // paths, prompts, source pixels, masks or reference frames leave the host.
  return {
    width, height, frames, fps:film.edit.fps, shot:index+1, count, seed,
    ...(permissions.includes('brand') && {brand,copy,accent}),
    ...(permissions.includes('pictures') && {pictures:[...assets.keys()]}),
  };
}

export class UnsupportedShot extends SceneError {}

export async function renderEngineShot(options: RenderOptions): Promise<MotionScene> {
  const {engine,film,shot,signal} = options;
  signal.throwIfAborted();
  const input = engineInput(options);
  const {width,height,frames,seed} = input;
  const {id,from,clip} = shot;
  const assets = input.pictures ? approved(film) : new Map<string,string>();
  const raw = await runGraphicsWorker('engine', JSON.stringify({source:engine.source,input}), {signal});
  let result: Record<string, unknown>;
  try {
    result = JSON.parse(raw);
  } catch {
    throw new SceneError('The graphics engine returned unreadable artwork.');
  }
  if (result?.unsupported===true && Object.keys(result).length===1) {
    throw new UnsupportedShot('This engine does not support the requested shot.');
  }
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
      Object.keys(result).some(key => !['name','background','layers'].includes(key))) {
    throw new SceneError('An engine can return only a name, background and editable layers.');
  }
  const {name = engine.id, background} = result;
  if ((film.brief.mode === 'overlay' || clip) && background !== undefined && background !== 'transparent' && background !== 'none') {
    throw new SceneError('Leave the background transparent on an overlay.');
  }
  const layers = mapLayers(result.layers,assets);
  return compileScene({version:1,id,name,from,frames,width,height,seed,...(clip && {clip}),
    ...(background !== undefined && {background}),layers}, {signal,assets:[...assets.values()]});
}
