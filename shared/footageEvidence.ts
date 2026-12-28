// What Cue knows about a recording after looking at it on this Mac.
//   visual: at least one frame shows something Vision is confident about.
//   timing: it plays, but only its length can guide an edit. With samples, Cue looked and recognized nothing.
//     Without any, it couldn't look: another platform, a format macOS can't open or a helper that failed.
//   unavailable: it is missing, protected or unreadable, so an edit can't rely on it.
export type FootageEvidence = {
  status: 'visual' | 'timing' | 'unavailable';
  samples: {at: number; labels: string[]}[]; // the frames looked at, in source seconds; no labels when unsure
  suggestedAt?: number; // the best looking of them, when one stands out, recognized or not
};
