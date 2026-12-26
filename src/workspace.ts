// What the editor shows around the video, kept per browser: the library left, one panel right (Chat, or what the
// strip beside the video picks), and the tracks below.
// A change here only changes classes on .app (styles.css places the same panels), so nothing remounts: the edit, the
// selection, undo, the Player, the chat and every panel's scroll stay as they were. Narrow windows put the library
// and the right panel behind tabs.
import {createContext, useContext, useEffect, useLayoutEffect, useMemo, useState} from 'react';

export const LIBRARY = ['media', 'images', 'sounds', 'captions', 'text', 'overlays', 'effects', 'transitions', 'styles'] as const;
export type LibraryTab = (typeof LIBRARY)[number];
export type SoundsPart = 'effects' | 'music'; // of the library's Sounds
const BASES = ['chat', 'video', 'comments'] as const;
type Base = (typeof BASES)[number];
export type Side = Base | 'item' | 'versions';

export const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
export const write = (k: string, v: string | null) => {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {}
};

type State = {
  base: Base; // the right panel with nothing selected in it
  item: boolean; // the properties of what is selected are in front of it
  versions: boolean; // the saved versions are in front of both
  sideOpen: boolean;
  library: LibraryTab;
  sounds: SoundsPart;
  onLibrary: boolean; // narrow windows: the library has the tabs' place, not the right panel
  timelineOpen: boolean; // else folded to its toolbar
};
export type Workspace = Omit<State, 'base' | 'item' | 'versions'> & {
  side: Side;
  showChat: () => void;
  showVideo: () => void;
  showComments: () => void;
  // The properties of what is selected. asked: from a button that names them, so a hidden panel opens.
  // Otherwise something was selected: a hidden panel stays hidden, and only a text leaves a narrow window's library.
  showItem: (how: {asked?: boolean; text?: boolean}) => void;
  dropItem: () => void; // nothing is selected any more
  showVersions: () => void;
  closeVersions: () => void;
  showLibrary: (tab?: LibraryTab) => void;
  showSounds: (part: SoundsPart) => void;
  setSideOpen: (open: boolean) => void;
  setTimelineOpen: (open: boolean) => void;
};

export const WorkspaceContext = createContext<Workspace | null>(null);
export const useWorkspace = () => useContext(WorkspaceContext)!;

// The right panel's width, as a CSS variable on <html> (styles.css clamps it to the window), so a drag re-renders
// nothing.
export const setSideWidth = (px: number | null, keep = false) => {
  const root = document.documentElement.style;
  if (px == null) root.removeProperty('--side-pref');
  else root.setProperty('--side-pref', `${Math.round(px)}px`);
  if (keep) write('studio.sideWidth', px == null ? null : String(Math.round(px)));
};

export function useWorkspaceState(): Workspace {
  const [state, setState] = useState<State>(() => ({
    base: BASES.find((base) => base === read('studio.side')) ?? 'chat',
    item: false,
    versions: false,
    sideOpen: read('studio.sideOpen') !== '0',
    library: LIBRARY.find((tab) => tab === read('studio.assetTab')) ?? 'media',
    sounds: read('studio.sounds') === 'music' ? 'music' : 'effects',
    onLibrary: false,
    timelineOpen: read('studio.timelineOpen') !== '0',
  }));
  const {base, item, versions, sideOpen, library, sounds, onLibrary, timelineOpen} = state;
  useEffect(() => write('studio.side', base), [base]);
  useEffect(() => write('studio.sideOpen', sideOpen ? '1' : '0'), [sideOpen]);
  useEffect(() => write('studio.assetTab', library), [library]);
  useEffect(() => write('studio.sounds', sounds), [sounds]);
  useEffect(() => write('studio.timelineOpen', timelineOpen ? '1' : '0'), [timelineOpen]);

  // The width kept from last time, before the first paint.
  useLayoutEffect(() => {
    const px = Number(read('studio.sideWidth'));
    if (px > 0) setSideWidth(px);
  }, []);

  const actions = useMemo(() => {
    const set = (change: Partial<State>) => setState((s) => ({...s, ...change}));
    const front = {item: false, versions: false, sideOpen: true, onLibrary: false};
    return {
      showChat: () => set({...front, base: 'chat'}),
      showVideo: () => set({...front, base: 'video'}),
      showComments: () => set({...front, base: 'comments'}),
      showItem: ({asked, text}: {asked?: boolean; text?: boolean}) => setState((s) => ({
        ...s, item: true, versions: false, sideOpen: asked || s.sideOpen, onLibrary: s.onLibrary && !asked && !text,
      })),
      dropItem: () => set({item: false}),
      showVersions: () => set({versions: true, sideOpen: true, onLibrary: false}),
      closeVersions: () => set({versions: false}),
      showLibrary: (tab?: LibraryTab) => setState((s) => ({...s, library: tab ?? s.library, onLibrary: true})),
      showSounds: (sounds: SoundsPart) => set({library: 'sounds', sounds, onLibrary: true}),
      setSideOpen: (open: boolean) => set({sideOpen: open}),
      setTimelineOpen: (open: boolean) => set({timelineOpen: open}),
    };
  }, []);
  const side: Side = versions ? 'versions' : item ? 'item' : base;
  return useMemo(() => ({side, sideOpen, library, sounds, onLibrary, timelineOpen, ...actions}), [side, sideOpen, library, sounds, onLibrary, timelineOpen, actions]);
}

// The classes on .app that styles.css lays the editor out by.
export const workspaceClasses = ({side, sideOpen, onLibrary, timelineOpen}: Workspace) =>
  [`side-${side}`, sideOpen ? '' : 'side-closed', onLibrary ? 'on-library' : '', timelineOpen ? '' : 'tl-closed'].filter(Boolean).join(' ');

// Where CSS anchor positioning is missing (it places the chat over the editor's .ws-chat-slot), the slot is
// measured instead, into --ws-chat-l/t/w/h on .app. Chrome has anchors; this keeps other browsers usable.
export function useChatSlotFallback(app: HTMLElement | null) {
  useLayoutEffect(() => {
    if (!app || (typeof CSS !== 'undefined' && CSS.supports?.('anchor-name: --a'))) return;
    let slot: Element | null = null;
    let main: Element | null = null;
    const ro = new ResizeObserver(() => place());
    const place = () => {
      const m = app.querySelector(':scope > .main');
      if (m && m !== main) mo.observe((main = m), {childList: true});
      const s = app.querySelector('.ws-chat-slot');
      if (s !== slot) {
        if (slot) ro.unobserve(slot);
        slot = s;
        if (s) ro.observe(s);
      }
      if (!s) return;
      const a = app.getBoundingClientRect();
      const r = s.getBoundingClientRect();
      app.style.setProperty('--ws-chat-l', `${r.left - a.left}px`);
      app.style.setProperty('--ws-chat-t', `${r.top - a.top}px`);
      app.style.setProperty('--ws-chat-w', `${r.width}px`);
      app.style.setProperty('--ws-chat-h', `${r.height}px`);
    };
    // The slot comes and goes with the editor (a child of .main, itself gone on Home), and moves when the classes
    // change without changing size.
    const mo = new MutationObserver(place);
    mo.observe(app, {attributes: true, attributeFilter: ['class'], childList: true});
    ro.observe(app);
    window.addEventListener('resize', place);
    place();
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [app]);
}
