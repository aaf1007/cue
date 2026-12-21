// The workspace's own controls: the layout switch in the top bar, the chat column's resize handle, A's dock bar
// (media or properties, or a folded rail), the side tabs of narrow windows, the player's frame layers (its
// shadow and the safe-area guides) and the selection line in the player's head. Which of them shows where is
// styles.css's (by the classes workspace.ts puts on .app); none of them owns a panel, so switching remounts nothing.
import React, {useEffect, useRef, useState} from 'react';
import {clipAtFrame, textName} from '../../shared/texts.ts';
import {clipVolume, type EditDoc} from '../../shared/types.ts';
import {setChatWidth, type DockTab, type SideTab, type Workspace} from '../workspace.ts';
import type {Sel} from './EditView.tsx';
import {IconMedia, IconMute, IconSparkle, IconSpeaker, IconText} from './icons.tsx';

type P = {size?: number};
const Svg: React.FC<P & {children: React.ReactNode}> = ({size = 16, children}) => (
  <svg className="icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);
export const IconLayoutChat: React.FC<P> = (p) => <Svg {...p}><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.8" /><path d="M7.2 2.8v10.4M3.7 6h1.6M3.7 8.4h1.6M10 6.4v3.2l2.3-1.6Z" /></Svg>;
export const IconLayoutTimeline: React.FC<P> = (p) => <Svg {...p}><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.8" /><path d="M1.8 8.8h12.4M5.4 2.8v6M10.6 2.8v6M4 11h3.4M9 11h3" /></Svg>;
export const IconSliders: React.FC<P> = (p) => <Svg {...p}><path d="M2.8 4.6h4.4M10.6 4.6h2.6M2.8 11.4h1.8M8 11.4h5.2" /><circle cx="8.9" cy="4.6" r="1.6" /><circle cx="6.3" cy="11.4" r="1.6" /></Svg>;
export const IconPanelLeft: React.FC<P> = (p) => <Svg {...p}><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.8" /><path d="M6.2 2.8v10.4M3.6 6h1M3.6 8h1" /></Svg>;
export const IconPanelRight: React.FC<P> = (p) => <Svg {...p}><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.8" /><path d="M9.8 2.8v10.4M11.4 6h1M11.4 8h1" /></Svg>;
export const IconSafe: React.FC<P> = (p) => <Svg {...p}><path d="M2.5 5.4V2.5h2.9M10.6 2.5h2.9v2.9M13.5 10.6v2.9h-2.9M5.4 13.5H2.5v-2.9" /><rect x="5.3" y="5.3" width="5.4" height="5.4" rx=".9" /></Svg>;
export const IconChevronUp: React.FC<P> = (p) => <Svg {...p}><path d="m4.5 9.8 3.5-3.6 3.5 3.6" /></Svg>;

// Top bar: Conversation | Timeline.
export const LayoutSwitch: React.FC<{ws: Workspace}> = ({ws}) => (
  <div className="ws-switch" role="group" aria-label="Workspace layout">
    <button type="button" className={ws.layout === 'A' ? 'on' : ''} aria-pressed={ws.layout === 'A'} onClick={() => ws.setLayout('A')} title="Conversation: Chat beside the preview, the cut in a compact strip">
      <IconLayoutChat size={15} />
      <span>Conversation</span>
    </button>
    <button type="button" className={ws.layout === 'C' ? 'on' : ''} aria-pressed={ws.layout === 'C'} onClick={() => ws.setLayout('C')} title="Timeline: media, preview and properties over every track">
      <IconLayoutTimeline size={15} />
      <span>Timeline</span>
    </button>
  </div>
);

// The chat column's inner edge: drag to resize (a CSS variable, so nothing re-renders), double-click for the
// default, arrow keys in steps of 16 px (64 with Shift). It sits beside the chat in .app; styles.css places it.
export const ChatResizer: React.FC = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const app = () => ref.current?.parentElement ?? null;
  const chat = () => app()?.querySelector<HTMLElement>(':scope > .chat') ?? null;
  // Which column it resizes, by the same test styles.css places it by: Conversation's chat, left of the player
  // (the handle on its right edge), or else a chat on the right (Timeline's, the Ideas board's, or beside an
  // editor that isn't showing: no project, or one that failed to open).
  const sideNow = (): 'left' | 'right' => (app()?.matches('.ws-a:has(.ws-chat-slot)') ? 'left' : 'right');
  const report = () => {
    const el = ref.current;
    const c = chat()?.getBoundingClientRect();
    const a = app()?.getBoundingClientRect();
    if (!el || !c || !a || !c.width) return;
    el.setAttribute('aria-valuenow', String(Math.round((c.width / a.width) * 100)));
    el.setAttribute('aria-valuetext', `Chat panel ${Math.round(c.width)} pixels wide`);
  };
  useEffect(() => {
    report();
    const c = chat();
    if (!c) return;
    const ro = new ResizeObserver(report);
    ro.observe(c);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The rendered width (styles.css clamps the variable to the window) is what's kept.
  const keep = (side: 'left' | 'right') => {
    const w = chat()?.getBoundingClientRect().width;
    if (w) setChatWidth(side, w, true);
    report();
  };

  const begin = (e: React.PointerEvent<HTMLDivElement>) => {
    const w0 = chat()?.getBoundingClientRect().width;
    if (e.button !== 0 || e.ctrlKey || !w0) return;
    e.preventDefault();
    const side = sideNow();
    const el = e.currentTarget;
    const x0 = e.clientX;
    let moved = false;
    let done = false;
    el.setPointerCapture(e.pointerId);
    setActive(true);
    document.documentElement.classList.add('ws-resizing');
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - x0) < 2) return;
      moved = true;
      // The chat's inner edge follows the pointer (Conversation's chat is on the left, so it grows rightwards).
      setChatWidth(side, w0 + (side === 'left' ? 1 : -1) * (ev.clientX - x0));
    };
    const end = () => {
      if (done) return;
      done = true;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      el.removeEventListener('lostpointercapture', end);
      document.documentElement.classList.remove('ws-resizing');
      setActive(false);
      if (moved) keep(side);
      el.blur(); // the editor's arrow keys step frames again, not this width
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation(); // not the editor's frame step
    const w = chat()?.getBoundingClientRect().width;
    if (!w) return;
    const side = sideNow();
    const grow = (e.key === 'ArrowRight') === (side === 'left');
    setChatWidth(side, w + (grow ? 1 : -1) * (e.shiftKey ? 64 : 16));
    keep(side);
  };

  const reset = () => {
    setChatWidth(sideNow(), null, true);
    report();
  };

  return (
    <div
      ref={ref}
      className={`chat-resize ${active ? 'on' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize chat"
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      title="Drag to resize · double-click for the default width"
      onPointerDown={begin}
      onDoubleClick={reset}
      onKeyDown={onKey}
    />
  );
};

// A, Conversation: the dock's header (open) or rail (folded): Media | Properties, and the fold button.
export const DockBar: React.FC<{ws: Workspace | null; selected: boolean}> = ({ws, selected}) => {
  if (!ws) return <div className="ws-dockbar" />;
  const on = (t: DockTab) => ws.dockOpen && ws.dock === t;
  return (
    <div className="ws-dockbar" role="group" aria-label="Side panel">
      <button type="button" className="icon-btn ws-fold" aria-expanded={ws.dockOpen} onClick={() => ws.setDockOpen(!ws.dockOpen)} title={ws.dockOpen ? 'Fold the side panel' : 'Open the side panel'} aria-label="Side panel">
        <IconPanelRight size={15} />
      </button>
      <button type="button" className={`ws-tab ${on('media') ? 'on' : ''}`} aria-pressed={on('media')} onClick={() => ws.toggleDock('media')} title="Media: footage, text presets and styles">
        <IconMedia size={15} />
        <span>Media</span>
      </button>
      <button type="button" className={`ws-tab ${on('props') ? 'on' : ''}`} aria-pressed={on('props')} onClick={() => ws.toggleDock('props')} title="Properties of the selected clip or text">
        <IconSliders size={15} />
        <span>Properties</span>
        {selected && !on('props') ? <i className="ws-dot" aria-hidden="true" /> : null}
      </button>
    </div>
  );
};

// Narrow windows, and Timeline with chat open: one side panel at a time.
export const SideTabs: React.FC<{ws: Workspace | null}> = ({ws}) => {
  if (!ws) return <div className="ws-sidetabs" />;
  const tab = (t: SideTab, label: string, icon: React.ReactNode, onClick: () => void, title: string) => (
    <button type="button" className={`ws-tab ws-tab-${t} ${ws.side === t ? 'on' : ''}`} aria-pressed={ws.side === t} onClick={onClick} title={title}>
      {icon}
      <span>{label}</span>
    </button>
  );
  return (
    <div className="ws-sidetabs" role="group" aria-label="Side panel">
      {tab('chat', 'Chat', <IconSparkle size={15} />, ws.showChat, ws.chatOpen ? 'Chat' : 'Open Chat')}
      {tab('props', 'Properties', <IconSliders size={15} />, () => ws.setSide('props'), 'Properties of the selected clip or text')}
      {tab('media', 'Media', <IconMedia size={15} />, () => ws.setSide('media'), 'Footage, text presets and styles')}
    </div>
  );
};

// A box over (or under) the player with exactly the video frame's place: the Player fits the frame inside its
// own box and centres it, which this does in CSS from the same sizes. Under: the frame's shadow. Over: the
// safe-area guides. Neither takes the pointer.
export const FrameLayer: React.FC<{width: number; height: number; over?: boolean; children?: React.ReactNode}> = ({width, height, over, children}) => (
  <div className={`ws-frame-layer ${over ? 'over' : 'under'}`} aria-hidden="true">
    <div className="ws-frame" style={{'--fw': width, '--fh': height} as React.CSSProperties}>
      {children}
    </div>
  </div>
);

// Where Instagram's own buttons and caption cover a Reel (the prototype's margins: 12% top, 15% right, 20%
// bottom, 6% left), and the frame's centre lines.
export const SafeGuides: React.FC<{width: number; height: number}> = ({width, height}) => (
  <FrameLayer width={width} height={height} over>
    <div className="safe-box" data-safe-guides>
      <span className="safe-label">safe area</span>
    </div>
    <div className="safe-center" />
  </FrameLayer>
);

// The player head's left side: what's selected, with its quick actions, or where the playhead is.
export const StageInfo: React.FC<{edit: EditDoc; selection: Sel; frame: number; onType: (id: string) => void; onProps: () => void; onAudio: () => void}> = ({edit, selection, frame, onType, onProps, onAudio}) => {
  const text = selection?.kind === 'text' ? edit.texts.find((t) => t.id === selection.id) : undefined;
  if (text) {
    return (
      <div className="stage-info sel">
        <span className={`kind ${text.kind}`}>{text.kind}</span>
        <span className="stage-name" title={textName(text)}>{textName(text)}</span>
        <button type="button" className="stage-act" onClick={() => onType(text.id)} title="Type on the video (Enter)">
          <IconText size={13} />
          <span>Type</span>
        </button>
        <button type="button" className="stage-act stage-props" onClick={onProps} title="Show its properties">
          <IconSliders size={13} />
          <span>Properties</span>
        </button>
      </div>
    );
  }
  const n = selection?.kind === 'clip' ? edit.clips.findIndex((c) => c.id === selection.id) : -1;
  if (n >= 0) {
    const c = edit.clips[n];
    return (
      <div className="stage-info sel">
        <span className="stage-clip">Clip {n + 1}</span>
        <span className="stage-name" title={c.src}>{c.src.replace(/^raw\//, '')}</span>
        <button type="button" className="stage-act stage-audio" onClick={onAudio} title="Edit camera volume and fades" aria-label="Edit clip audio">
          {c.muted ? <IconMute size={13} /> : <IconSpeaker size={13} />}
          <span>{c.muted ? 'Muted' : Math.round(clipVolume(c) * 100) + '%'}</span>
        </button>
        <button type="button" className="stage-act stage-props" onClick={onProps} title="Show its properties">
          <IconSliders size={13} />
          <span>Properties</span>
        </button>
      </div>
    );
  }
  const i = clipAtFrame(edit, frame)?.index ?? -1;
  return (
    <div className="stage-info">
      <span className="stage-title">Preview</span>
      {i >= 0 ? <span className="stage-name muted">clip {i + 1} of {edit.clips.length}</span> : null}
    </div>
  );
};
