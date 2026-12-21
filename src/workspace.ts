// The editor's two workspaces and the panel choices around them, kept per browser.
//   A, Conversation: Chat in a wide column left of the player, a compact cut strip below, and a dock on the
//      right for media or properties (open, or folded to a rail).
//   C, Timeline: media left, the player in the middle, properties (and Chat) right, the full tracks below.
// Switching changes only classes on .app (styles.css places the same panels), so nothing remounts: the edit,
// the selection, undo, the Player, the chat and every panel's scroll stay as they were. Narrow windows put the
// side panels behind tabs (`side`).
import {createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState} from 'react';

export type Layout = 'A' | 'C';
export type DockTab = 'media' | 'props';
export type SideTab = 'chat' | 'props' | 'media';

const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string | null) => {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {}
};

export type Workspace = {
  layout: Layout;
  chatOpen: boolean;
  dock: DockTab; // A: what the dock shows
  dockOpen: boolean; // A: the dock open, or folded to its rail
  side: SideTab; // tabbed side panel (C with chat open, any layout below 900 px); never 'chat' while Chat is closed
  compact: boolean; // this layout's strip: the cut only, or every track
  setLayout: (l: Layout) => void;
  setChatOpen: (open: boolean) => void;
  toggleDock: (tab: DockTab) => void; // open the dock on this tab, or fold it when it already shows it
  setDockOpen: (open: boolean) => void;
  setSide: (tab: SideTab) => void;
  toggleCompact: () => void;
  // Bring the properties into view. explicit: asked for (a Properties button), so a folded dock opens and the
  // tabs leave Chat; otherwise (a text was selected) only a dock or tab showing media switches.
  revealProps: (explicit: boolean) => void;
  revealMedia: () => void; // a project with no clips yet opens on its footage
  showChat: () => void; // Chat open and in view (a message is going out)
};

export const WorkspaceContext = createContext<Workspace | null>(null);
export const useWorkspace = () => useContext(WorkspaceContext);

const isLayout = (v: string | null): v is Layout => v === 'A' || v === 'C';

// The chat column's width, per side, as a CSS variable on <html> (styles.css clamps it to the window), so a drag
// re-renders nothing. Left: Conversation. Right: Timeline and the Ideas board.
export const CHAT_WIDTH = {
  left: {cssVar: '--chat-a-pref', key: 'studio.chatWidth.A'},
  right: {cssVar: '--chat-c-pref', key: 'studio.chatWidth.C'},
} as const;
export const setChatWidth = (side: keyof typeof CHAT_WIDTH, px: number | null, keep = false) => {
  const {cssVar, key} = CHAT_WIDTH[side];
  const root = document.documentElement.style;
  if (px == null) root.removeProperty(cssVar);
  else root.setProperty(cssVar, `${Math.round(px)}px`);
  if (keep) write(key, px == null ? null : String(Math.round(px)));
};

export function useWorkspaceState(): Workspace {
  const [chatOpen, setChatOpenState] = useState(() => read('studio.chat') !== '0');
  // No layout chosen yet: Conversation with Chat open, Timeline (every panel docked) with it closed.
  const [layout, setLayoutState] = useState<Layout>(() => {
    const v = read('studio.layout');
    return isLayout(v) ? v : read('studio.chat') !== '0' ? 'A' : 'C';
  });
  const [dock, setDock] = useState<DockTab>(() => (read('studio.dock') === 'media' ? 'media' : 'props'));
  const [dockOpen, setDockOpenState] = useState(() => read('studio.dockOpen') === '1');
  const [sideRaw, setSideRaw] = useState<SideTab>(() => {
    const v = read('studio.side');
    return v === 'props' || v === 'media' ? v : 'chat';
  });
  // The strip, per layout: Conversation starts compact, Timeline with every track.
  const [compactA, setCompactA] = useState(() => read('studio.strip.A') !== 'full');
  const [compactC, setCompactC] = useState(() => read('studio.strip.C') === 'compact');

  useEffect(() => write('studio.chat', chatOpen ? '1' : '0'), [chatOpen]);
  useEffect(() => write('studio.layout', layout), [layout]);
  useEffect(() => write('studio.dock', dock), [dock]);
  useEffect(() => write('studio.dockOpen', dockOpen ? '1' : '0'), [dockOpen]);
  useEffect(() => write('studio.side', sideRaw), [sideRaw]);
  useEffect(() => write('studio.strip.A', compactA ? 'compact' : 'full'), [compactA]);
  useEffect(() => write('studio.strip.C', compactC ? 'compact' : 'full'), [compactC]);

  // The chat widths kept from last time, before the first paint.
  useLayoutEffect(() => {
    for (const side of ['left', 'right'] as const) {
      const px = Number(read(CHAT_WIDTH[side].key));
      if (px > 0) setChatWidth(side, px);
    }
  }, []);

  const side: SideTab = !chatOpen && sideRaw === 'chat' ? 'props' : sideRaw;
  const compact = layout === 'A' ? compactA : compactC;

  const setChatOpen = useCallback((open: boolean) => {
    setChatOpenState(open);
    if (open) setSideRaw('chat');
  }, []);
  const toggleDock = useCallback((tab: DockTab) => {
    if (dockOpen && dock === tab) return setDockOpenState(false);
    setDock(tab);
    setDockOpenState(true);
  }, [dock, dockOpen]);
  const revealProps = useCallback((explicit: boolean) => {
    setDock('props');
    if (explicit) {
      setDockOpenState(true);
      setSideRaw('props');
    } else setSideRaw((s) => (s === 'media' ? 'props' : s));
  }, []);
  const revealMedia = useCallback(() => {
    setDock('media');
    setDockOpenState(true);
    setSideRaw((s) => (s === 'props' ? 'media' : s));
  }, []);
  const showChat = useCallback(() => {
    setChatOpenState(true);
    setSideRaw('chat');
  }, []);
  const setLayout = useCallback((next: Layout) => {
    setLayoutState(next);
    if (next === 'A') showChat();
  }, [showChat]);
  const toggleCompact = useCallback(() => (layout === 'A' ? setCompactA((v) => !v) : setCompactC((v) => !v)), [layout]);

  return useMemo(
    () => ({
      layout, chatOpen, dock, dockOpen, side, compact,
      setLayout, setChatOpen, toggleDock, setDockOpen: setDockOpenState, setSide: setSideRaw, toggleCompact, revealProps, revealMedia, showChat,
    }),
    [layout, chatOpen, dock, dockOpen, side, compact, setLayout, setChatOpen, toggleDock, toggleCompact, revealProps, revealMedia, showChat],
  );
}

// The classes on .app that styles.css lays the workspace out by.
export const workspaceClasses = (ws: Workspace) =>
  [
    `ws-${ws.layout.toLowerCase()}`,
    ws.chatOpen ? 'with-chat' : '',
    `dock-${ws.dock}`,
    ws.dockOpen ? '' : 'dock-closed',
    `side-${ws.side}`,
    ws.compact ? 'strip-compact' : '',
  ].filter(Boolean).join(' ');

// Where CSS anchor positioning is missing (it places the chat over the editor's .ws-chat-slot), the slot is
// measured instead, into --ws-chat-l/t/w/h on .app. Chrome has anchors; this keeps other browsers usable.
export function useChatSlotFallback(app: HTMLElement | null) {
  useLayoutEffect(() => {
    if (!app || (typeof CSS !== 'undefined' && CSS.supports?.('anchor-name: --a'))) return;
    let slot: Element | null = null;
    const ro = new ResizeObserver(() => place());
    const place = () => {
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
    // The slot comes and goes with the editor (a child of .main), and moves when the layout's classes change
    // without changing size.
    const mo = new MutationObserver(place);
    mo.observe(app, {attributes: true, attributeFilter: ['class']});
    const main = app.querySelector(':scope > .main');
    if (main) mo.observe(main, {childList: true});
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
