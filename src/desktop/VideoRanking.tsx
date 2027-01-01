import React, {useState} from 'react';
import {metrics, metricKeys, platforms, type Metric, type VideoReport, type VideoStats} from '../../shared/creatorInsights.ts';
import {IconChevron, IconSearch} from '../components/icons.tsx';
import {coachComparison, perThousand, rankVideos, reportDate, type PreviousNumbers} from './creatorReports.ts';
import {PixelCamera} from './PixelArt.tsx';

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

const rates=new Intl.NumberFormat(undefined,{minimumFractionDigits:1,maximumFractionDigits:1});
const experiments:Record<Metric,string>={
  shares:'Turn one tip into a short checklist someone could send to a friend.',
  saves:'Try a final frame with the steps together so viewers can refer back to it.',
  comments:'Close with a choice between two concrete options.',
  likes:'Show the result first and keep the rest of the edit in the same order.',
  completion:'If there’s a pause before the payoff, try a cut without it.',
  watchSeconds:'Keep the length similar and move the main example earlier.',
  views:'Use the same format and test a more specific first line.',
  reach:'Try a version that makes sense to someone who has never seen the series.',
};
const coachOrder:Metric[]=['shares','saves','comments','likes','completion','watchSeconds','views','reach'];

function AnalyticsCoach({report,post,available}:{report:VideoReport;post:VideoStats;available:Metric[]}) {
  const options=coachOrder.filter(key=>available.includes(key));
  const [metric,choose]=useState<Metric>(options.find(key=>post[key]!==undefined && (!perThousand(key) || post.views)) ?? options[0]);
  const {value,median,problem,count,excluded}=coachComparison(report,post.id,metric);
  const rate=perThousand(metric);
  const peak=Math.max(value ?? 0,median ?? 0) || 1;
  function bar(label:string,n:number) {
    const number=rate ? n>0 && n<.1 ? '<'+rates.format(.1) : rates.format(n) : displayMetric(metric,n);
    return <div><span>{label}</span><strong>{number}</strong>
      <i aria-hidden="true" style={{width:n/peak*100+'%'}}/></div>;
  }
  return <details className="cue-coach">
    <summary><PixelCamera/>Analytics coach<IconChevron size={14}/></summary>
    <select aria-label="Coach metric" value={metric} onChange={event=>{
      const next=options.find(key=>key===event.currentTarget.value);
      if (next) choose(next);
    }}>
      {options.map(key=><option key={key} value={key}>{metrics[key]}{perThousand(key) && ' per 1,000 views'}</option>)}
    </select>
    {problem || value===undefined || median===undefined ? <p>{problem}</p> : <>
      <figure>
        {bar('This post',value)}
        {bar('Median of '+count+' others',median)}
        {rate && <figcaption>{displayMetric(metric,post[metric])} {metrics[metric].toLowerCase()} · {displayMetric('views',post.views)} views</figcaption>}
      </figure>
      <b>Try next</b>
      <p>{metric==='shares' && value>median ? 'Repeat this format with a new example. Compare shares per 1,000 views after the same number of days.' : experiments[metric]}</p>
      <small>Same {platforms[report.platform]} report. Post ages can differ.
        {excluded>0 && ' Skipped '+excluded+' without usable numbers.'} These numbers can’t show where viewers left.</small>
    </>}
    <small>Calculated on this Mac · No AI usage</small>
  </details>;
}

export function VideoRanking({report, edit, comparison}: {
  report:VideoReport; comparison?:PreviousNumbers; edit?:(video:VideoStats, metric:Metric) => React.ReactNode;
}): React.ReactElement {
  const {videos}=report;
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
          <h2>{filter && matches.length.toLocaleString()+' of '}{videos.length.toLocaleString()} {videos.length === 1 ? 'video' : 'videos'}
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
        <AnalyticsCoach report={report} post={selected} available={available}/>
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
