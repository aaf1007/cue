// The selected clip's blur boxes over the Player: drag one to move it, a corner to resize it. Drawn only while
// paused with the playhead on that clip, and only the boxes that are on at that frame. Sizes are screen px
// divided by the Player's scale, as in TextOverlay. The panel's x, y, w and h do the same by keyboard.
import React, {useCallback, useLayoutEffect, useRef, useState} from 'react';
import {AbsoluteFill, useCurrentFrame, useCurrentScale} from 'remotion';
import {effectLook} from '../../remotion/effectLook.ts';
import {clipSpans} from '../../shared/timing.ts';
import type {Box as Mask, EditDoc} from '../../shared/types.ts';
import {dragMask, grabAreas, maskArea, masksAt, replaceMask, type ActiveMask, type MaskHandle} from '../maskGeometry.ts';
import {canon, releaseFocus} from '../util.ts';
import {OUTLINE, useCanvasUI, type Box} from './canvasUI.ts';
import {measureTexts} from './TextOverlay.tsx';

const HANDLE = 7; // screen px
const HIT_IN = 10; // screen px: how far a corner's grab area reaches into the box
const HIT_OUT = 14; // screen px: and out of it
const GRAB_MIN = 28; // screen px: a smaller box is grabbed as if it were this big, with its corners around it
const RIM = 6; // screen px: along its edge a box can be grabbed even under a text
const CORNERS = ['nw', 'ne', 'sw', 'se'] as const;
const CURSORS: Record<MaskHandle, string> = {move: 'move', nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize'};

type Drag = {
  pointer: number;
  x: number; // where it was pressed, in screen px
  y: number;
  index: number;
  handle: MaskHandle;
  start: Mask;
  last: Mask; // as this drag last wrote it
  group: string;
  moved: boolean;
};

const ClipMasks: React.FC<{edit: EditDoc; clipId: string; frame: number; scale: number; masks: ActiveMask[]; moved?: string}> = ({edit, clipId, frame, scale, masks, moved}) => {
  const {update, endGroup, onGesture} = useCanvasUI();
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [held, setHeld] = useState<MaskHandle | null>(null);
  const [texts, setTexts] = useState<Box[]>([]);
  const px = (n: number): number => n / scale; // screen px in composition units

  // Where the texts are at this frame: a press on one is the text's (TextOverlay, underneath).
  useLayoutEffect(() => {
    const measure = (): void => setTexts(root.current ? [...measureTexts(root.current, edit).values()] : []);
    measure();
    document.fonts.addEventListener('loadingdone', measure);
    return () => document.fonts.removeEventListener('loadingdone', measure);
  }, [edit, frame]);

  const finish = useCallback((): void => {
    const ended = drag.current;
    if (!ended) return;
    drag.current = null;
    setHeld(null);
    if (!ended.moved) return;
    endGroup();
    onGesture(false);
  }, [endGroup, onGesture]);
  // A seek, a play, another selection or another project ends a drag still held.
  useLayoutEffect(() => finish, [finish, clipId, frame]);

  const begin = (e: React.PointerEvent, {index, box}: ActiveMask, handle: MaskHandle): void => {
    if (e.button !== 0 || e.ctrlKey || !e.isPrimary) return; // ctrl-click is the Mac's right click
    e.preventDefault();
    releaseFocus();
    finish();
    // The root keeps the pointer: the pressed element may go as the boxes and the areas around texts change.
    root.current?.setPointerCapture(e.pointerId);
    drag.current = {pointer: e.pointerId, x: e.clientX, y: e.clientY, index, handle, start: box, last: box, group: `canvas:${clipId}:blur${index}:${Date.now()}`, moved: false};
    setHeld(handle);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 3) return; // a click, not a drag
    const {width, height} = e.currentTarget.getBoundingClientRect();
    if (!width || !height) return;
    if (!d.moved) {
      d.moved = true;
      onGesture(true);
    }
    const next = dragMask(d.start, d.handle, dx / width, dy / height);
    if (canon(next) === canon(d.last)) return;
    update((doc) => {
      const changed = replaceMask(doc, clipId, d.index, d.last, next);
      if (changed === doc) finish(); // the box was removed or changed meanwhile: let go of it
      else d.last = next;
      return changed;
    }, {group: d.group});
  };

  const onPointerEnd = (e: React.PointerEvent): void => {
    if (e.pointerId === drag.current?.pointer) finish();
  };

  const grabStyle = (area: Box, handle: MaskHandle): React.CSSProperties => ({
    position: 'absolute', left: area.x, top: area.y, width: area.width, height: area.height, cursor: CURSORS[handle], pointerEvents: 'auto', touchAction: 'none',
  });

  return (
    <AbsoluteFill
      ref={root}
      data-mask-overlay=""
      aria-hidden="true"
      style={{pointerEvents: 'none', userSelect: 'none', cursor: held ? CURSORS[held] : undefined, transform: moved}}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onLostPointerCapture={(e) => {
        if (e.target === e.currentTarget) onPointerEnd(e);
      }}
    >
      {masks.map((mask) => {
        const area = maskArea(mask.box, edit.width, edit.height);
        const grab = maskArea(mask.box, edit.width, edit.height, px(GRAB_MIN));
        return (
          <React.Fragment key={mask.index}>
            {/* Just outside the box, with a dark line around it, so it shows on any footage and hides none of the blur. */}
            <div data-mask={mask.index} style={{position: 'absolute', left: area.x, top: area.y, width: area.width, height: area.height, boxShadow: `0 0 0 ${px(1)}px ${OUTLINE}, 0 0 0 ${px(2)}px rgba(0, 0, 0, 0.5)`}} />
            {grabAreas(grab, texts, px(RIM)).map((part, i) => (
              <div key={i} data-mask-move={mask.index} title={`Blur ${mask.index + 1}: drag to move`} onPointerDown={(e) => begin(e, mask, 'move')} style={grabStyle(part, 'move')} />
            ))}
          </React.Fragment>
        );
      })}
      {/* Every corner is above every box, so a box can be resized where another one covers it. */}
      {masks.flatMap((mask) => {
        const grab = maskArea(mask.box, edit.width, edit.height, px(GRAB_MIN));
        const size = px(HIT_IN + HIT_OUT);
        return CORNERS.map((corner) => {
          const west = corner.endsWith('w');
          const north = corner.startsWith('n');
          const hit: Box = {
            x: west ? grab.x - px(HIT_OUT) : grab.x + grab.width - px(HIT_IN),
            y: north ? grab.y - px(HIT_OUT) : grab.y + grab.height - px(HIT_IN),
            width: size,
            height: size,
          };
          return (
            <div key={`${mask.index}:${corner}`} data-mask-handle={`${mask.index}:${corner}`} title={`Blur ${mask.index + 1}: drag to resize`} onPointerDown={(e) => begin(e, mask, corner)} style={grabStyle(hit, corner)}>
              {/* The square is centred on the corner itself. */}
              <div style={{position: 'absolute', left: px((west ? HIT_OUT : HIT_IN) - HANDLE / 2), top: px((north ? HIT_OUT : HIT_IN) - HANDLE / 2), width: px(HANDLE), height: px(HANDLE), background: 'white', border: `${px(1.5)}px solid ${OUTLINE}`, boxSizing: 'border-box'}} />
            </div>
          );
        });
      })}
    </AbsoluteFill>
  );
};

export const MaskOverlay: React.FC<{edit: EditDoc}> = ({edit}) => {
  const {active, playing, typing, selection} = useCanvasUI();
  const frame = useCurrentFrame();
  const scale = useCurrentScale();
  if (!active || playing || typing || selection?.kind !== 'clip' || !scale) return null;
  const masks = masksAt(edit, selection.id, frame);
  if (!masks.length) return null;
  // The boxes are on the picture, wherever the shot's effects have moved it.
  const at = clipSpans(edit).find(({clip}) => clip.id === selection.id)!;
  const {effects, id} = at.clip;
  const moved = effects && effectLook(effects, frame - at.from, at.len, edit.fps, id).picture.transform;
  return <ClipMasks edit={edit} clipId={selection.id} frame={frame} scale={scale} masks={masks} moved={moved} />;
};
