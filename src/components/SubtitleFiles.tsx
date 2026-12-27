import {hasContent} from '../../shared/types.ts';
// The library's subtitle files (Captions): the cut's captions out as SRT or WebVTT, and a file's captions in after a
// preview. Files are read and made in the browser; nothing is uploaded.
import React, {useEffect, useId, useMemo, useRef, useState} from 'react';
import {styleNewItems} from '../../shared/desktopStyle.ts';
import type {EditDoc} from '../../shared/types.ts';
import {SubtitleError, appendCaptions, captionCues, formatSubtitles, placeSubtitles, plural, readSubtitleFile, timelineKey, type ParsedSubtitles, type SubtitleFormat} from '../subtitles.ts';
import type {Update} from './EditView.tsx';
import '../subtitles.css';

type Props = {project: string; edit: EditDoc; update: Update};
type Review = {name: string; timeline: string; parsed: ParsedSubtitles}; // timeline: the cut it was checked against
type Notice = {text: string; error?: boolean};

const PREVIEWS = 3;
const FORMATS: {format: SubtitleFormat; name: string; type: string}[] = [
  {format: 'srt', name: 'SRT', type: 'application/x-subrip'},
  {format: 'vtt', name: 'VTT', type: 'text/vtt'},
];

export const SubtitleFiles: React.FC<Props> = ({project, edit, update}) => {
  const [review, setReview] = useState<Review | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const titleId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const lastRead = useRef(0); // only the latest file picked may show its preview
  const captions = useMemo(() => captionCues(edit), [edit]);
  const timeline = useMemo(() => timelineKey(project, edit), [project, edit]);
  const placement = useMemo(() => (review ? placeSubtitles(review.parsed, edit) : null), [review, edit]);
  const stale = !!review && review.timeline !== timeline;

  useEffect(() => () => {
    lastRead.current++;
  }, []);
  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  const readFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    const read = ++lastRead.current;
    setReview(null);
    setNotice({text: `Reading ${file.name}…`});
    try {
      const parsed = await readSubtitleFile(file);
      if (read !== lastRead.current) return;
      setReview({name: file.name, timeline, parsed});
      setNotice(null);
    } catch (error) {
      if (read !== lastRead.current) return;
      setNotice({text: error instanceof SubtitleError ? error.message : 'This file couldn’t be read. Choose it again.', error: true});
    }
  };

  // A keyboard press (detail 0) keeps its place in the panel; after a click the keys are the editor's.
  const closeReview = (event: React.MouseEvent): void => {
    setReview(null);
    if (event.detail === 0) importButton.current?.focus();
  };

  const addCaptions = (event: React.MouseEvent): void => {
    if (!review || !placement?.cues.length) return;
    let added = false;
    update((current) => {
      if (timelineKey(project, current) !== review.timeline) return current;
      added = true;
      return styleNewItems(current, appendCaptions(current, placement.cues));
    });
    if (!added) return;
    closeReview(event);
    setNotice({text: `Added ${plural(placement.cues.length, 'caption')}. One undo removes them all.`});
  };

  const download = (format: SubtitleFormat, type: string): void => {
    const name = `${project}.${format}`;
    const url = URL.createObjectURL(new Blob([formatSubtitles(captions, edit.fps, format)], {type: `${type};charset=utf-8`}));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice({text: `${plural(captions.length, 'caption')} in ${name}`});
  };

  const count = placement?.cues.length ?? 0;
  const status = !review ? notice?.text
    : stale ? 'The timeline changed since this preview.'
    : count ? `${plural(count, 'caption')} ready from ${review.name}` : `Nothing to add from ${review.name}`;
  const tone = stale ? 'warn' : !review && notice?.error ? 'error' : '';

  return (
    <section
      className="subtitles"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        // Enter and Space press the button reached with Tab, not the editor's shortcuts.
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
      }}
    >
      <div className="panel-title" id={titleId}>Subtitle files</div>
      <div className="subtitles-actions">
        <button ref={importButton} onClick={() => picker.current?.click()} disabled={!hasContent(edit)} title={hasContent(edit) ? 'Import captions from an SRT or WebVTT file' : 'Add a clip first'}>
          Import
        </button>
        {FORMATS.map(({format, name, type}) => (
          <button key={format} onClick={() => download(format, type)} disabled={!captions.length} aria-label={`Download ${name}`} title={captions.length ? `Download ${plural(captions.length, 'caption')} as ${project}.${format}` : 'No captions on screen to download'}>
            {name}
          </button>
        ))}
      </div>
      <input
        hidden
        type="file"
        accept=".srt,.vtt,text/vtt,application/x-subrip"
        ref={picker}
        onChange={(event) => {
          void readFile(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      <div className={`subtitles-status ${tone}`} role="status">{status}</div>
      {review && placement ? (
        <div className="subtitles-review" role="group" aria-label="Captions to import">
          {!stale && count ? (
            <ol>
              {placement.cues.slice(0, PREVIEWS).map((cue, i) => (
                <li key={i}>
                  <time>{(cue.from / edit.fps).toFixed(2)}s</time>
                  <span>{cue.text}</span>
                </li>
              ))}
            </ol>
          ) : null}
          {!stale && count > PREVIEWS ? <span className="muted small">and {count - PREVIEWS} more</span> : null}
          {!stale && placement.warnings.length ? (
            <ul>{placement.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
          ) : null}
          <div className="subtitles-actions">
            <button onClick={closeReview}>Cancel</button>
            {stale ? (
              <button className="primary" onClick={() => setReview({...review, timeline})}>Refresh preview</button>
            ) : (
              <button className="primary" onClick={addCaptions} disabled={!count}>Add {plural(count, 'caption')}</button>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
};
