// Share, beside Export: an exported movie for a phone on the same Wi-Fi, through the Mac's own share sheet (AirDrop, Messages),
// or in Finder. Nothing is uploaded.
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {exportName, movieMime, readableSize, type ExportFile, type Share} from '../../shared/exports.ts';
import {api, mediaUrl} from '../api.ts';
import {IconExport} from './icons.tsx';
import {IconFolder} from './homeIcons.tsx';
import {Menu} from './Menu.tsx';
import '../share.css';

const when = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
const clock = new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit'});
const sharesFiles = (file: string): boolean => !!navigator.canShare?.({files: [new File([''], exportName(file), {type: movieMime(file)})]});

// Dark dots on white in both themes, with the empty edge a camera needs.
const Code: React.FC<{rows: string[]}> = ({rows}) => (
  <svg className="share-qr" viewBox={`-3 -3 ${rows[0].length + 6} ${rows.length + 6}`} role="img" aria-label="QR code of the link" shapeRendering="crispEdges">
    <rect x={-3} y={-3} width="100%" height="100%" className="paper" />
    <path d={rows.flatMap((row, y) => [...row].map((dot, x) => (dot === '1' ? `M${x} ${y}h1v1h-1z` : ''))).join('')} />
  </svg>
);

export const ShareMenu: React.FC<{project: string}> = ({project}) => {
  const [share, setShare] = useState<Share | null>(null);
  const look = useCallback(() => void api.share().then(({share: now}) => setShare(now), () => {}), []);
  useEffect(look, [look]);
  // It stops by itself.
  useEffect(() => {
    if (!share) return;
    const timer = setTimeout(() => setShare(null), Math.max(0, share.until - Date.now()));
    return () => clearTimeout(timer);
  }, [share]);
  return (
    <Menu label="Share" title={share ? `Share · “${exportName(share.file)}” is open to your network` : 'Share an export'} className="share-btn" card="share-card" align="end" button={<><span>Share</span>{share ? <i className="share-live" data-share-live /> : null}</>}>
      {() => <Body project={project} share={share} onShare={setShare} onOpen={look} />}
    </Menu>
  );
};

const Body: React.FC<{project: string; share: Share | null; onShare: (share: Share | null) => void; onOpen: () => void}> = ({project, share, onShare, onOpen}) => {
  const [files, setFiles] = useState<ExportFile[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{text: string; bad?: boolean} | null>(null);
  const ready = useRef<File | null>(null); // the chosen one, read for the share sheet
  useEffect(() => {
    onOpen();
    let here = true;
    api.exports(project).then(({exports}) => {
      if (!here) return;
      setFiles(exports);
      setChosen((now) => now || exports[0]?.file || '');
    }, (error: Error) => here && setSaid({text: error.message, bad: true}));
    return () => void (here = false);
  }, [project, onOpen]);
  const attempt = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setSaid(null);
    try {
      await work();
    } catch (error) {
      setSaid({text: error instanceof Error ? error.message : String(error), bad: true});
    }
    setBusy(false);
  };
  // The browser opens the sheet only just after a press, and a long video can take longer than that to read.
  const sheet = () => attempt(async () => {
    const name = exportName(chosen);
    if (ready.current?.name !== name) ready.current = new File([await (await fetch(mediaUrl(project, chosen))).blob()], name, {type: movieMime(name)});
    await navigator.share({files: [ready.current]}).catch((error: Error) => {
      if (error.name === 'NotAllowedError') setSaid({text: 'The video is ready now. Press it once more.'});
      else if (error.name !== 'AbortError') throw error;
    });
  });
  if (!files) return <p className="muted small">{said?.text ?? 'Looking for your exports…'}</p>;
  const mine = share?.project === project && share.file === chosen ? share : null;
  const review = files.find(item => item.file === chosen)?.review;
  return (
    <>
      <b className="share-title">Share an export</b>
      {files.length ? (
        <>
          <select aria-label="Export to share" value={chosen} onChange={(e) => {
            setChosen(e.target.value);
            setSaid(null);
          }}>{files.map(({file, at, size}) => <option key={file} value={file}>{when.format(at)} · {file.slice(-3).toUpperCase()} · {readableSize(size)}</option>)}</select>
          <div className="share-phone">
            {review ? (
              <>
                <p role="alert">Review before sharing. This video may show hidden footage. Export the current cut before sharing.</p>
                {mine && <button type="button" disabled={busy} onClick={() => void attempt(async () => onShare((await api.stopShare()).share))}>Stop sharing</button>}
              </>
            ) : mine ? (
              <>
                {mine.qr ? <Code rows={mine.qr} /> : null}
                <p>{mine.qr ? 'Point your phone’s camera at the code.' : 'Open this on your phone:'} Both have to be on the same Wi-Fi.</p>
                <input readOnly aria-label="Link" value={mine.url} onFocus={(e) => e.target.select()} />
                <div className="row">
                  <button type="button" onClick={() => void navigator.clipboard.writeText(mine.url).then(() => setSaid({text: 'Link copied.'}), () => setSaid({text: 'The browser did not let it be copied. Select the link above.', bad: true}))}>Copy link</button>
                  <button type="button" disabled={busy} onClick={() => void attempt(async () => onShare((await api.stopShare()).share))}>Stop sharing</button>
                </div>
                <p className="muted small">It stops at {clock.format(mine.until)}, or when Studio does.</p>
              </>
            ) : (
              <>
                <button type="button" className="primary" disabled={busy} onClick={() => void attempt(async () => onShare((await api.startShare(project, chosen)).share))}>{busy ? 'One moment…' : 'Send to a phone'}</button>
                <p className="muted small">Shows a QR code. Anyone on your Wi-Fi who has the link can watch it for an hour, so not on a public network. Nothing is uploaded.{share ? ` It takes the place of “${exportName(share.file)}”, which is shared now.` : ''}</p>
              </>
            )}
          </div>
          {!review && sharesFiles(chosen) ? <button type="button" className="card-row" disabled={busy} onClick={() => void sheet()}><IconExport /><span>AirDrop, Messages…</span></button> : null}
          <button type="button" className="card-row" onClick={() => void attempt(() => api.showInFinder(project, chosen))}><IconFolder/><span>Show in Finder</span></button>
        </>
      ) : <p className="muted small">Nothing is exported yet. Export first, then share the video from here.</p>}
      {said ? <p role={said.bad ? 'alert' : 'status'} className={said.bad ? 'bin-error' : 'muted small'}>{said.text}</p> : null}
    </>
  );
};
