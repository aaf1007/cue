import {hasContent} from '../../shared/types.ts';
import {recordingSources} from '../../shared/visuals.ts';
// The library, left: footage, pictures, sounds and music, captions, text presets, overlays, effects, transitions and the
// video's text style,
// one tab each on a rail.
import React from 'react';
import {picturesOf} from '../../shared/cards.ts';
import type {SoundFile} from '../../shared/sounds.ts';
import {withMusic} from '../../shared/soundtrack.ts';
import {clipAtFrame} from '../../shared/texts.ts';
import {STYLE_NAMES, type EditDoc, type MediaInfo, type StyleName, type TextItem, type TextKind} from '../../shared/types.ts';
import {lookFor, type Look} from '../../remotion/styles.ts';
import type {SourceRange} from '../mediaEdit.ts';
import {useMaker, usePictures, useSearch} from '../pictures.ts';
import type {LibraryTab, Workspace} from '../workspace.ts';
import type {Update} from './EditView.tsx';
import {AutoCaptions, useAutoCaptions} from './AutoCaptions.tsx';
import {EffectsPanel} from './EffectsPanel.tsx';
import {ImagesPanel, type ImagesPart} from './ImagesPanel.tsx';
import {MediaBin} from './MediaBin.tsx';
import {OverlaysPanel} from './OverlaysPanel.tsx';
import {SoundsPanel} from './SoundsPanel.tsx';
import {SoundtrackPanel, useAudioImport} from './SoundtrackPanel.tsx';
import {SubtitleFiles} from './SubtitleFiles.tsx';
import {TransitionsPanel} from './TransitionsPanel.tsx';
import {mini} from './tileText.ts';
import type {PlayUnder} from './VoiceRecorder.tsx';
import {IconCaptions, IconCheck, IconEffects, IconImages, IconMedia, IconOverlays, IconSounds, IconStyle, IconText, IconTransition} from './icons.tsx';

const TABS: [id: LibraryTab, name: string, icon: React.ReactNode][] = [
  ['media', 'Media', <IconMedia size={20}/>],
  ['images', 'Images', <IconImages size={20}/>],
  ['sounds', 'Sounds', <IconSounds size={20}/>],
  ['captions', 'Captions', <IconCaptions size={20}/>],
  ['text', 'Text', <IconText size={20}/>],
  ['overlays', 'Overlays', <IconOverlays size={20}/>],
  ['effects', 'Effects', <IconEffects size={20}/>],
  ['transitions', 'Transitions', <IconTransition size={20}/>],
  ['styles', 'Styles', <IconStyle size={20}/>],
];

type Props = {
  ws: Workspace;
  tabIcon?: (tab: LibraryTab) => React.ReactNode;
  importVideos: React.RefObject<(() => void) | null>;
  project: string;
  edit: EditDoc;
  frame: number;
  cut: number; // the cut the transitions are for (TransitionsPanel)
  onPlayCut: (id: string) => void;
  onPlayShot: (id: string) => void;
  onShowShot: (id: string) => void;
  media: MediaInfo[];
  unreadable?: string[];
  preparing: boolean;
  selectedId?: string;
  onPreview?: () => void;
  onAdd: (m: MediaInfo | import('../batchEdit.ts').BatchRequest, range?: SourceRange) => void;
  onProxies: () => void;
  onRefresh: () => void;
  onAddText: (kind: TextKind, clipId?: string) => void;
  onAddCaption: () => void; // a caption at the playhead, typing open (the T key)
  onDraw: () => void;
  onAddLaid: (item: Partial<TextItem> & Pick<TextItem, 'kind'>) => void; // a card or a picture, at the playhead
  onAddSound: (file: SoundFile, frame?: number) => void; // at the playhead, unless a frame is given
  under: PlayUnder; // what a voiceover is recorded over
  onStyle: (s: StyleName) => void;
  update: Update; // a subtitle file's captions, added in one step
  endGroup: () => void;
};

type Tile = {kind: TextKind | 'opening'; name: string; hint: string; off?: string; add: () => void};

const Sample: React.FC<{kind: Tile['kind']; look: Look}> = ({kind, look}) => {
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

export const AssetPanel: React.FC<Props> = ({ws, tabIcon, importVideos, project, edit, frame, cut, onPlayCut, onPlayShot, onShowShot, selectedId, onPreview, media, unreadable, preparing, onAdd, onProxies, onRefresh, onAddText, onAddCaption, onDraw, onAddLaid, onAddSound, under, onStyle, update, endGroup}) => {
  const tab = ws.library;
  const tabs = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    tabs.current?.querySelector('.on')?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  }, [tab]);
  const picker = React.useRef<HTMLInputElement>(null);
  React.useImperativeHandle(importVideos, () => () => picker.current?.click(), []);
  // Here, so another tab doesn't stop an import.
  const music = useAudioImport(project, 'soundtrack', (file) => update((doc) => withMusic(doc, file)));
  const sounds = useAudioImport(project, 'sounds', (file) => onAddSound(file));
  const pictures = usePictures(project, tab === 'images', picturesOf(edit.texts).map(({src}) => src));
  const search = useSearch(project);
  const maker = useMaker(project);
  const [images, showImages] = React.useState<ImagesPart>('own');
  const auto = useAutoCaptions(project, edit, update, media);
  const look = lookFor(edit.style);
  const at = clipAtFrame(edit, frame);
  const picked = edit.clips.findIndex((c) => c.id === selectedId);
  const shot = picked >= 0 ? picked : edit.clips.findIndex((c) => c.id === at?.clip.id); // the one the effects are for
  const atClip = at ? `on clip ${edit.clips.findIndex((c) => c.id === at.clip.id) + 1}` : '';
  const onClip = (kind: TextKind, name: string, hint: string): Tile =>
    ({kind, name, hint: `${hint}, ${atClip}`, off: at ? undefined : 'Move the playhead over a clip first', add: () => at && onAddText(kind, at.clip.id)});
  const titles: Tile[] = [
    {kind: 'opening', name: 'Opening title', hint: 'The title over the first seconds', off: edit.texts.some((t) => t.kind === 'title' && !t.clip) ? 'This video has its opening title' : undefined, add: () => onAddText('title')},
    {kind: 'end', name: 'End card', hint: 'The last seconds', off: edit.texts.some((t) => t.kind === 'end') ? 'This video has its end card' : undefined, add: () => onAddText('end')},
  ];
  const words: Tile[] = [
    onClip('label', 'Label', "Time and what you're doing"),
    onClip('caption', 'Caption', 'A line of words'),
    onClip('bubble', 'Bubble', 'A chat bubble'),
    onClip('popup', 'Popup', 'A reminder a cursor clicks away'),
  ];
  const tiles = (list: Tile[]) => (
    <div className="preset-grid">
      {list.map((x) => (
        <button key={x.name} className="preset" onClick={x.add} disabled={!!x.off} title={x.off ?? x.hint}>
          <span className="preset-face"><Sample kind={x.kind} look={look} /></span>
          <span className="preset-name">{x.name}</span>
        </button>
      ))}
    </div>
  );
  const newCaption = <button className="big-add" onClick={onAddCaption} disabled={!hasContent(edit)} title="New caption at the playhead (T)">Add caption</button>;
  const captions = edit.texts.filter((t) => t.kind === 'caption').length;

  return (
    <aside className="assets">
      <nav ref={tabs} className="asset-tabs" role="tablist" aria-label="Library">
        {TABS.map(([id, name, icon]) => (
          <button key={id} role="tab" data-tab={id} aria-selected={tab === id} className={`asset-tab ${tab === id ? 'on' : ''}`} onClick={() => ws.showLibrary(id)}>
            {tabIcon?.(id) ?? icon}
            <span>{name}</span>
          </button>
        ))}
      </nav>
      <div className="asset-body">
        <div hidden={tab !== 'media'}>
          <MediaBin picker={picker} unreadable={unreadable} selected={edit.clips.find(c => c.id === selectedId)} used={recordingSources(edit)} onPreview={onPreview} project={project} media={media} preparing={preparing} onAdd={onAdd} onProxies={onProxies} onRefresh={onRefresh} />
        </div>
        {tab === 'images' ? (
          <ImagesPanel project={project} edit={edit} part={images} onPart={showImages} pictures={pictures} search={search} maker={maker} onAdd={onAddLaid} />
        ) : tab === 'overlays' ? (
          <OverlaysPanel edit={edit} onAdd={onAddLaid} onDraw={onDraw} />
        ) : tab === 'sounds' ? (
          <div className="presets">
            <div className="seg sound-parts" role="group" aria-label="Sounds">
              <button type="button" aria-pressed={ws.sounds === 'effects'} onClick={() => ws.showSounds('effects')}>Sounds</button>
              <button type="button" aria-pressed={ws.sounds === 'music'} onClick={() => ws.showSounds('music')}>Music</button>
            </div>
            {ws.sounds === 'music' ? <SoundtrackPanel project={project} edit={edit} update={update} endGroup={endGroup} music={music} />
              : <SoundsPanel project={project} edit={edit} imports={sounds} under={under} onAdd={onAddSound} />}
          </div>
        ) : tab === 'captions' ? (
          <div className="presets">
            <AutoCaptions edit={edit} job={auto} />
            <h3>{captions ? `${captions} caption${captions === 1 ? '' : 's'}` : 'By hand'}</h3>
            {newCaption}
            <SubtitleFiles project={project} edit={edit} update={update} />
          </div>
        ) : tab === 'text' ? (
          <div className="presets">
            <h3>Basic</h3>
            <button className="big-add heading" onClick={() => at && onAddText('title', at.clip.id)} disabled={!at} title={at ? 'A big title from the start of the clip at the playhead' : 'Move the playhead over a clip first'}>Add title</button>
            {newCaption}
            <h3>On a clip</h3>
            {tiles(words)}
            <h3>Whole video</h3>
            {tiles(titles)}
          </div>
        ) : tab === 'effects' ? (
          <EffectsPanel project={project} edit={edit} media={media} at={shot} update={update} endGroup={endGroup} onPlay={onPlayShot} onShow={onShowShot} />
        ) : tab === 'transitions' ? (
          <TransitionsPanel edit={edit} cut={cut} update={update} endGroup={endGroup} onPlay={onPlayCut} />
        ) : tab === 'styles' ? (
          <div className="presets">
            <h3>Text style</h3>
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
                      {on ? <i className="style-on"><IconCheck size={12}/></i> : null}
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
