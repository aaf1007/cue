import {createContext} from 'react';

// The top bar's places for what belongs to the open editor: the save status beside the project's name, the video's
// own tools in the middle, and Export at the right.
export type TopbarPlaces = {status: HTMLElement | null; tools: HTMLElement | null; actions: HTMLElement | null};
export const TopbarSlots = createContext<TopbarPlaces>({status: null, tools: null, actions: null});

// The top of the open editor's column of notices, where the app puts its own notice (changes that couldn't
// be saved as an editor closed), so it stacks with the editor's banners and toast instead of covering them.
export const NoticeSlot = createContext<((el: HTMLElement | null) => void) | null>(null);
