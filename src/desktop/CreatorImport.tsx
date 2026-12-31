import React, {useEffect, useRef, useState} from 'react';
import {InstagramLogoIcon} from '@phosphor-icons/react/dist/ssr/InstagramLogo';
import {TiktokLogoIcon} from '@phosphor-icons/react/dist/ssr/TiktokLogo';
import {YoutubeLogoIcon} from '@phosphor-icons/react/dist/ssr/YoutubeLogo';
import {metrics, metricKeys, platforms, ReportError, type Platform, type VideoReport} from '../../shared/creatorInsights.ts';
import {HttpError, req} from '../api.ts';
import {IconAddMedia} from '../components/icons.tsx';
import {csvByteLimit, parseReport} from './creatorCsv.ts';
import {compareSnapshot, saveSnapshot, type SavedReport} from './creatorReports.ts';
import {writeReport} from './creatorStore.ts';
import {useDesktopDialog} from './useDesktopDialog.ts';
import './creatorImport.css';

const help: Record<Platform,string> = {
  instagram:'Export Reels from Meta Business Suite. Include Post ID or Permalink and a metric like Views or Reach.',
  tiktok:'Export video data from TikTok Studio. Include Video ID or Video link and a metric like Video views.',
  youtube:'For Shorts, filter to Shorts in YouTube Studio’s Advanced mode. Export by video and choose Table data.csv.',
};
const icons = {instagram:InstagramLogoIcon, tiktok:TiktokLogoIcon, youtube:YoutubeLogoIcon};
export function PlatformPicker({current, onChange, options = Object.keys(platforms) as Platform[], disabled}: {
  current:Platform; onChange:(value:Platform) => void; options?:Platform[]; disabled?:boolean;
}): React.ReactElement {
  return <div className="cue-networks" role="group" aria-label="Platform">{options.map(platform => {
    const Icon = icons[platform];
    return <button key={platform} type="button" disabled={disabled} aria-pressed={current === platform}
      onClick={() => onChange(platform)}><Icon size={18} weight="bold" aria-hidden="true"/>{platforms[platform]}</button>;
  })}</div>;
}

export function CreatorImport({initial, reports, onSaved, onClose}: {
  initial:Platform; reports:SavedReport[]; onSaved:(report:SavedReport) => void; onClose:()=>void;
}): React.ReactElement {
  const [platform, setPlatform] = useState(initial);
  const [method, setMethod] = useState<SavedReport['source']>('csv');
  const [preview, setPreview] = useState<SavedReport>();
  const [compare, setCompare] = useState(false);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const token = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const pasted = useRef<HTMLTextAreaElement>(null);
  const previous = reports.find(saved => saved.platform === platform);
  const comparison = preview && previous && compareSnapshot(previous,preview);
  const dialog = useDesktopDialog({busy:saving, onClose});
  useEffect(() => () => pending.current?.abort(), []);

  async function review(selected?: File): Promise<void> {
    if (pending.current || (method === 'csv' && !selected)) return;
    const controller = pending.current = new AbortController();
    const {signal} = controller;
    setReading(true);
    setError('');
    try {
      if (selected && selected.size > csvByteLimit) throw new ReportError('Choose a CSV under 2 MB.');
      const accessToken = token.current?.value.trim();
      if (token.current) token.current.value = '';
      const result = method === 'api'
        ? await req<VideoReport>('POST', '/api/desktop/insights', {platform, accessToken}, {}, {signal})
        : parseReport(platform, selected ? await selected.text() : pasted.current?.value ?? '');
      if (signal.aborted) return;
      if (result.platform !== platform) throw new ReportError('Check the platform and try again.');
      setPreview(saveSnapshot(result, method, previous));
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof ReportError || cause instanceof HttpError
        ? cause.message : 'Couldn’t read these videos. Try again.');
    } finally {
      pending.current = null;
      if (!signal.aborted) setReading(false);
    }
  }

  async function save(report: SavedReport): Promise<void> {
    setSaving(true);
    try {
      const next = comparison && compare ? {...report,comparison} : report;
      await writeReport(previous, next);
      onSaved(next);
    } catch (cause) {
      setError(cause instanceof ReportError ? cause.message : 'Couldn’t save this report.');
      setSaving(false);
    }
  }

  return <dialog {...dialog} className="cue-modal cue-report-import" aria-labelledby="report-heading">
    <h2 id="report-heading">{preview ? 'Review ' + platforms[platform] : 'Import a report'}</h2>
    {preview ? <section aria-live="polite">
      <strong>{preview.videos.length.toLocaleString()} {preview.videos.length === 1 ? 'video' : 'videos'}</strong>
      {preview.skipped > 0 && <span> · {preview.skipped} skipped</span>}
      <p>{metricKeys.filter(key => preview.videos.some(video => video[key] !== undefined)).map(key => metrics[key]).join(' · ')}</p>
      <ul>{preview.videos.slice(0,3).map(video => <li key={video.id}>
        <span>{video.title}</span>{video.views !== undefined && <span>{video.views.toLocaleString()} views</span>}
      </li>)}</ul>
      {preview.videos.length > 3 && <p>And {preview.videos.length - 3} more</p>}
      {previous && <p>This replaces your saved {platforms[platform]} report. Cue keeps edit links for matching post IDs{platform === 'instagram' && ' or Reel permalinks'}.
        {' '}{previous.links.size - preview.links.size > 0 && <strong>Links removed · {previous.links.size - preview.links.size}</strong>}</p>}
      {comparison && <label className="report-compare">
        <input type="checkbox" checked={compare} disabled={saving} onChange={event => setCompare(event.target.checked)}/>
        <span>Compare with my last report
          <small>Keep the previous numbers for {comparison.values.size} matching {comparison.values.size === 1 ? 'video' : 'videos'}.
            {' '}Use reports with comparable dates and metrics.</small>
        </span>
      </label>}
      <p>Only the video details, metrics and links to your edits are saved on this Mac.</p>
    </section> : <>
      <PlatformPicker current={platform} disabled={reading}
        onChange={value => {setPlatform(value); if (method === 'api') setMethod('csv'); setError('');}}/>
      {method === 'api' ? <form id="cue-token" autoComplete="off" onSubmit={event => {event.preventDefault(); void review();}}>
        <p>Read up to 20 recent public videos with {platform === 'instagram'
          ? 'an Instagram professional account token with instagram_business_basic and instagram_business_manage_insights'
          : 'a TikTok token with video.list permission'}.</p>
        <label>Access token<input ref={token} type="password" required autoComplete="off" spellCheck={false}
          maxLength={4096} disabled={reading} placeholder="Paste an access token"/></label>
        <p>Cue sends this token to {platform === 'instagram' ? 'Instagram' : 'TikTok'} for this import only. Cue never saves it. Keep your password private.</p>
      </form> : method === 'paste' ? <>
        <p>Paste cells from a spreadsheet, including the header row. You can also type one video per line. This stays on your Mac.</p>
        <label>Video data
          <textarea ref={pasted} autoFocus autoComplete="off" spellCheck={false} wrap="off" rows={5}
            placeholder={(platform === 'instagram' ? 'Permalink' : 'Video link') + ',Title,Views,Likes,Shares'}/>
        </label>
        <p>For IDs instead of links, name the first column <strong>{platform === 'instagram' ? 'Post ID' : 'Video ID'}</strong>.</p>
      </> : <>
        <p>{help[platform]}</p>
        <input ref={file} type="file" hidden accept=".csv,.tsv" onChange={event => {
          void review(event.target.files?.[0]); event.target.value = '';
        }}/>
        <button className="report-drop" disabled={reading} onClick={() => file.current?.click()}
          onDragOver={event => event.preventDefault()} onDrop={event => {
            event.preventDefault();
            if (event.dataTransfer.files.length === 1) void review(event.dataTransfer.files[0]);
            else setError('Drop one report at a time.');
          }}><IconAddMedia size={25}/>{reading ? 'Reading…' : 'Choose a CSV or drop it here'}
          <span>CSV or TSV · Up to 2 MB · Stays on this Mac</span></button>
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
    <footer>
      {!preview && <div className="report-methods">
        {method === 'csv' ? <>
          <button disabled={reading} onClick={() => {setMethod('paste'); setError('');}}>Paste table</button>
          {platform !== 'youtube' && <button disabled={reading}
            onClick={() => {setMethod('api'); setError('');}}>Use an access token</button>}
        </> : <button disabled={reading} onClick={() => {setMethod('csv'); setError('');}}>Use a CSV</button>}
      </div>}
      <button className="cue-pill" disabled={saving} onClick={onClose}>Cancel</button>
      {preview ? <button className="cue-pill cue-primary" disabled={saving} onClick={() => void save(preview)}>
        {saving ? 'Saving…' : previous ? 'Replace report' : 'Save report'}
      </button> : method === 'paste' ? <button className="cue-pill cue-primary" disabled={reading}
        onClick={() => void review()}>Review table</button> : method === 'api' && <button className="cue-pill cue-primary" disabled={reading} form="cue-token">
        {reading ? 'Reading…' : 'Read videos'}
      </button>}
    </footer>
  </dialog>;
}
