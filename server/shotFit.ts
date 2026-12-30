import {isLaunchFilm} from '../shared/motionBrief.ts';
import {sceneAssets, type MotionScene, type SceneLayer, type ShotRendering} from '../shared/scene.ts';
import {customSketch, type FilmInput, type FilmShot} from './motionFilm.ts';

// Version 1 engines receive a kit and a schedule, never camera tracks,
// reference pictures or the user's full brief. Retain those decisions in Cue.
export function keepArtwork({film,shot,count,mode,native}:{
  film:FilmInput; shot:FilmShot; count:number; mode:ShotRendering['mode']; native?:MotionScene;
}):string|undefined {
  if (!native) return;
  const {brief}=film;
  if (brief.mode==='overlay' || shot.clip) return 'transparent overlay';
  if (mode==='prefer') return;
  if (isLaunchFilm(brief) && shot.index===count-1) return 'brand closing card';
  const ref=shot.reference;
  if (brief.parts.includes('palette') && ref?.palette.length) return 'reference colors';
  if (brief.parts.includes('movement') && (ref?.camera?.poses.length || ref?.subjects.some(s=>s.track?.poses.length))) {
    return 'reference motion';
  }
  if (brief.parts.includes('layout') && ref?.subjects.some(s=>s.confidence>=.45)) return 'reference framing';
  if (native.source || !isLaunchFilm(brief) && customSketch(brief.message)) return 'custom artwork';
}

function textOf(layers:SceneLayer[]):string {
  return layers.map(layer=>layer.hidden ? '' : layer.type==='text' ? layer.text :
    layer.type==='group' ? textOf(layer.layers) : '').join(' ');
}

export function missingContent({brief}:FilmInput,native:MotionScene,engine:MotionScene):string|undefined {
  const used=new Set(sceneAssets(engine,{visibleOnly:true}));
  if (sceneAssets(native,{visibleOnly:true}).some(src=>!used.has(src))) return 'preserve selected pictures';
  const before=textOf(native.layers);
  const after=textOf(engine.layers);
  if ([brief.brand,brief.copy].some(text=>text && before.includes(text) && !after.includes(text))) {
    return 'preserve approved copy';
  }
}
