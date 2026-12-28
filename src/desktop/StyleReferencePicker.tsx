import React, {useEffect, useRef, useState} from 'react';
import type {DesktopReference} from '../../shared/desktopAgent.ts';
import {maxReferenceStills, quickReferenceStills} from '../../shared/storyboard.ts';
import type {DesktopMedia, DesktopVideo} from '../../shared/desktopLibrary.ts';
import {ACCEPT} from '../newProject.ts';
import {desktopApi} from './api.ts';
import {filename} from './library.ts';

type Props = {
  project: string;
  usedSources: ReadonlySet<string>;
  cuts: Pick<DesktopVideo, 'id' | 'title'>[];
  enabled: boolean;
  allowFrames: boolean;
  local?: boolean;
  value?: DesktopReference;
  needsReference: boolean;
  importing: boolean;
  onImport: (busy: boolean) => void;
  onChange: (reference?: DesktopReference) => void;
};

export function StyleReferencePicker({project, usedSources, cuts, enabled, allowFrames, local, value, importing, needsReference,
  onImport, onChange}: Props): React.ReactElement {
  const [files, setFiles] = useState<DesktopMedia[]>([]);
  const [issue, setIssue] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    pending.current = abort;
    setIssue('');
    void desktopApi.media(project, abort.signal).then(rows => {
      if (!abort.signal.aborted) setFiles(rows);
    }).catch(() => {
      if (!abort.signal.aborted) setIssue('Couldn’t load imported videos. Try reopening this request.');
    });
    return () => pending.current?.abort();
  }, [enabled, project]);

  const eligible = (row: DesktopMedia) => row.projectId === project && !row.missing && !row.unverified &&
    !row.protected && !usedSources.has(row.src);
  async function add(file: File): Promise<void> {
    pending.current?.abort();
    const abort = new AbortController();
    pending.current = abort;
    onImport(true);
    setIssue('');
    try {
      const {mediaId} = await desktopApi.importMedia(project, file, abort.signal);
      const rows = await desktopApi.media(project, abort.signal);
      if (abort.signal.aborted) return;
      setFiles(rows);
      if (!rows.some(row => row.id === mediaId && eligible(row))) {
        setIssue('This file is in Library but isn’t available as a reference.');
        return;
      }
      onChange({kind:'file', id:mediaId, frames:false});
    } catch (error) {
      if (!abort.signal.aborted) setIssue(error instanceof Error ? error.message : 'Couldn’t import this video.');
    } finally {
      if (!abort.signal.aborted) onImport(false);
    }
  }
  const available = files.filter(eligible);
  const selected = value?.kind === 'file' ? available.find(item => item.id === value.id) : undefined;
  const title = selected ? filename(selected) : cuts.find(item => item.id === value?.id)?.title;
  const option = value?.kind === 'file' ? 'file:' + value.id : value?.id ?? '';
  return <>
    <div className="cue-reference">
      <label>
        Reference video
        <select aria-label="Reference video" title={title ?? 'Choose an imported video or saved edit to guide this request'} disabled={!enabled || importing}
          value={needsReference ? 'choose' : option}
          onChange={event => {
            const id = event.target.value;
            setIssue('');
            if (!id) onChange();
            else if (id.startsWith('file:')) onChange({kind:'file', id:id.slice(5), frames:false});
            else onChange({kind:'cut', id});
          }}>
          {needsReference && <option value="choose" disabled>Choose a video…</option>}
          <option value="">None</option>
          {value && !title && <option value={option} disabled>Unavailable</option>}
          {!!available.length && <optgroup label="Imported videos">
            {available.map(item => <option key={item.id} value={'file:' + item.id}>{filename(item)} · {item.duration.toFixed(1)} s</option>)}
          </optgroup>}
          {!!cuts.length && <optgroup label="Saved Cue edits">
            {cuts.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </optgroup>}
        </select>
      </label>
      <input hidden ref={picker} type="file" accept={ACCEPT} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void add(file);
      }}/>
      <button type="button" className="cue-pill" disabled={!enabled || importing} onClick={() => picker.current?.click()}
        title="Borrow timing or visual details from a video. It stays off the timeline.">
        {importing ? 'Importing…' : 'Add reference…'}
      </button>
    </div>
    {enabled && issue && <p className="cue-chat-error" role="alert">{issue}</p>}
    {!local && value?.kind === 'file' && <>
      <div className="cue-choices">
        <label title="Share selected images from this reference with the model for this request.">
          <input type="checkbox" aria-label="Reference stills" checked={!!value.frames} disabled={!allowFrames || importing}
          onChange={event => onChange({...value, frames:event.target.checked})}/>Reference stills</label>
      </div>
      {value.frames && <div className="cue-reference-detail" role="group" aria-label="Reference coverage">
        <button type="button" disabled={!allowFrames || importing} aria-pressed={value.frames === true}
          title="Sample the beginning, middle and end for a quick look at the style."
          onClick={() => onChange({...value, frames:true})}>Quick sample<small>Up to {quickReferenceStills} stills</small></button>
        <button type="button" disabled={!allowFrames || importing} aria-pressed={value.frames === 'detail'}
          title="Cover more cuts and compare movement within shots. More images can take longer and use more tokens."
          onClick={() => onChange({...value, frames:'detail'})}>Motion detail<small>Up to {maxReferenceStills} stills</small></button>
      </div>}
      <p className="cue-chat-caption">{!value.frames ?
        'Cue measures cuts, movement, color and caption layout locally. Add stills to show the model the reference.' :
        value.frames === 'detail' ? 'See more cuts and movement within shots. This can take longer and use more tokens.' :
          'Sample the beginning, middle and end to show framing and typography.'} Stills can show faces and words.</p>
    </>}
  </>;
}
