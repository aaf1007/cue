// ideas.json as the app reads it. It is also written by hand and by Chat, so what an idea leaves out or gets wrong is
// filled in: one odd entry must not keep the board from opening. Saved with the board's next change.
import type {Idea, IdeasDoc, IdeaStatus} from './types.ts';

const STATUSES: readonly IdeaStatus[] = ['idea', 'scripted', 'shooting', 'editing', 'posted'];

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const words = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(words).filter(Boolean).join('\n'); // a script as a list of beats
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
};
const shot = (value: unknown): Idea['shots'][number] | null => {
  if (!isObject(value)) return words(value) ? {text: words(value), done: false} : null;
  return typeof value.text === 'string' ? (value as Idea['shots'][number]) : {...value, text: words(value.text), done: value.done === true};
};

// ids: those taken so far.
function idea(value: unknown, ids: Set<string>): Idea | null {
  if (!isObject(value)) return words(value) ? idea({title: value}, ids) : null;
  let id = words(value.id);
  for (let n = 1; !id || ids.has(id); n++) id = `idea-${n}`;
  ids.add(id);
  return {
    ...value, id,
    title: words(value.title), pillar: words(value.pillar), template: words(value.template), hook: words(value.hook),
    status: STATUSES.find((status) => status === value.status) ?? 'idea',
    script: words(value.script),
    shots: Array.isArray(value.shots) ? value.shots.map(shot).filter((s) => s !== null) : [],
    project: words(value.project) || null,
    created: words(value.created),
  };
}

export function readIdeas(text: string): IdeasDoc {
  const doc: unknown = JSON.parse(text);
  if (!isObject(doc) || !Array.isArray(doc.ideas)) throw new Error('videos/ideas.json has no list of ideas');
  const ids = new Set<string>();
  return {...doc, version: 1, ideas: doc.ideas.map((value) => idea(value, ids)).filter((i) => i !== null)};
}
