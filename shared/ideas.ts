// ideas.json as the app reads it. It is also written by hand and by Chat, so what an idea leaves out is filled in, and
// what it writes another way is read for its words: one odd entry must not keep the board from opening, and the board
// saves the whole file with its next change, so no words may be lost here.
import type {Idea, IdeasDoc, IdeaStatus} from './types.ts';

const STATUSES: Record<IdeaStatus, string> = {idea: 'ideas', scripted: 'scripted', shooting: 'to film', editing: 'editing', posted: 'posted'}; // with the board's own names

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
// All the words in a value: a script as a list of beats is one line each, a beat with a time and a text one line.
const words = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(words).filter(Boolean).join('\n');
  if (isObject(value)) return Object.values(value).map(words).filter(Boolean).join(' ');
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
};

function shot(value: unknown): Idea['shots'][number] | null {
  if (!isObject(value)) return words(value) ? {text: words(value), done: false} : null;
  if (typeof value.text === 'string') return value as Idea['shots'][number];
  return {...value, text: words(value.text) || words(value), done: value.done === true};
}

function shots(value: unknown): Idea['shots'] {
  const list = Array.isArray(value) ? value : isObject(value) ? ('text' in value ? [value] : Object.values(value)) : words(value).split('\n');
  return list.map(shot).filter((each) => each !== null);
}

// A status that is none of the board's puts the idea in its first column, and stays in the file under another name.
function statusOf(value: unknown): {status: IdeaStatus; statusWritten?: string} {
  const written = words(value);
  const name = written.trim().toLowerCase();
  const known = (Object.keys(STATUSES) as IdeaStatus[]).find((status) => name === status || name === STATUSES[status]);
  return known ? {status: known} : {status: 'idea', ...(written ? {statusWritten: written} : {})};
}

// ids: those of the whole board. used: those given out so far.
function idea(value: unknown, ids: ReadonlySet<string>, used: Set<string>): Idea | null {
  if (!isObject(value)) return words(value) ? idea({title: value}, ids, used) : null;
  let id = words(value.id);
  if (!id || used.has(id)) for (let n = 1; !id || ids.has(id) || used.has(id); n++) id = `idea-${n}`;
  used.add(id);
  return {
    ...value, ...statusOf(value.status), id,
    title: words(value.title), pillar: words(value.pillar), template: words(value.template), hook: words(value.hook),
    script: words(value.script), shots: shots(value.shots), project: words(value.project) || null, created: words(value.created),
  };
}

export function readIdeas(text: string): IdeasDoc {
  const doc: unknown = JSON.parse(text);
  if (!isObject(doc) || !Array.isArray(doc.ideas)) throw new Error('videos/ideas.json has no list of ideas');
  const ids = new Set(doc.ideas.map((value) => (isObject(value) ? words(value.id) : '')));
  const used = new Set<string>();
  return {...doc, version: 1, ideas: doc.ideas.map((value) => idea(value, ids, used)).filter((each) => each !== null)};
}
