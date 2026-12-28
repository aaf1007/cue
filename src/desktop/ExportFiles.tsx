import React, {useEffect, useRef, useState} from 'react';
import type {DesktopExportJob, DesktopExportOptions} from '../../shared/desktopExports.ts';
import {exportName, readableSize, type ExportFile} from '../../shared/exports.ts';
import type {RenderStatus} from '../../shared/types.ts';
import {api, mediaUrl, onEvent, req} from '../api.ts';
import {ExportVideo} from '../components/ExportHistory.tsx';

type Props = {
  project: string;
  status?: RenderStatus;
  retry?: (options?: DesktopExportOptions) => void;
};

const when = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'medium'});
const message = (error: unknown): string => error instanceof Error ? error.message : String(error);

function FinishedFile({project, item}: {project: string; item: ExportFile}): React.ReactElement {
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const name = exportName(item.file);
  const reveal = async (): Promise<void> => {
    setError('');
    try {
      await api.showInFinder(project, item.file);
    } catch (error) {
      setError(message(error));
    }
  };
  return (
    <article className="cue-export-file">
      <strong>{name}</strong>
      <small>{when.format(item.at)} · {readableSize(item.size)}</small>
      {item.review ? <div role="alert" className="cue-export-warning">
        <strong>Review before sharing</strong>
        <p>Privacy protections changed or couldn’t be verified. This video may show hidden footage. Check it in Finder and export the current cut before sharing.</p>
      </div> : preview && <ExportVideo name={name} src={mediaUrl(project, item.file)}
        onFail={() => {setPreview(false); setError('This file couldn’t play. Check it in Finder.');}}/>}
      {error && <p role="alert">{error}</p>}
      <div className="cue-export-actions">
        {!item.review && <button className="cue-pill" aria-expanded={preview}
          onClick={() => {setError(''); setPreview(!preview);}}>{preview ? 'Hide preview' : 'Preview'}</button>}
        <button className="cue-pill" onClick={() => void reveal()}>Show in Finder</button>
        {!item.review && <a className="cue-pill cue-primary exports-download" href={mediaUrl(project, item.file)} download={name}>Save a Copy</a>}
      </div>
    </article>
  );
}

export function ExportFiles({project, status, retry}: Props): React.ReactElement {
  const [jobs, setJobs] = useState<DesktopExportJob[]>();
  const [jobsError, setJobsError] = useState('');
  const [files, setFiles] = useState<ExportFile[]>();
  const [filesError, setFilesError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const needsFiles = !status || status.stage === 'done';
  const needsJobs = status?.stage !== 'done';
  useEffect(() => {
    let here = true;
    if (needsJobs) {
      req<{jobs: DesktopExportJob[]}>('GET', `/api/project/${encodeURIComponent(project)}/render/history`).then(
        result => {if (here) {setJobs(result.jobs); setJobsError('');}},
        error => {if (here) setJobsError(message(error));},
      );
    }
    // A completed job is never proof the file can still be shared. Recheck across projects
    // because a sibling video may protect the same recording.
    const check = (): void => {
      if (!needsFiles) return;
      const id = ++generation.current;
      setFiles(undefined);
      setFilesError('');
      api.exports(project).then(
        result => {if (here && id === generation.current) setFiles(result.exports);},
        error => {if (here && id === generation.current) setFilesError(message(error));},
      );
    };
    check();
    const unsubscribe = onEvent(event => {
      if (event.type === 'resync' || event.type === 'protection') check();
    });
    window.addEventListener('focus', check);
    return () => {
      here = false;
      unsubscribe();
      window.removeEventListener('focus', check);
    };
  }, [project, needsFiles, needsJobs, refresh]);

  const shown = status?.stage === 'done' ? files?.filter(item => item.file === status.out) : files;
  const previous = status ? jobs?.filter(job => job.status.id === status.id) : jobs;
  const failed = previous?.filter(job => job.status.stage === 'error' || job.status.stage === 'cancelled');
  return (
    <div className="cue-export-files">
      {needsFiles && !files && !filesError && <p role="status">Checking exports…</p>}
      {filesError && <p role="alert">{filesError}</p>}
      {shown?.map(item => <FinishedFile key={item.file} item={item} project={project}/>)}
      {shown?.length === 0 && <p>{status ? 'This file is no longer in the video’s export folder.' : 'No finished exports yet.'}</p>}
      {jobsError && <p role="alert">Couldn’t read earlier jobs. {jobsError}</p>}
      {!status && failed?.map(({status: job, at, options}) =>
        <article className="cue-export-file" key={job.id}>
          <strong>{options.filename ?? (options.format ?? 'mp4').toUpperCase()} · {job.stage === 'error' ? 'Failed' : 'Cancelled'}</strong>
          <small>{when.format(at)} · {options.quality === 'high' ? 'High' : 'Standard'} quality</small>
          {job.stage === 'error' && <p>{job.error}</p>}
          {retry && <button className="cue-pill" onClick={() => retry(options)}>Retry with current cut</button>}
        </article>)}
      <div className="cue-export-actions">
        {(!status || filesError || jobsError || shown?.length === 0) &&
          <button className="cue-pill" onClick={() => setRefresh(value => value + 1)}>Refresh</button>}
        {status && retry && <button className="cue-pill cue-primary" disabled={needsJobs && !jobs && !jobsError}
          onClick={() => retry(previous?.[0]?.options)}>{status.stage === 'done' ? 'Export current cut' : 'Retry with current cut'}</button>}
      </div>
    </div>
  );
}
