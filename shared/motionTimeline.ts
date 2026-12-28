import {SceneError, sceneAssets, validateScene, type MotionScene, type SceneLayer} from './scene.ts';
import {spanMap} from './timing.ts';
import {timelineFrames, type EditDoc} from './types.ts';

export type ScheduledScene = {scene:MotionScene; from:number; len:number};

export function sceneSpans(edit:EditDoc):ScheduledScene[] {
  if (!edit.scenes?.length) return [];
  const spans = spanMap(edit);
  const end = timelineFrames(edit);
  return edit.scenes.flatMap(scene => {
    const anchor = scene.clip ? spans.get(scene.clip) : undefined;
    if (scene.clip && (!anchor || scene.from >= anchor.len)) return [];
    const from = (anchor?.from ?? 0) + scene.from;
    const len = Math.min(scene.frames,end - from);
    return len > 0 ? [{scene,from,len}] : [];
  });
}

export function scenePictures(edit:EditDoc, options?:{visibleOnly?:boolean}):string[] {
  return [...new Set(sceneSpans(edit).flatMap(({scene}) => sceneAssets(scene,options)))];
}

export function allLayers(layers:SceneLayer[]):SceneLayer[] {
  return layers.flatMap(layer => layer.type === 'group' ? [layer,...allLayers(layer.layers)] : [layer]);
}

export function validateTimeline(edit:EditDoc):void {
  const {scenes} = edit;
  if (scenes === undefined) return;
  if (!Array.isArray(scenes) || scenes.length > 256) throw new SceneError('Use at most 256 motion scenes.');
  const ids = new Set<string>();
  const clips = new Set(edit.clips.map(clip => clip.id));
  for (const value of scenes) {
    const scene = validateScene(value);
    if (ids.has(scene.id)) throw new SceneError('Each motion scene needs its own ID.');
    ids.add(scene.id);
    if (scene.clip && !clips.has(scene.clip)) throw new SceneError('The clip for “' + scene.name + '” is missing.');
    if (!scene.clip && scene.from + scene.frames > Math.max(edit.fps * 3600, 108000)) {
      throw new SceneError('Place standalone motion within the first hour.');
    }
  }
  if (!scenes.length) return;
  // Reserve space for the rest of the edit and its formatted JSON in the save request.
  if (new TextEncoder().encode(JSON.stringify(scenes, null, 2)).length > 3_500_000) {
    throw new SceneError('This animation is too large to save. Use fewer layers or keyframes.');
  }
  const events = sceneSpans(edit).flatMap(({scene,from,len}) => {
    const count = allLayers(scene.layers).length;
    return [{frame:from,count},{frame:from+len,count:-count}];
  });
  let visible = 0;
  for (const {count} of events.sort((a,b) => a.frame - b.frame || a.count - b.count)) {
    visible += count;
    if (visible > 512) throw new SceneError('More than 512 layers overlap on one frame.');
  }
}

export function hasLocks(scene:MotionScene):boolean {
  return !!scene.locked || allLayers(scene.layers).some(layer => layer.locked);
}

// Moving or hiding a parent also moves or hides every protected descendant.
function protectedLayers(layers:SceneLayer[]):unknown[] {
  return layers.map(layer => {
    if (layer.locked) return layer;
    if (layer.type !== 'group') return null;
    const nested = protectedLayers(layer.layers);
    return nested.some(Boolean) ? {...layer,layers:nested} : null;
  });
}

export function requireLocks(before:EditDoc, after:EditDoc):void {
  const locked = before.scenes?.filter(hasLocks);
  if (!locked?.length) return;
  // A scene may move with its clip. Trimming the clip can hide it without changing the saved scene.
  const durations = (edit:EditDoc) => new Map(sceneSpans(edit).map(({scene,len}) => [scene.id,len]));
  const previous = durations(before);
  const proposed = durations(after);
  for (const scene of locked) {
    const next = after.scenes?.find(item => item.id === scene.id);
    const protectedView = (value:MotionScene) => value.locked ? value :
      {from:value.from,frames:value.frames,clip:value.clip,width:value.width,height:value.height,layers:protectedLayers(value.layers)};
    if (!next || previous.get(scene.id) !== proposed.get(scene.id) ||
        JSON.stringify(protectedView(scene)) !== JSON.stringify(protectedView(next))) {
      throw new SceneError('Unlock “' + scene.name + '” or its protected layers before changing them.');
    }
  }
}

export function updateLayer(layers:SceneLayer[], id:string, update:(layer:SceneLayer)=>SceneLayer):SceneLayer[] {
  return layers.map(layer => {
    if (layer.id === id) return update(layer);
    return layer.type === 'group' ? {...layer, layers:updateLayer(layer.layers,id,update)} : layer;
  });
}
