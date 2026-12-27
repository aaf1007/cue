import React, {useCallback, useEffect, useRef, useState} from 'react';
import {IconClose} from './icons.tsx';
import {createPortal} from 'react-dom';
import {exportName, readableSize, sharesSecond, type ExportFile} from '../../shared/exports.ts';
import {api, mediaUrl} from '../api.ts';
import '../exports.css';

type Props = {project: string; onClose: () => void};
type VideoProps = {src: string; name: string; onFail: () => void};

const parts: Intl.DateTimeFormatOptions = {year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit'};
const when = new Intl.DateTimeFormat(undefined, parts);
const precise = new Intl.DateTimeFormat(undefined, {...parts, fractionalSecondDigits: 3});
const keyOf = (item: ExportFile): string => `${item.file}:${item.at}`;

// A video error alone doesn't say whether the file is gone or only won't decode. Ask for one byte.
const canRead = (url: string): Promise<boolean> =>
  fetch(url, {headers: {Range: 'bytes=0-0'}, cache: 'no-store'}).then(response => {
    void response.body?.cancel().catch(() => {});
    return response.ok;
  }, () => false);

// Only the chosen export loads. Clearing its source on the way out stops the sound and the download.
export function ExportVideo({src, name, onFail}: VideoProps): React.ReactElement {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current!;
    element.src = src;
    return () => {
      element.pause();
      element.removeAttribute('src');
      element.load();
    };
  }, [src]);
  return <video ref={video} aria-label={`Preview of ${name}`} controls playsInline preload="metadata" onError={onFail}/>;
}

export function ExportHistory({project, onClose}: Props): React.ReactPortal {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef(0);
  const [files, setFiles] = useState<ExportFile[] | null>(null);
  const [chosen, setChosen] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [failure, setFailure] = useState<{key: string; readable: boolean} | null>(null);

  useEffect(() => {
    const modal = dialog.current!;
    // After a mouse click the focus is on the page, not in here (focusRelease.ts). Keep those keys from the editor.
    const holdKeys = (event: KeyboardEvent): void => event.stopPropagation();
    modal.showModal();
    document.addEventListener('keydown', holdKeys);
    return () => {
      document.removeEventListener('keydown', holdKeys);
      modal.close();
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    const id = ++request.current;
    setLoading(true);
    setError('');
    try {
      const result = await api.exports(project);
      if (id !== request.current) return;
      setFiles(result.exports);
      setChosen(current => result.exports.some(item => item.file === current) ? current : result.exports[0]?.file);
      setFailure(null);
    } catch (err) {
      if (id === request.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [project]);

  useEffect(() => {
    void refresh();
    return () => {request.current++;};
  }, [refresh]);

  const selected = files?.find(item => item.file === chosen);
  const failed = selected && failure?.key === keyOf(selected) ? failure : null;
  const count = files?.length ?? 0;
  const summary = count ? `${count} ${count === 1 ? 'export' : 'exports'}, newest first` : files ? 'No exports yet' : '';
  // Close first: the button that gets the focus back can't take it while this dialog covers it.
  const leave = (): void => {
    dialog.current?.close();
    onClose();
  };
  const inspect = async (item: ExportFile): Promise<void> => {
    const readable = await canRead(mediaUrl(project, item.file));
    setFailure({key: keyOf(item), readable});
  };

  return createPortal(
    <dialog ref={dialog} className="cut-review exports-view" aria-label="Exports"
      onCancel={e => {e.preventDefault(); leave();}}>
      <div className="review-top">
        <b>Past exports</b>
        <button className="icon-btn" aria-label="Close exports" onClick={leave}><IconClose/></button>
      </div>
      <div className="review-body">
        <div className="review-player">
          {selected?.review ? <p role="alert">Review before sharing. This video may show hidden footage. Export the current cut before sharing.</p>
            : failed ? <p role="alert">{failed.readable
            ? 'This export couldn’t play in the browser. You can still download it.'
            : 'This export can’t be opened. It may have been moved or removed. Refresh to check again.'}</p>
            : selected ? <ExportVideo key={keyOf(selected)} src={mediaUrl(project, selected.file)}
              name={exportName(selected.file)} onFail={() => void inspect(selected)}/>
              : <p>{files ? 'Nothing to preview' : error ? 'Exports unavailable' : 'Loading exports…'}</p>}
        </div>
        <div className="review-meta">
          <div className="exports-status">
            <p role="status">{loading ? 'Loading exports…' : summary}</p>
            {/* aria-disabled while loading, not disabled: it keeps the focus. */}
            <button aria-disabled={loading || undefined} onClick={() => {if (!loading) void refresh();}}>Refresh</button>
          </div>
          {error && <div className="msg error" role="alert">{error}</div>}
          {files && !count && <p>Finished videos appear here after you export.</p>}
          {!!files && count > 0 && <div className="version-list" aria-label="Finished exports" role="group">
            {files.map((item, i) => (
              <button key={item.file} aria-pressed={item === selected}
                onClick={() => {setChosen(item.file); setFailure(null);}}>
                <time dateTime={new Date(item.at).toISOString()}>{(sharesSecond(files, i) ? precise : when).format(item.at)}</time>
                <small>{readableSize(item.size)}</small>
                <span>{exportName(item.file)}</span>
              </button>
            ))}
          </div>}
          <div className="row">
            <button onClick={leave}>Close</button>
            {selected && !selected.review && failed?.readable !== false && <a className="exports-download"
              href={mediaUrl(project, selected.file)} download={exportName(selected.file)}>Download</a>}
          </div>
        </div>
      </div>
    </dialog>, document.body,
  );
}
