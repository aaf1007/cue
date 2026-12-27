import {hasContent} from '../../shared/types.ts';
// The library's pictures: the creator's own, ones found on Wikimedia Commons and ones made with AI. A press puts one at the
// playhead.
import React, {useEffect, useRef, useState} from 'react';
import {SHAPES, pictureName, type PictureFile, type Shape} from '../../shared/cards.ts';
import type {EditDoc, TextItem} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import {importPicture, pictureFields, useTask, type Maker, type Pictures, type Search} from '../pictures.ts';
import {IconSearch} from './icons.tsx';
import '../pictures.css';

export type ImagesPart = 'own' | 'search' | 'make';
const PARTS: [part: ImagesPart, name: string][] = [['own', 'Yours'], ['search', 'Search'], ['make', 'AI']];

type Props = {
  project: string;
  edit: EditDoc;
  part: ImagesPart;
  onPart: (part: ImagesPart) => void;
  pictures: Pictures;
  search: Search;
  maker: Maker;
  onAdd: (item: Partial<TextItem> & Pick<TextItem, 'kind'>) => void;
};

export const ImagesPanel: React.FC<Props> = ({project, edit, part, onPart, pictures, search, maker, onAdd}) => {
  const picker = useRef<HTMLInputElement>(null);
  const {busy, error, run} = useTask();
  const [over, setOver] = useState(false);
  const empty = !hasContent(edit);
  const add = (picture: PictureFile) => onAdd({kind: 'picture', ...pictureFields(picture), ...(picture.whole ? {edge: 'sticker'} : {})});
  // One that comes while the creator is somewhere else is kept, and leaves the video as it is.
  const here = useRef(true);
  useEffect(() => () => void (here.current = false), []);
  const keep = (picture: PictureFile) => {
    pictures.add(picture);
    if (here.current) add(picture);
  };
  // One picture goes straight on the video; of several, the creator picks.
  const importAll = (files: File[]) => run(async (signal) => {
    onPart('own');
    for (const file of files) {
      const picture = await importPicture(project, file, signal).catch((failure: Error) => {
        throw new Error(`${file.name} · ${failure.message}`);
      });
      if (files.length === 1) keep(picture);
      else pictures.add(picture);
    }
  });
  return (
    <div className={`presets images ${over ? 'over' : ''}`} data-images
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node | null) || setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void importAll([...e.dataTransfer.files]);
      }}>
      <div className="seg sound-parts" role="group" aria-label="Pictures">
        {PARTS.map(([one, name]) => <button key={one} type="button" aria-pressed={part === one} onClick={() => onPart(one)}>{name}</button>)}
      </div>
      {part === 'search' ? <Found search={search} empty={empty} onUse={keep} /> : part === 'make' ? <Make maker={maker} onUse={keep} /> : (
        <>
          <input ref={picker} hidden multiple type="file" accept="image/*,.heic,.heif" onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            void importAll(files);
          }} />
          <button type="button" className="big-add" disabled={busy} title="JPEG, PNG, HEIC, WebP, GIF or TIFF. You can also drop them here." onClick={() => picker.current?.click()}>{busy ? 'Adding…' : 'Add pictures'}</button>
          {error || pictures.error ? <p role="alert" className="bin-error">{error || pictures.error}</p> : null}
          {pictures.all?.length ? (
            <>
              <h3>In this project</h3>
              <div className="picture-grid">
                {pictures.all.map((picture) => {
                  const name = pictureName(picture.src);
                  return (
                    <button key={picture.src} type="button" className="picture-tile" data-picture={picture.src} disabled={empty} aria-label={`Add ${name} at the playhead`} title={empty ? 'Add a clip first' : `${name}, at the playhead`} onClick={() => add(picture)}>
                      <img src={mediaUrl(project, picture.src)} alt="" loading="lazy" />
                    </button>
                  );
                })}
              </div>
            </>
          ) : pictures.all ? <p className="muted small">Pictures go on top of the video. Drop some here, from your phone or your computer.</p> : null}
        </>
      )}
    </div>
  );
};

const Found: React.FC<{search: Search; empty: boolean; onUse: (picture: PictureFile) => void}> = ({search, empty, onUse}) => {
  const [words, setWords] = useState(search.asked);
  const {found, busy, error, taking} = search;
  return (
    <>
      <form className="picture-search" role="search" onSubmit={(e) => {
        e.preventDefault();
        search.look(words);
      }}>
        <IconSearch size={16} />
        <input type="search" aria-label="Search for pictures" placeholder="Search for pictures" value={words} onChange={(e) => setWords(e.target.value)} />
      </form>
      {error ? <p role="alert" className="bin-error">{error}</p> : null}
      {busy && !found ? <p className="muted small" role="status">Searching…</p> : null}
      {found && !found.length ? <p className="muted small">No pictures of “{search.asked}”. Try fewer or simpler words.</p> : null}
      {found?.length ? (
        <div className={`picture-grid ${busy ? 'loading' : ''}`}>
          {found.map(({id, name, by, license, thumb}) => (
            <button key={id} type="button" className={`picture-tile ${taking === id ? 'taking' : ''}`} data-found={id} disabled={empty || taking !== null} aria-label={`Add ${name} by ${by} at the playhead`} title={`${name}\n${by} · ${license}`} onClick={() => search.take(id, onUse)}>
              <img src={thumb} alt="" loading="lazy" referrerPolicy="no-referrer" />
              <span>{taking === id ? 'Adding…' : by}</span>
            </button>
          ))}
        </div>
      ) : null}
      {found && search.more ? <button type="button" className="big-add" disabled={busy} onClick={search.lookOn}>{busy ? 'Searching…' : 'More'}</button> : null}
      <p className="muted small">From Wikimedia Commons. Each has its own license, and most ask you to credit the author. Select a picture on the video to copy its credit.</p>
    </>
  );
};

const Make: React.FC<{maker: Maker; onUse: (picture: PictureFile) => void}> = ({maker, onUse}) => {
  const [words, setWords] = useState('');
  const [shape, setShape] = useState<Shape>('square');
  const [cut, setCut] = useState(false);
  const {busy, error} = maker;
  return (
    <form className="picture-make" onSubmit={(e) => {
      e.preventDefault();
      if (words.trim()) maker.make(words, shape, cut, onUse);
    }}>
      <label className="field tall"><span>What it shows</span><textarea rows={4} maxLength={1500} value={words} placeholder="A steaming bowl of ramen, seen from above" onChange={(e) => setWords(e.target.value)} /></label>
      <label className="field"><span>Shape</span>
        <select value={shape} onChange={(e) => setShape(e.target.value as Shape)}>{Object.entries(SHAPES).map(([one, name]) => <option key={one} value={one}>{name}</option>)}</select>
      </label>
      <label className="field check"><span>Without its background</span><input type="checkbox" checked={cut} onChange={(e) => setCut(e.target.checked)} /></label>
      {busy ? <button type="button" className="big-add" onClick={maker.stop}>Making it… Stop</button> : <button type="submit" className="big-add" disabled={!words.trim()}>Make picture</button>}
      {error ? <p role="alert" className="bin-error">{error}</p> : null}
      <p className="muted small">Codex makes it, on your own account. Only what you type here is sent.</p>
    </form>
  );
};
