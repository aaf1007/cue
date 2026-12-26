import {DESKTOP, mediaOwner} from './paths.ts';

const pending = new Map<string, Promise<void>>();

export class ProjectChanged extends Error {
  constructor() {
    super('The project changed. Reopen the video and try again.');
  }
}

// A restore can replace both the current cut and its history. Hold one lock across
// that operation and any writes to these files, including a watcher's snapshot.
export async function withProjectWrite<T>(id: string, task: () => Promise<T>): Promise<T> {
  if (!DESKTOP) return task();
  const owner = mediaOwner(id);
  const previous = pending.get(owner) ?? Promise.resolve();
  const result = previous.then(() => {
    if (mediaOwner(id) !== owner) throw new ProjectChanged();
    return task();
  });
  const settled = result.then(() => {}, () => {});
  pending.set(owner, settled);
  try {
    return await result;
  } finally {
    if (pending.get(owner) === settled) pending.delete(owner);
  }
}
