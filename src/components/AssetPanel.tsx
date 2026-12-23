// The editor's left panel: footage, text presets and the video's text style, one tab each.
import React, {useState} from 'react';
import {clipAtFrame} from '../../shared/texts.ts';
import {STYLE_NAMES, type EditDoc, type MediaInfo, type StyleName, type TextKind} from '../../shared/types.ts';
import {lookFor, type Look} from '../../remotion/styles.ts';
import type {SourceRange} from '../mediaEdit.ts';
import type {Update} from './EditView.tsx';
import {MediaBin} from './MediaBin.tsx';
import {SubtitleFiles} from './SubtitleFiles.tsx';
import {IconMedia, IconPlus, IconSparkle, IconStyle, IconText} from './icons.tsx';

type Tab = 'media' | 'text' | 'styles';

type Props = {
  importVideos: React.RefObject<(() => void) | null>;
  project: string;
  edit: EditDoc;
  frame: number;
  media: MediaInfo[];
  unreadable?: string[];
  proxyMsg: string | null;
  selectedId?: string;
  onPreview?: () => void;
  onAdd: (m: MediaInfo | import('../batchEdit.ts').BatchRequest, range?: SourceRange) => void;
  onProxies: () => void;
  onRefresh: () => void;
  onAddText: (kind: TextKind, clipId?: string) => void;
  onAddCaption: () => void; // a caption at the playhead, typing open (the T key)
  onStyle: (s: StyleName) => void;
  onFirstCut: () => void;
  update: Update; // a subtitle file's captions, added in one step
};

const loadTab = (): Tab => {
  try {
    const t = localStorage.getItem('studio.assetTab');
    return t === 'text' || t === 'styles' ? t : 'media';
  } catch {
    return 'media';
  }
};

// A look's part shrunk to a tile: its family, weight and case at `size` px, letter spacing scaled with it.
const mini = (s: React.CSSProperties, size: number, extra?: React.CSSProperties): React.CSSProperties => {
  const f = typeof s.fontSize === 'number' ? s.fontSize : 40;
  const k = size / f;
  return {
    fontFamily: s.fontFamily, fontWeight: s.fontWeight, fontStyle: s.fontStyle, textTransform: s.textTransform,
    fontSize: size, lineHeight: typeof s.lineHeight === 'number' ? Math.max(0.9, s.lineHeight) : 1.12,
    letterSpacing: typeof s.letterSpacing === 'number' ? s.letterSpacing * k : undefined, color: '#fff', ...extra,
  };
};

const Sample: React.FC<{kind: TextKind | 'opening'; look: Look}> = ({kind, look}) => {
  if (kind === 'label') {
    return (
      <span className="tp-sample">
        <span style={mini(look.time, 15)}>9:57 am</span>
        <span style={mini(look.activity, 15)}>walking in</span>
      </span>
    );
  }
  if (kind === 'caption') {
    return (
      <span className="tp-sample" style={mini(look.caption, 15)}>
        the <span style={{color: (look.highlight.color as string) ?? '#FFE14D'}}>best</span> part
      </span>
    );
  }
  if (kind === 'bubble') return <span className="tp-bubble">outfit check!</span>;
  if (kind === 'popup') {
    return (
      <span className="tp-popup">
        <span className="tp-popup-bar">Reminder</span>
        <span className="tp-popup-text">leg day :(</span>
        <span className="tp-popup-btn">OK</span>
      </span>
    );
  }
  if (kind === 'end') return <span className="tp-sample" style={mini(look.end, 15)}>follow for more!</span>;
  return (
    <span className="tp-sample tp-left">
      <span style={mini(look.title, 22, {whiteSpace: 'pre-line'})}>{'day in\nmy life'}</span>
      <span style={mini(look.sub, 10, {marginTop: 4, opacity: 0.85})}>as a swe intern</span>
    </span>
  );
};

export const AssetPanel: React.FC<Props> = ({importVideos, project, edit, frame, selectedId, onPreview, media, unreadable, proxyMsg, onAdd, onProxies, onRefresh, onAddText, onAddCaption, onStyle, onFirstCut, update}) => {
  const [tab, setTab] = useState<Tab>(() => edit.clips.length ? loadTab() : 'media');
  const picker = React.useRef<HTMLInputElement>(null);
  React.useImperativeHandle(importVideos, () => () => {
    setTab('media');
    picker.current?.click();
  }, []);
  const pick = (t: Tab) => {
    setTab(t);
    try {
      localStorage.setItem('studio.assetTab', t);
    } catch {}
  };
  const look = lookFor(edit.style);
  const at = clipAtFrame(edit, frame);
  const hasOpening = edit.texts.some((t) => t.kind === 'title' && !t.clip);
  const hasEnd = edit.texts.some((t) => t.kind === 'end');
  const atClip = at ? `on clip ${edit.clips.findIndex((c) => c.id === at.clip.id) + 1}` : 'no clip at the playhead';

  const tiles: {kind: TextKind | 'opening'; name: string; hint: string; off?: string; add: () => void}[] = [
    {kind: 'label', name: 'Label', hint: `Time and what you're doing, ${atClip}`, off: at ? undefined : 'Move the playhead over a clip first', add: () => at && onAddText('label', at.clip.id)},
    {kind: 'caption', name: 'Caption', hint: `A line of words, ${atClip}`, off: at ? undefined : 'Move the playhead over a clip first', add: () => at && onAddText('caption', at.clip.id)},
    {kind: 'bubble', name: 'Bubble', hint: `A chat bubble, ${atClip}`, off: at ? undefined : 'Move the playhead over a clip first', add: () => at && onAddText('bubble', at.clip.id)},
    {kind: 'popup', name: 'Popup', hint: `A reminder a cursor clicks away, ${atClip}`, off: at ? undefined : 'Move the playhead over a clip first', add: () => at && onAddText('popup', at.clip.id)},
    {kind: 'title', name: 'Title here', hint: `A big title from the start of the clip at the playhead`, off: at ? undefined : 'Move the playhead over a clip first', add: () => at && onAddText('title', at.clip.id)},
    {kind: 'opening', name: 'Opening title', hint: 'The title over the first seconds', off: hasOpening ? 'This video has its opening title' : undefined, add: () => onAddText('title')},
    {kind: 'end', name: 'End card', hint: 'The last seconds', off: hasEnd ? 'This video has its end card' : undefined, add: () => onAddText('end')},
  ];

  return (
    <aside className="assets">
      <nav className="asset-tabs" role="tablist">
        {([
          ['media', 'Media', <IconMedia key="i" size={18} />],
          ['text', 'Text', <IconText key="i" size={18} />],
          ['styles', 'Styles', <IconStyle key="i" size={18} />],
        ] as const).map(([t, name, icon]) => (
          <button key={t} role="tab" aria-selected={tab === t} className={`asset-tab ${tab === t ? 'on' : ''}`} onClick={() => pick(t)}>
            {icon}
            <span>{name}</span>
          </button>
        ))}
      </nav>
      <div className="asset-body">
        <div hidden={tab !== 'media'}>
            {media.length && !edit.clips.length ? (
              <button className="ai-card" onClick={onFirstCut} title="Ask the selected model for a first cut based on your footage and brief">
                <IconSparkle size={16} />
                <b>Suggest a first cut</b>
              </button>
            ) : null}
            <MediaBin picker={picker} unreadable={unreadable} selected={edit.clips.find(c => c.id === selectedId)} used={new Set(edit.clips.map(c => c.src))} onPreview={onPreview} project={project} media={media} proxyMsg={proxyMsg} onAdd={onAdd} onProxies={onProxies} onRefresh={onRefresh} />
        </div>
        {tab === 'text' ? (
          <div className="presets">
            <button className="preset-default" onClick={onAddCaption} disabled={!edit.clips.length} title="A caption at the playhead, ready to type (T)">
              <span className="preset-plus"><IconPlus size={14} /></span>
              <span>
                <b>Add text</b>
                <span className="muted small">at the playhead · T</span>
              </span>
            </button>
            <SubtitleFiles project={project} edit={edit} update={update} />
            <div className="panel-title">Kinds, in this video's style</div>
            <div className="preset-grid">
              {tiles.map((x) => (
                <button key={x.name} className={`preset k-${x.kind === 'opening' ? 'title' : x.kind}`} onClick={x.add} disabled={!!x.off} title={x.off ?? x.hint}>
                  <span className="preset-face">
                    <Sample kind={x.kind} look={look} />
                  </span>
                  <span className="preset-name">{x.name}</span>
                </button>
              ))}
            </div>
          </div>
        ) : tab === 'styles' ? (
          <div className="presets">
            <div className="panel-title">Text style for the whole video</div>
            <div className="style-grid">
              {STYLE_NAMES.map((s) => {
                const l = lookFor(s);
                const on = (edit.style ?? 'clean') === s;
                return (
                  <button key={s} className={`style-tile ${on ? 'on' : ''}`} onClick={() => onStyle(s)} aria-pressed={on} title={`Use the ${s} style`}>
                    <span className="style-face">
                      <span style={mini(l.title, 19, {whiteSpace: 'pre-line'})}>{'day in\nmy life'}</span>
                      <span className="style-label">
                        <span style={mini(l.time, 10)}>9:57 am</span>
                        <span style={mini(l.activity, 10)}>walking in</span>
                      </span>
                    </span>
                    <span className="preset-name">{s}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </aside>
  );
};
