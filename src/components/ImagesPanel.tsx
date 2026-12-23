// The library's pictures: the creator's own. A press puts one at the playhead.
import React, {useRef, useState} from 'react';
import {pictureName, type PictureFile} from '../../shared/cards.ts';
import type {EditDoc, TextItem} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import {importPicture, pictureFields, useTask, type Pictures} from '../pictures.ts';
import '../pictures.css';

type Props = {
  project: string;
  edit: EditDoc;
  pictures: Pictures;
  onAdd: (item: Partial<TextItem> & Pick<TextItem, 'kind'>) => void;
};

export const ImagesPanel: React.FC<Props> = ({project, edit, pictures, onAdd}) => {
  const picker = useRef<HTMLInputElement>(null);
  const {busy, error, run} = useTask();
  const [over, setOver] = useState(false);
  const empty = !edit.clips.length;
  const add = (picture: PictureFile) => onAdd({kind: 'picture', ...pictureFields(picture), ...(picture.whole ? {edge: 'sticker'} : {})});
  // One picture goes straight on the video; of several, the creator picks.
  const importAll = (files: File[]) => run(async (signal) => {
    let last: PictureFile | undefined;
    for (const file of files) {
      last = await importPicture(project, file, signal).catch((failure: Error) => {
        throw new Error(`${file.name} · ${failure.message}`);
      });
      pictures.add(last);
    }
    if (last && files.length === 1 && !empty) add(last);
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
    </div>
  );
};
