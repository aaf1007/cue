import {createContext} from 'react';

// The place in the top bar where the open editor puts its Export button and the render's progress.
export const TopbarSlot = createContext<HTMLElement | null>(null);

// The top of the open editor's column of notices, where the app puts its own notice (changes that couldn't
// be saved as an editor closed), so it stacks with the editor's banners and toast instead of covering them.
export const NoticeSlot = createContext<((el: HTMLElement | null) => void) | null>(null);
