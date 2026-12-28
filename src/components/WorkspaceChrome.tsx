// What frames the editor's panels: the right panel's resize handle, the strip of buttons beside the video, the tabs of
// narrow windows, and the top bar's frame and zoom controls. None of them owns a panel (workspace.ts says what shows),
// so using them remounts nothing.
import React, {useEffect, useRef, useState} from 'react';
import type {EditDoc} from '../../shared/types.ts';
import {resizeVideo} from '../../shared/resizeVideo.ts';
import type {SourceRule} from '../../shared/sourcePrivacy.ts';
import {aspect, formatForSize, validFormat, videoSize, type VideoFormat, type VideoSize} from '../../shared/videoFormat.ts';
import {FormatSelect, PixelFields} from './VideoFormat.tsx';
import {setSideWidth, type Side, type Workspace} from '../workspace.ts';
import {
  IconBack, IconBlur, IconChat, IconChevron, IconClip, IconComment, IconFindText, IconImages, IconMotion, IconNotes, IconOverlays, IconPanel, IconPen, IconPosition, IconSafe, IconSounds, IconSpeaker, IconSpeed, IconText, IconTiming, IconTransform,
  IconWords, IconZoomIn, IconZoomOut,
} from './icons.tsx';
import {Menu} from './Menu.tsx';

// The right panel's inner edge: drag to resize (a CSS variable, so nothing re-renders), double-click for the default,
// arrow keys in steps of 16 px (64 with Shift). The chat always has the panel's box, in view or not, so it is what is
// measured.
export const SideResizer: React.FC = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const app = () => ref.current?.parentElement ?? null;
  const panel = () => app()?.querySelector<HTMLElement>(':scope > .chat') ?? null;
  const report = () => {
    const el = ref.current;
    const c = panel()?.getBoundingClientRect();
    const a = app()?.getBoundingClientRect();
    if (!el || !c || !a || !c.width) return;
    el.setAttribute('aria-valuenow', String(Math.round((c.width / a.width) * 100)));
    el.setAttribute('aria-valuetext', `${Math.round(c.width)} pixels wide`);
  };
  useEffect(() => {
    report();
    const c = panel();
    if (!c) return;
    const ro = new ResizeObserver(report);
    ro.observe(c);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The rendered width (styles.css clamps the variable to the window) is what's kept.
  const keep = () => {
    const w = panel()?.getBoundingClientRect().width;
    if (w) setSideWidth(w, true);
    report();
  };

  const begin = (e: React.PointerEvent<HTMLDivElement>) => {
    const w0 = panel()?.getBoundingClientRect().width;
    if (e.button !== 0 || e.ctrlKey || !w0) return;
    e.preventDefault();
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
      setSideWidth(w0 + x0 - ev.clientX);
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
      if (moved) keep();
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
    const w = panel()?.getBoundingClientRect().width;
    if (!w) return;
    setSideWidth(w + (e.key === 'ArrowLeft' ? 1 : -1) * (e.shiftKey ? 64 : 16));
    keep();
  };

  return (
    <div
      ref={ref}
      className={`chat-resize ${active ? 'on' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panel"
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      title="Drag to resize · double-click for the default width"
      onPointerDown={begin}
      onDoubleClick={() => {
        setSideWidth(null, true);
        report();
      }}
      onKeyDown={onKey}
    />
  );
};

// What the inspector shows of a clip and of a text, one of them at a time. A sound's properties are all on one.
export type ClipTab = 'video' | 'transform' | 'speed' | 'audio' | 'blur' | 'words';
export type TextTab = 'text' | 'position' | 'motion' | 'timing';
type Tab<T> = [id: T, name: string, icon: React.ReactNode];
const CLIP_TABS: Tab<ClipTab>[] = [
  ['video', 'Video', <IconClip size={20}/>],
  ['transform', 'Transform', <IconTransform size={20}/>],
  ['speed', 'Speed', <IconSpeed size={20}/>],
  ['audio', 'Audio', <IconSpeaker size={20}/>],
  ['blur', 'Blur boxes', <IconBlur size={20}/>],
  ['words', 'Words on this clip', <IconWords size={20}/>],
];
const TEXT_TABS: Tab<TextTab>[] = [
  ['text', 'Text', <IconText size={20}/>],
  ['position', 'Position', <IconPosition size={20}/>],
  ['motion', 'Animation', <IconMotion size={20}/>],
  ['timing', 'Timing', <IconTiming size={20}/>],
];
const LAID_TABS = {drawing: ['text', 'Drawing', <IconPen size={20}/>], card: ['text', 'Card', <IconOverlays size={20}/>], picture: ['text', 'Picture', <IconImages size={20}/>]} as const;
const SOUND_TABS: Tab<'sound'>[] = [['sound', 'Sound', <IconSounds size={20}/>]];

type StripProps = {
  ws: Workspace;
  selected?: 'clip' | 'text' | 'sound';
  laid?: keyof typeof LAID_TABS; // what the text is, when it isn't words
  clipTab: ClipTab;
  textTab: TextTab;
  onClipTab: (tab: ClipTab) => void;
  onTextTab: (tab: TextTab) => void;
  onFind: () => void;
  comments: number; // open ones
  warnings: number; // texts and sounds that need a look, on the Video button
  busy: boolean; // the assistant is at work, on the button that shows Chat
};

export const Strip: React.FC<StripProps> = ({ws, selected, laid, clipTab, textTab, onClipTab, onTextTab, onFind, comments, warnings, busy}) => {
  const button = (name: string, icon: React.ReactNode, on: boolean, press: () => void, more?: React.ReactNode, title = name) => (
    <button key={name} type="button" className={`strip-btn ${on ? 'on' : ''}`} aria-label={name} aria-pressed={on} title={title} onClick={press}>{icon}{more}</button>
  );
  const shows = (side: Side) => ws.sideOpen && ws.side === side;
  const working = busy ? <i className="strip-busy" data-claude-busy/> : null;
  const tabs = <T extends string>(list: Tab<T>[], current: T, pick: (tab: T) => void) => list.map(([id, name, icon]) =>
    button(name, icon, ws.sideOpen && id === current, () => {pick(id); ws.showItem({asked: true});}));
  return (
    <div className="strip" role="toolbar" aria-label="Panel" aria-orientation="vertical">
      {ws.side === 'item' && selected ? (
        <>
          <button type="button" className="strip-btn strip-back" aria-label="Back to Chat" title={busy ? 'Back to Chat · the assistant is working' : 'Back to Chat'} onClick={ws.showChat}><IconBack size={18}/>{working}</button>
          {selected === 'clip' ? tabs(CLIP_TABS, clipTab, onClipTab) : selected === 'text' ? tabs(laid ? [[...LAID_TABS[laid]], ...TEXT_TABS.slice(1)] : TEXT_TABS, textTab, onTextTab) : tabs(SOUND_TABS, 'sound', () => {})}
        </>
      ) : (
        <>
          {button('Chat', <IconChat size={20}/>, shows('chat'), ws.showChat, working, busy ? 'Chat · the assistant is working' : 'Chat')}
          <button type="button" className="strip-btn find-open" aria-haspopup="dialog" aria-keyshortcuts="/" aria-label="Find and replace text" title="Find and replace text (/)" onClick={onFind}><IconFindText size={20}/></button>
          {button('Comments', <IconComment size={20}/>, shows('comments'), ws.showComments, comments ? <b className="strip-count calm">{comments}</b> : null, comments ? `Comments · ${comments} open (C for a new one)` : 'Comments (C for a new one)')}
          {button('Video', <IconNotes size={20}/>, shows('video'), ws.showVideo, warnings ? <b className="strip-count">{warnings}</b> : null,
            warnings ? `Video · ${warnings} to look at` : 'Video: brief, title and end card')}
        </>
      )}
      <span className="strip-line"/>
      <button type="button" className="strip-btn strip-hide" aria-label={ws.sideOpen ? 'Hide panel' : 'Show panel'} title={ws.sideOpen ? 'Hide panel' : 'Show panel'} aria-expanded={ws.sideOpen} onClick={() => ws.setSideOpen(!ws.sideOpen)}><IconPanel size={20}/></button>
    </div>
  );
};

// Narrow windows: Chat, the properties or the library, one at a time.
export const SideTabs: React.FC<{ws: Workspace; selected: boolean}> = ({ws, selected}) => {
  const chat = ws.side === 'chat' && !ws.onLibrary;
  const tab = (id: string, name: string, on: boolean, press: () => void) => (
    <button type="button" className={`ws-tab ws-tab-${id} ${on ? 'on' : ''}`} aria-pressed={on} onClick={press}><span>{name}</span></button>
  );
  return (
    <div className="ws-sidetabs" role="group" aria-label="Panel">
      {tab('chat', 'Chat', chat, ws.showChat)}
      {tab('props', 'Properties', !chat && !ws.onLibrary, () => (selected ? ws.showItem({asked: true}) : ws.showVideo()))}
      {tab('media', 'Media', ws.onLibrary, () => ws.showLibrary())}
    </div>
  );
};

// Where Instagram's own buttons and caption cover a Reel (12% top, 15% right, 20% bottom, 6% left), and the frame's
// centre lines. Over the player, taking no clicks.
export const SafeGuides: React.FC = () => (
  <div className="safe" aria-hidden="true">
    <div className="safe-box" data-safe-guides>
      <span className="safe-label">Safe area</span>
    </div>
    <div className="safe-center" />
  </div>
);

type FrameProps = {
  edit: EditDoc;
  rules: readonly SourceRule[];
  showPixels?: boolean;
  clipSize?: VideoSize;
  onResize: (format: VideoFormat) => void;
  guides: boolean;
  onGuides: () => void;
};

function FrameOptions({edit, rules, clipSize, onResize, close}: FrameProps & {close: () => void}) {
  const [format, choose] = useState<VideoFormat>(() => formatForSize(edit));
  const result = resizeVideo(edit,format,rules);
  const size = videoSize(format);
  return <div className="frame-options">
    <div className="card-note"><b>Canvas</b><span>{edit.width} × {edit.height} · {edit.fps} fps</span></div>
    <FormatSelect label="Canvas format" value={format} onChange={choose}/>
    <PixelFields size={size} onChange={choose}/>
    {clipSize && validFormat(clipSize) && <button type="button" className="frame-match"
      onClick={() => choose(formatForSize(clipSize))}>Match current clip · {clipSize.width} × {clipSize.height}</button>}
    {validFormat(format) && result.problem && <span role="alert">{result.problem}</span>}
    <button type="button" className="frame-apply" disabled={result.edit===edit}
      onClick={() => {onResize(format);close();}}>Apply size</button>
  </div>;
}

export const FrameMenu: React.FC<FrameProps> = props => (
  <Menu label="Frame" name={'Frame '+aspect(props.edit)} title={props.showPixels ? 'Frame size' : 'Frame size and safe area'} className="tb-btn tb-frame"
    button={<><i className="tb-ratio" style={{aspectRatio:props.edit.width+' / '+props.edit.height}}/>
      <span>{props.showPixels ? props.edit.width+' × '+props.edit.height : aspect(props.edit)}</span><IconChevron/></>}>
    {close => (
      <>
        <FrameOptions {...props} close={close}/>
        {!props.showPixels && <button type="button" className="card-row ws-guides-btn" role="switch" aria-checked={props.guides} aria-label="Safe-area guides" onClick={props.onGuides}>
          <IconSafe/><span>Safe area</span><i className="switch"/>
        </button>}
      </>
    )}
  </Menu>
);

// The size of the video on the stage: 1 fits it, and more than that scrolls.
export const ZOOMS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
export const CanvasZoom: React.FC<{zoom: number; onZoom: (zoom: number) => void}> = ({zoom, onZoom}) => {
  const at = ZOOMS.indexOf(zoom);
  return (
    <div className="tb-group" role="group" aria-label="Preview size">
      <button type="button" className="tb-btn" aria-label="Smaller preview" title="Smaller preview" disabled={at <= 0} onClick={() => onZoom(ZOOMS[at - 1])}><IconZoomOut/></button>
      <select className="tb-btn tb-zoom" aria-label="Preview size" title="Preview size" value={zoom} onChange={(e) => onZoom(Number(e.target.value))}>
        {ZOOMS.map((z) => <option key={z} value={z}>{z === 1 ? 'Fit' : `${z * 100}%`}</option>)}
      </select>
      <button type="button" className="tb-btn" aria-label="Larger preview" title="Larger preview" disabled={at === ZOOMS.length - 1} onClick={() => onZoom(ZOOMS[at + 1])}><IconZoomIn/></button>
    </div>
  );
};
