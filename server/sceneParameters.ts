import {isDeepStrictEqual as same, types} from 'node:util';
import {isPictureSrc} from '../shared/cards.ts';
import {hasLocks} from '../shared/motionTimeline.ts';
import {SceneError, sceneAssets, validateScene, type MotionScene, type SceneKey, type SceneLayer} from '../shared/scene.ts';
import {compileScene} from './sceneCompiler.ts';

function parameters(current: Record<string, number>, changes: unknown): Record<string, number> {
  if (!changes || typeof changes !== 'object' || types.isProxy(changes) || Object.getPrototypeOf(changes) !== Object.prototype) {
    throw new SceneError('Choose controls from this scene.');
  }
  const params = {...current};
  for (const key of Reflect.ownKeys(changes)) {
    const entry = Object.getOwnPropertyDescriptor(changes, key)!;
    if (typeof key !== 'string' || !Object.hasOwn(current, key) || !entry.enumerable || !Number.isFinite(entry.value)) {
      throw new SceneError('Use a number for each control on this scene.');
    }
    params[key] = entry.value;
  }
  return params;
}

function conflict(id: string, field: string): never {
  throw new SceneError(`Rebuilding would overwrite your edit to “${id}” (${field}). Keep the current controls or undo that edit first.`);
}

// The saved program describes the last generated values. Keep differences from
// that baseline unless the requested controls also change the same property.
function mergeFields<T extends object>(id: string, original: T, live: T, proposed: T, retimed = original): T {
  const result = {...proposed};
  const names = new Set([...Object.keys(original), ...Object.keys(live)] as (keyof T & string)[]);
  for (const key of names) {
    if (key === 'layers' || key === 'keys' || key === 'samples' || same(original[key], live[key])) continue;
    if (!same(retimed[key], proposed[key]) && !same(live[key], proposed[key])) conflict(id, key);
    if (Object.hasOwn(live, key)) result[key] = live[key];
    else delete result[key];
  }
  return result;
}

function mergeKeys(id: string, original: SceneKey[], live: SceneKey[], proposed: SceneKey[]): SceneKey[] {
  if (same(original, live)) return proposed;
  if (same(original, proposed)) return live;
  // Formulas may move a key in time. The compiler always preserves source order.
  if (same(original.map(key => key.at), live.map(key => key.at))) {
    return original.map((key, i) => mergeFields(id, key, live[i], proposed[i]));
  }
  // A key added, deleted or moved in the inspector has no persistent ID.
  // Only unchanged times can be matched unambiguously after that edit.
  const current = new Map(live.map(key => [key.at, key]));
  for (const [index, key] of original.entries()) {
    const next = proposed[index];
    if (same(key, next)) continue;
    const saved = current.get(key.at);
    if (!saved || key.at !== next.at) conflict(id, 'keyframe timing');
    current.set(key.at, mergeFields(id, key, saved, next));
  }
  return [...current.values()];
}

function mergeLayers(original: SceneLayer[], live: SceneLayer[], proposed: SceneLayer[], retimed: SceneLayer[]): SceneLayer[] {
  const previous = new Map(original.map((layer, index) => [layer.id, {layer, timed: retimed[index]}]));
  const current = new Map(live.map(layer => [layer.id, layer]));
  const next = new Map(proposed.map(layer => [layer.id, layer]));
  if (original.length !== live.length) throw new SceneError('The layers no longer match the saved program.');
  for (const layer of live) {
    const prior = previous.get(layer.id)?.layer;
    if (!prior || prior.type !== layer.type) conflict(layer.id, 'layer identity');
    if (!next.has(layer.id) && !same(layer, prior)) conflict(layer.id, 'removing this copy');
  }
  // Preserve the user's stacking order. If the program also changes the
  // number of copies, there is no safe way to infer their new stacking order.
  const reordered = !same([...previous.keys()], [...current.keys()]);
  if (reordered && !same([...previous.keys()], [...next.keys()])) conflict(live[0].id, 'stacking order');
  return [...(reordered ? current : next).keys()].map(id => {
    const updated = next.get(id)!;
    const prior = previous.get(id);
    if (!prior) return updated;
    const {layer: base, timed} = prior;
    const saved = current.get(id)!;
    if (updated.type !== base.type) conflict(id, 'layer identity');
    const merged = mergeFields(id, base, saved, updated, timed);
    if (merged.type === 'group') {
      if (base.type !== 'group' || saved.type !== 'group' || updated.type !== 'group' || timed.type !== 'group') {
        conflict(id, 'group membership');
      }
      merged.layers = mergeLayers(base.layers, saved.layers, updated.layers, timed.layers);
    }
    const keys = mergeKeys(id, base.keys ?? [], saved.keys ?? [], updated.keys ?? []);
    if (keys.length) merged.keys = keys;
    else delete merged.keys;
    const samples = mergeFields(id, base.samples ?? {}, saved.samples ?? {}, updated.samples ?? {}, timed.samples ?? {});
    if (Object.keys(samples).length) merged.samples = samples;
    else delete merged.samples;
    return merged;
  });
}

// Replaying a saved program can refer to a picture since replaced in the
// editor. The compiler only sees opaque strings. Check the merged result
// separately so a new repeat can never bring an old picture back on screen.
function programPictures(layers: unknown, depth = 1): string[] {
  if (!Array.isArray(layers) || depth > 6) return [];
  return layers.flatMap(layer => {
    if (layer?.type === 'group') return programPictures(layer.layers, depth + 1);
    return layer?.type === 'image' && isPictureSrc(layer.src) ? [layer.src] : [];
  });
}

export async function changeParameters(scene: MotionScene, params: unknown, signal: AbortSignal): Promise<MotionScene> {
  signal.throwIfAborted();
  validateScene(scene);
  if (hasLocks(scene) || !scene.source || !scene.params || !Object.keys(scene.params).length) {
    throw new SceneError('Select an unlocked procedural scene with controls.');
  }
  const changes = parameters(scene.params, params);
  const program = JSON.parse(scene.source);
  if (!same(program.params, scene.params)) throw new SceneError('The controls no longer match the saved program.');
  // Keep the undo snapshot independent of the new editable keys and curves.
  const {source, layers, ...settings} = structuredClone(scene);
  const approved = new Set(sceneAssets(scene));
  const options = {signal, assets: [...approved, ...programPictures(program.layers)]};
  const original = await compileScene(source, options);
  // A duration edit stretches existing samples in normalized time. Compare
  // against the regenerated curve at the new duration to distinguish a real
  // parameter conflict from a change in sampling density.
  const retimed = settings.frames === original.frames ? original : await compileScene({...program, frames: settings.frames}, options);
  const proposed = await compileScene({...settings, params: changes, layers: program.layers}, options);
  const merged = validateScene({...proposed, layers: mergeLayers(original.layers, layers, proposed.layers, retimed.layers)});
  if (hasLocks(merged)) throw new SceneError('This program would add locked layers.');
  if (sceneAssets(merged).some(asset => !approved.has(asset))) throw new SceneError('Rebuilding would restore a picture no longer in this scene.');
  return merged;
}
