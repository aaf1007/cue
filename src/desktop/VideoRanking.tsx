import React, {useState} from 'react';
import {metrics, metricKeys, type Metric, type VideoStats} from '../../shared/creatorInsights.ts';
import {IconSearch} from '../components/icons.tsx';
import {rankVideos, reportDate, type PreviousNumbers} from './creatorReports.ts';

const decimals = new Intl.NumberFormat(undefined, {maximumFractionDigits:2});
function amount(value:number): string {
  return value > 0 && value < 0.01 ? '<' + decimals.format(0.01) : decimals.format(value);
}

export function displayMetric(metric: Metric, value?: number): string {
  if (value === undefined) return '—';
  const unit = metric === 'watchSeconds' ? 's' : metric === 'completion' ? '%' : '';
  return amount(value) + unit;
}

function change(metric:Metric, value?:number, previous?:number): string {
  if (value === undefined || previous === undefined) return '';
  const delta = value - previous;
  if (delta === 0) return 'No change';
  const unit = metric === 'completion' ? ' pts' : metric === 'watchSeconds' ? 's' : '';
  return (delta < 0 ? '−' : '+') + amount(Math.abs(delta)) + unit;
}

export function VideoRanking({videos, edit, comparison}: {
  videos:VideoStats[]; comparison?:PreviousNumbers; edit?:(video:VideoStats, metric:Metric) => React.ReactNode;
}): React.ReactElement {
  const available = metricKeys.filter(key => videos.some(row => row[key] !== undefined));
  const [metric, setMetric] = useState<Metric>(available[0]);
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState('');
  const [limit, setLimit] = useState(30);
  const {records, measured, median, total} = rankVideos(videos, metric);
  const filter = query.trim().toLowerCase();
  const matches = records.filter(row => (row.id + ' ' + row.title).toLowerCase().includes(filter));
  const visible = matches.slice(0, limit);
  const selected = visible.find(video => video.id === choice) ?? visible[0];
  const previous = selected && comparison?.values.get(selected.id);
  const compare = comparison && videos.some(video => comparison.values.get(video.id)?.[metric] !== undefined);
  const peak = records[0][metric] || 1;
  return <>
    <div className="insights-summary">
      <label>Rank by<select aria-label="Rank by" value={metric} onChange={({target}) => {
        setMetric(target.value as Metric); setChoice(''); setLimit(30);
      }}>{available.map(key => <option key={key} value={key}>{metrics[key]}</option>)}</select></label>
      {total !== undefined && <div>Total {metrics[metric].toLowerCase()}<strong>{displayMetric(metric,total)}</strong></div>}
      <div>Median per video<strong>{displayMetric(metric,median)}</strong></div>
      <div>Best video<strong>{displayMetric(metric,records[0][metric])}</strong></div>
    </div>
    {compare && <p className="insights-period">Changes since the previous import on {reportDate(comparison.importedAt)}.
      {' '}Each report uses its own date range.{metric === 'completion' && ' Differences are in percentage points.'}</p>}
    <div className="insights-columns">
      <section className="insights-rank">
        <header>
          <h2>{videos.length.toLocaleString()} {videos.length === 1 ? 'video' : 'videos'}
            {measured < videos.length && <small> · {videos.length - measured} missing {videos.length - measured === 1 ? 'value' : 'values'}</small>}
          </h2>
          <label><IconSearch size={16}/><input type="search" aria-label="Find video" placeholder="Find video" value={query}
            onChange={({target}) => {setQuery(target.value); setLimit(30); setChoice('');}}/></label>
        </header>
        {!selected && <p>No matching videos. Try a title or post ID.</p>}
        <ol>{visible.map(video => <li key={video.id}>
          <button type="button" aria-pressed={selected === video} onClick={() => setChoice(video.id)}>
            <span>{video.title}</span><strong>
              {compare && <small>{change(metric,video[metric],comparison.values.get(video.id)?.[metric])}</small>}
              {displayMetric(metric, video[metric])}
            </strong>
            <i aria-hidden="true" style={{width:(video[metric] ?? 0) / peak * 100 + '%'}}/>
          </button>
        </li>)}</ol>
        {matches.length > limit && <button className="cue-pill" onClick={() => setLimit(limit+30)}>Show more</button>}
      </section>
      {selected && <aside className="cue-post" aria-live="polite">
        <p>{selected.published ? 'Published ' + selected.published : 'Post ' + selected.id}</p>
        <h2>{selected.title}</h2>
        <dl>{available.map(key => <div key={key} data-current={key === metric}>
          <dt>{metrics[key]}</dt><dd>
            {displayMetric(key, selected[key])}
            {previous?.[key] !== undefined && <small>was {displayMetric(key, previous[key])}</small>}
          </dd>
        </div>)}</dl>
        {available.some(key => selected[key] === undefined) && <small>— means the report didn’t include a value.</small>}
        {edit?.(selected, metric)}
      </aside>}
    </div>
  </>;
}
