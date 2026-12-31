import React from 'react';
import {metrics, platforms, type Metric} from '../../shared/creatorInsights.ts';
import {IconLink} from '../components/icons.tsx';
import type {SavedReport} from './creatorReports.ts';
import type {VideoLink} from './navigation.ts';
import {displayMetric} from './VideoRanking.tsx';

export function LinkedEdit({edits, reports, current, linked, metric, busy, onChange, onOpen}: {
  edits:VideoLink[]; reports:SavedReport[]; current:SavedReport; linked?:string; metric:Metric;
  busy:boolean; onChange:(id:string)=>void; onOpen:(id:string)=>void;
}): React.ReactElement | null {
  if (!edits.length && !linked) return null;
  const edit = edits.find(item => item.id === linked);
  return <div className="insights-edit">
    {linked && reports.map(report => {
      if (report.platform === current.platform) return null;
      const matches = report.videos.filter(video => report.links.get(video.id) === linked);
      if (!matches.length) return null;
      return <section key={report.platform}>
        <h3>Same edit on {platforms[report.platform]}</h3>
        <small>{metrics[metric]} · Imported {new Date(report.importedAt).toLocaleDateString()}</small>
        <dl>{matches.map(post => <div key={post.id}>
          <dt>{post.title}</dt><dd>{displayMetric(metric,post[metric])}</dd>
        </div>)}</dl>
      </section>;
    })}
    <label>
      <span><IconLink size={16}/>Cue edit</span>
      <select value={linked ?? ''} disabled={busy} onChange={event => onChange(event.target.value)}>
        <option value="">{linked ? 'Unlink edit' : 'Choose an edit…'}</option>
        {linked && !edit && <option disabled value={linked}>Edit unavailable</option>}
        {edits.map(item => <option key={item.id} value={item.id}>
          {item.projectTitle} / {item.title} · {item.duration}
        </option>)}
      </select>
    </label>
    {edit && <button className="cue-pill" disabled={busy} onClick={() => onOpen(edit.id)}>Open edit</button>}
  </div>;
}
