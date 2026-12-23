// Which shots the person has to be found in: those with a backdrop of their own (backdrop.ts) or a text behind the person.
import {clipSpans, textWindow} from './texts.ts';
import type {Clip, EditDoc} from './types.ts';

// The shots with something behind their person: a backdrop, or a text for as long as it shows.
export function personShots(edit: EditDoc): Clip[] {
  const behind = edit.texts.filter((text) => text.behind).map((text) => textWindow(edit, text));
  return clipSpans(edit).filter(({clip, from, len}) => clip.backdrop || behind.some((span) => span && span.from < from + len && span.from + span.len > from)).map(({clip}) => clip);
}
export const personSources = (edit: EditDoc): string[] => [...new Set(personShots(edit).map(({src}) => src))];

// The texts drawn behind the person: those whose every shot has its matte. Until then they are in front.
export function textsBehind(edit: EditDoc, hasMatte: (src: string) => boolean): Set<string> {
  const spans = clipSpans(edit);
  return new Set(edit.texts.filter((text) => {
    const at = text.behind && textWindow(edit, text);
    const over = at ? spans.filter(({from, len}) => at.from < from + len && at.from + at.len > from) : [];
    return over.length > 0 && over.every(({clip}) => hasMatte(clip.src));
  }).map(({id}) => id));
}
