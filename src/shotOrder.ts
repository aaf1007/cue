import type {EditDoc} from '../shared/types.ts';

const placeOf = (edit: EditDoc, id: string): number => edit.clips.findIndex((clip) => clip.id === id);

// Only the order changes: every clip stays the same object, and its texts follow it by id. With nowhere to go,
// or a shot that is gone, the same doc comes back, so update() makes no undo step.
function moveTo(edit: EditDoc, id: string, to: number): EditDoc {
  const from = placeOf(edit, id);
  if (from < 0 || to < 0 || to >= edit.clips.length || from === to) return edit;
  const clips = [...edit.clips];
  const [shot] = clips.splice(from, 1);
  clips.splice(to, 0, shot);
  return {...edit, clips};
}

// A drag: the shot takes the place of the one it was dropped on.
export const dropShot = (edit: EditDoc, id: string, overId: string): EditDoc => moveTo(edit, id, placeOf(edit, overId));

// The keys: one place earlier (-1) or later (1).
export const stepShot = (edit: EditDoc, id: string, by: -1 | 1): EditDoc => moveTo(edit, id, placeOf(edit, id) + by);
