import type {VersionSummary} from './types.ts';

// A cut the creator named. It stays when the automatic history moves on. `hash` is of its file as listed,
// so a removal can only take the one that was on screen.
export const CUT_NAME_MAX = 60;
export type KeptCut = VersionSummary & {name: string; hash: string};
export type KeptCuts = {versions: KeptCut[]; skipped: number};
// An entry of the saved versions list: only a named cut has a name.
export type SavedCut = KeptCut | (VersionSummary & {name?: undefined});
