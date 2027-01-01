import React, {useEffect, useState} from 'react';
import {platforms, ReportError, type Platform, type VideoReport} from '../../shared/creatorInsights.ts';
import {IconImport} from '../components/icons.tsx';
import {CreatorImport, PlatformPicker} from './CreatorImport.tsx';
import {PixelCamera, PixelIcon} from './PixelArt.tsx';
import {readReports, writeReport} from './creatorStore.ts';
import {reportDate, setEditLink, sources, type SavedReport} from './creatorReports.ts';
import type {VideoLink} from './navigation.ts';
import {LinkedEdit} from './LinkedEdit.tsx';
import {useDesktopDialog} from './useDesktopDialog.ts';
import {VideoRanking} from './VideoRanking.tsx';
import './creatorInsights.css';

const sample: VideoReport = {
  platform:'tiktok', skipped:0,
  videos:[
    {id:'1', title:'The wave we waited all winter for', published:'Dec 12', views:34260, likes:3961, comments:115, shares:253, watchSeconds:18.5, completion:63},
    {id:'2', title:'What fits in a surf van?', published:'Dec 9', views:28350, likes:1505, comments:89, shares:67, watchSeconds:13, completion:40},
    {id:'3', title:'A beach with no road in', published:'Dec 6', views:19490, likes:2076, comments:134, shares:115, watchSeconds:21.7, completion:71},
    {id:'4', title:'Coffee at 5 in the morning', published:'Dec 4', views:12420, likes:803, comments:45, shares:32, watchSeconds:15.2, completion:57},
    {id:'5', title:'How I pack my camera bag', published:'Dec 2', views:9530, likes:510, comments:54, shares:116, watchSeconds:19, completion:65},
    {id:'6', title:'First time in cold water', published:'Nov 29', views:5610, likes:356, comments:38, shares:28, watchSeconds:11.5, completion:48},
  ],
};

function ForgetReport({report, onClose, onForget}: {
  report:SavedReport; onClose:()=>void; onForget:(next?:SavedReport)=>void;
}): React.ReactElement {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useDesktopDialog({busy, onClose});
  async function forget(scope:'report'|'comparison'): Promise<void> {
    setBusy(true);
    try {
      const next = scope === 'comparison' ? {...report,comparison:undefined,revision:crypto.randomUUID()} : undefined;
      await writeReport(report, next);
      onForget(next);
    } catch (cause) {
      setError(cause instanceof ReportError ? cause.message : 'Couldn’t remove the report.');
      setBusy(false);
    }
  }
  return <dialog {...dialog} className="cue-modal" aria-label="Forget report">
    <h2>Forget {platforms[report.platform]} data?</h2>
    <p>Forgetting this report removes its numbers and links from this Mac. Your Cue edits and published videos stay as they are.</p>
    {report.comparison && <p>You can also remove just the previous numbers and keep the current report.</p>}
    {error && <p role="alert">{error}</p>}
    {report.comparison && <button className="cue-pill" disabled={busy} onClick={() => void forget('comparison')}>Remove comparison only</button>}
    <footer>
      <button className="cue-pill" disabled={busy} onClick={onClose}>Cancel</button>
      <button className="cue-pill cue-danger" disabled={busy} onClick={() => void forget('report')}>Forget report</button>
    </footer>
  </dialog>;
}

export function CreatorInsights({edits, onOpen}: {
  edits:VideoLink[]; onOpen:(id:string)=>void;
}): React.ReactElement {
  const [reports, setReports] = useState<SavedReport[]>();
  const [platform, setPlatform] = useState<Platform>();
  const [error, setError] = useState('');
  const [modal, setModal] = useState<'import'|'forget'>();
  const [demo, setDemo] = useState(false);
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState('');
  useEffect(() => {
    let active = true;
    readReports().then(list => {
      if (active) setReports(list.sort((a,b) => b.importedAt - a.importedAt));
    }, cause => {
      if (active) setError(cause instanceof ReportError ? cause.message : 'Couldn’t open Insights. Try opening it again.');
    });
    return () => {active = false;};
  }, []);
  const saved = reports?.find(report => report.platform === platform) ?? reports?.[0];
  const report = demo ? sample : saved;
  const importButton = <button className="cue-pill cue-primary" disabled={linking} onClick={() => setModal('import')}>
    <IconImport size={16}/>Import report</button>;

  async function linkEdit(post: string, edit: string): Promise<void> {
    if (!saved || linking) return;
    setLinking(true);
    setLinkError('');
    try {
      const next = setEditLink(saved, post, edit);
      await writeReport(saved, next);
      setReports(list => list?.map(item => item === saved ? next : item));
    } catch (cause) {
      setLinkError(cause instanceof ReportError ? cause.message : 'Couldn’t update the link.');
    } finally {
      setLinking(false);
    }
  }

  return <>
    <header className="cue-bar insights-header">
      <h1>Insights</h1>
      {demo && <button className="cue-pill" onClick={() => setDemo(false)}>Exit sample</button>}
      {report && importButton}
    </header>
    <main className="cue-page cue-panel cue-insights">
      {error ? <p role="alert">{error}</p> : !reports ? <p role="status">Opening Insights…</p> :
        !report ? <section className="insights-intro">
          <div><PixelCamera celebrate/><PixelIcon name="insights" size={48}/></div>
          <h2>How did your videos do?</h2>
          <p>Compare videos from Instagram Reels, TikTok or YouTube. Import a report to see which ones people watched, shared and saved.</p>
          <footer>{importButton}<button className="cue-pill" onClick={() => setDemo(true)}>Explore sample</button></footer>
          <small>Reports stay on this Mac and out of AI chats.</small>
        </section> : <div className="insights-report">
          <div className="insights-source">
            {demo ? <strong>Sample data · TikTok</strong> : saved && <>
              <PlatformPicker options={reports.map(item => item.platform)} current={saved.platform} disabled={linking}
                onChange={value => {setPlatform(value); setLinkError('');}}/>
              <span>{sources[saved.source]} · Imported {reportDate(saved.importedAt)}</span>
              <button className="cue-pill" disabled={linking} onClick={() => setModal('forget')}>Forget report…</button>
            </>}
          </div>
          {linkError && <p role="alert">{linkError}</p>}
          <VideoRanking key={saved ? saved.platform + saved.importedAt : 'sample'} videos={report.videos} comparison={saved?.comparison}
            edit={(video,metric) => saved && <LinkedEdit {...{edits, reports, onOpen, metric}} current={saved}
              linked={saved.links.get(video.id)} busy={linking} onChange={id => void linkEdit(video.id, id)}/>}/>
        </div>}
      {modal === 'import' && reports && <CreatorImport initial={report?.platform ?? 'instagram'} reports={reports}
        onClose={() => setModal(undefined)} onSaved={next => {
          setReports([next, ...reports.filter(item => item.platform !== next.platform)]);
          setPlatform(next.platform);
          setLinkError('');
          setDemo(false);
          setModal(undefined);
        }}/>}
      {modal === 'forget' && saved && reports && <ForgetReport report={saved} onClose={() => setModal(undefined)}
        onForget={next => {
          setReports(next ? reports.map(item => item === saved ? next : item) : reports.filter(item => item !== saved));
          setLinkError('');
          setModal(undefined);
        }}/>}
    </main>
  </>;
}
