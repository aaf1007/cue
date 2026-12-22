import type {Idea} from '../shared/types.ts';

export type Shot = Idea['shots'][number];
export type ListedShot = {shot: Shot; index: number}; // index: its place in the idea's full list

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

export const listShots = (shots: Shot[], remainingOnly: boolean): ListedShot[] =>
  shots.map((shot, index) => ({shot, index})).filter(({shot}) => !remainingOnly || !shot.done);

// Takes the place of the shot at `to`; the others keep their order, including any the filter hides.
export function moveShot(shots: Shot[], from: number, to: number): Shot[] {
  if (from === to || !shots[from] || !shots[to]) return shots;
  const next = [...shots];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

// The list as shown, as plain text. `note` says what a copy of it holds, or why `text` is empty.
export function shotChecklist(idea: Pick<Idea, 'title' | 'project' | 'shots'>, remainingOnly: boolean): {text: string; note: string} {
  if (!idea.shots.length) return {text: '', note: 'No shots to copy yet.'};
  const listed = listShots(idea.shots, remainingOnly);
  if (!listed.length) return {text: '', note: 'Nothing left to copy: every shot is done. Show all to copy the full list.'};
  const written = listed.filter(({shot}) => oneLine(shot.text));
  if (!written.length) return {text: '', note: 'Nothing to copy: the shots listed are blank.'};

  const blank = listed.length - written.length;
  const lines = [oneLine(idea.title) || 'Untitled idea'];
  if (idea.project) lines.push(`Project: ${idea.project.replace(/^videos\//, '')}`);
  lines.push('', remainingOnly ? 'Remaining shots' : 'Shot list');
  lines.push(...written.map(({shot}) => `[${shot.done ? 'x' : ' '}] ${oneLine(shot.text)}`));
  return {
    text: lines.join('\n'),
    note: `Copied ${written.length} ${remainingOnly ? 'remaining ' : ''}${written.length === 1 ? 'shot' : 'shots'}${blank ? `, left out ${blank} blank` : ''}.`,
  };
}
