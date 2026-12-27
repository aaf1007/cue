import React, {useId, useMemo, useState} from 'react';
import {getRemotionEnvironment, Img, useCurrentFrame} from 'remotion';
import {cueMark} from '../shared/cueMark.ts';
import {SceneError, scenePose, validateScene, type MotionScene, type SceneLayer} from '../shared/scene.ts';
import type {FontName} from '../shared/types.ts';
import {withFont} from './styles.ts';

type Props = {scene: MotionScene; urls: Record<string, string>};
type Picture = Extract<SceneLayer, {type: 'image'}>;

function ScenePicture({layer, url, scene, composition}: {layer: Picture; url?: string; scene: string; composition: boolean}) {
  const [broken, setBroken] = useState<string>();
  const rendering = getRemotionEnvironment().isRendering;
  if (!url || url === broken) {
    if (rendering) throw new SceneError(`Scene "${scene}" needs the project picture "${layer.src}".`);
    return <text textAnchor="middle" fill="#ffbc83" fontSize={24}>Missing picture</text>;
  }
  // Img coordinates decoding with Remotion's frame clock. The inspection
  // viewport has its own explicit decode step and no composition context.
  const Image = composition ? Img : 'img';
  return <foreignObject x={-layer.width / 2} y={-layer.height / 2} width={layer.width} height={layer.height}>
    <Image src={url} decoding="sync" onError={rendering ? undefined : () => setBroken(url)}
      style={{display: 'block', width: '100%', height: '100%', objectFit: 'contain'}} />
  </foreignObject>;
}

export function SceneFrame({scene, urls, frame, composition = false}: Props & {frame: number; composition?: boolean}) {
  const {width = 1920, height = 1080, background, frames, layers} = useMemo(() => validateScene(scene), [scene]);
  const namespace = useId().replace(/[^a-z0-9_-]/gi, '');
  const progress = frame / Math.max(1, frames - 1);

  function shape(layer: SceneLayer): React.ReactNode {
    switch (layer.type) {
      case 'circle': return <circle r={layer.r} pathLength={1} />;
      case 'rect': return <rect x={-layer.width / 2} y={-layer.height / 2}
        width={layer.width} height={layer.height} rx={layer.rx} pathLength={1} />;
      case 'path': return <path d={layer.d} pathLength={1} />;
      case 'logo': return <path d={cueMark} transform={`scale(${layer.size / 28}) translate(-14 -14)`} pathLength={1} />;
      case 'image': return <ScenePicture layer={layer} scene={scene.id} composition={composition}
        url={Object.hasOwn(urls, layer.src) ? urls[layer.src] : undefined} />;
      case 'text': return <text textAnchor="middle" dominantBaseline="central" fontSize={layer.size}
        style={withFont({fontWeight: layer.weight ?? 600, letterSpacing: layer.spacing, whiteSpace: 'pre'}, (layer.font ?? 'Inter') as FontName)}>
        {layer.text}
      </text>;
      case 'group': return layer.layers.map(draw);
    }
  }

  function draw(layer: SceneLayer): React.ReactNode {
    if (layer.hidden) return null;
    const pose = scenePose(layer, progress);
    const transform = `translate(${pose.x} ${pose.y}) rotate(${pose.rotate}) scale(${pose.scale * pose.scaleX} ${pose.scale * pose.scaleY})`;
    const mask = `mask-${namespace}-${layer.id}`;
    return <g key={layer.id} data-motion-layer={layer.id} transform={transform} opacity={pose.opacity}
      fill={layer.fill ?? (layer.stroke ? 'none' : undefined)} stroke={pose.draw === 0 ? 'none' : layer.stroke}
      strokeWidth={layer.strokeWidth} strokeDasharray={pose.draw < 1 ? `${pose.draw} 1` : undefined}
      clipPath={layer.mask ? `url(#${mask})` : undefined}>
      {layer.mask && <defs><clipPath id={mask}><path d={layer.mask} /></clipPath></defs>}
      {shape(layer)}
    </g>;
  }

  return <svg data-motion-scene={scene.id} viewBox={`0 0 ${width} ${height}`} width="100%" height="100%"
    fill="#fff" strokeLinecap="round" strokeLinejoin="round" style={{display: 'block', pointerEvents: 'none',
      backgroundColor: background === 'none' ? undefined : background}}>
    {layers.map(draw)}
  </svg>;
}

export function Scene(props: Props) {
  return <SceneFrame {...props} frame={useCurrentFrame()} composition />;
}
