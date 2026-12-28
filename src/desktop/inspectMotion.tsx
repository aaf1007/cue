import React from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {SceneFrame} from '../../remotion/Scene.tsx';
import {SceneError} from '../../shared/scene.ts';
import {allLayers} from '../../shared/motionTimeline.ts';
import {reviewMotion, type MeasuredLayer, type MotionReview, type MotionTargets} from '../../shared/motionReview.ts';
import type {EditDoc} from '../../shared/types.ts';

function waitFor<T>(promise: Promise<T>, signal: AbortSignal, milliseconds: number): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      done();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      done();
      reject(new SceneError('Timed out checking motion frames.'));
    }, milliseconds);
    signal.addEventListener('abort', abort, {once: true});
    promise.then(result => {done(); resolve(result);}, error => {done(); reject(error);});
  });
}

function clippedByMask(group: SVGGElement): boolean {
  const text = group.querySelector('text');
  const matrix = text?.getScreenCTM();
  if (!text || !matrix) return false;
  const {x, y, width, height} = text.getBBox();
  let current: SVGGraphicsElement | null = group;
  while (current) {
    const mask = current.querySelector<SVGPathElement>(':scope > defs > clipPath > path');
    const transform = current.getScreenCTM();
    if (mask && transform) {
      const toMask = transform.inverse().multiply(matrix);
      for (const dx of [0, width]) for (const dy of [0, height]) {
        if (!mask.isPointInFill(new DOMPoint(x + dx, y + dy).matrixTransform(toMask))) return true;
      }
    }
    current = current.parentElement instanceof SVGGraphicsElement ? current.parentElement : null;
  }
  return false;
}

function bounds(group: SVGGElement, canvas: DOMRect, kind: string): MeasuredLayer {
  const rect = group.getBoundingClientRect();
  const x = (rect.x + rect.width / 2 - canvas.x) / canvas.width;
  const y = (rect.y + rect.height / 2 - canvas.y) / canvas.height;
  const parent = group.parentElement;
  const matrix = parent instanceof SVGGraphicsElement ? parent.getScreenCTM()?.inverse() : null;
  const origin = group.getScreenCTM();
  const image = group.querySelector('img');
  const visible = rect.width > 0 && rect.height > 0 && !group.closest('[opacity="0"]');
  const beyond = rect.left < canvas.left - 1 || rect.top < canvas.top - 1 ||
    rect.right > canvas.right + 1 || rect.bottom > canvas.bottom + 1;
  return {
    id: group.dataset.motionLayer!, x, y, width: visible ? rect.width / canvas.width : 0,
    height: visible ? rect.height / canvas.height : 0,
    missing: kind === 'image' && (!image || !image.complete || !image.naturalWidth),
    clipped: kind === 'text' && visible && (beyond || clippedByMask(group)),
    axes: matrix && origin ? {
      xx: matrix.a * canvas.width, xy: matrix.c * canvas.height,
      yx: matrix.b * canvas.width, yy: matrix.d * canvas.height,
      originX: (origin.e - canvas.x) / canvas.width, originY: (origin.f - canvas.y) / canvas.height,
    } : undefined,
  };
}

// Mount only the graphics in a private, noninteractive viewport at export size.
// Measuring them never seeks the player's camera footage or plays its audio.
export async function inspectMotion({edit, urls, targets, signal}: {
  edit: EditDoc; urls: Record<string, string>; targets: MotionTargets; signal: AbortSignal;
}): Promise<MotionReview> {
  signal.throwIfAborted();
  const viewport = document.createElement('div');
  viewport.setAttribute('aria-hidden', 'true');
  viewport.inert = true;
  Object.assign(viewport.style, {
    position: 'fixed', left: 0, top: 0, width: edit.width + 'px', height: edit.height + 'px',
    pointerEvents: 'none', opacity: 0, contain: 'strict', overflow: 'hidden',
  });
  document.body.append(viewport);
  let error: unknown;
  const root = createRoot(viewport, {onUncaughtError: cause => {error = cause;}});
  let count = 0;
  try {
    await waitFor(document.fonts.ready, signal, 5000);
    return await reviewMotion({edit, targets, signal, async measure({scene, local}) {
      // Yield periodically so a cancel click can interrupt even a graphics-only edit.
      if (++count % 8 === 0) await waitFor(new Promise(resolve => setTimeout(resolve, 0)), signal, 1000);
      flushSync(() => root.render(<SceneFrame scene={scene} urls={urls} frame={local} />));
      if (error) throw error;
      const svg = viewport.querySelector<SVGSVGElement>('svg[data-motion-scene]');
      if (svg?.dataset.motionScene !== scene.id) throw new SceneError(`Could not inspect “${scene.name}”.`);
      const images = [...svg.querySelectorAll('img')];
      if (images.length) {
        await waitFor(Promise.allSettled(images.map(image => image.decode())), signal, 5000);
      }
      const canvas = svg.getBoundingClientRect();
      if (!(canvas.width && canvas.height)) throw new SceneError('The motion preview has no visible area.');
      const types = new Map(allLayers(scene.layers).map(layer => [layer.id, layer.type]));
      return [...svg.querySelectorAll<SVGGElement>('g[data-motion-layer]')].map(group =>
        bounds(group, canvas, types.get(group.dataset.motionLayer!)!));
    }});
  } finally {
    root.unmount();
    viewport.remove();
  }
}
