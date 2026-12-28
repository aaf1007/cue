import {recordingSources} from '../../shared/visuals.ts';
// The project's earlier cuts, in the right panel: every autosave and the ones kept by name. The one picked plays under
// the list, with what restoring it would change.
import React, {useEffect, useRef, useState} from 'react';
import {IconClose} from './icons.tsx';
import {KeepCut} from './KeepCut.tsx';
import {HttpError} from '../api.ts';
import {canon} from '../util.ts';
import type {SavedCut} from '../../shared/keptCuts.ts';
import type {PlayerRef} from '@remotion/player';
import {timelineFrames, type EditDoc, type MediaInfo, type VersionList} from '../../shared/types.ts';
import {api} from '../api.ts';
import type {VersionJump} from '../versionCompare.ts';
import {sourcePrivacyProblem, type SourceRule} from '../../shared/sourcePrivacy.ts';
import {CutPlayer} from './CutPlayer.tsx';
import {VersionChanges} from './VersionChanges.tsx';

type SavedList = Omit<VersionList, 'versions'> & {versions: SavedCut[]; skippedNamed: number};
type Props = {
  project: string;
  current: EditDoc;
  base: string; // the hash of `current` on disk
  media: MediaInfo[];
  sourceRules?: readonly SourceRule[];
  stale: boolean;
  onReopen: () => void;
  onClose: () => void;
  onRestore: (version: EditDoc) => Promise<void>;
};

const CLOCK = {hour: 'numeric', minute: '2-digit', second: '2-digit'} as const;
const clock = new Intl.DateTimeFormat(undefined, CLOCK);
const precise = new Intl.DateTimeFormat(undefined, {...CLOCK, fractionalSecondDigits: 3});
const date = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric'});
const dayOf = (stamp: number): string => {
  const day = date.format(stamp);
  return day === date.format(Date.now()) ? 'Today' : day === date.format(Date.now() - 864e5) ? 'Yesterday' : day;
};
const sameSecond = (stamp: number, other?: number): boolean => other !== undefined && Math.floor(stamp / 1000) === Math.floor(other / 1000);
const message = (error: unknown): string => error instanceof Error ? error.message : String(error);
// A named and an automatic version can have the same time, as after two copies of a project are combined.
const entryKey = (item: SavedCut): string => `${item.name ? 'named' : 'automatic'}-${item.stamp}`;

// Rules are scoped to selected media. A historical recording outside that set is unverified.
function previewProblem(edit: EditDoc, media: MediaInfo[], rules: readonly SourceRule[]): string | null {
  const available = new Set(media.filter(item => !item.missing).map(item => item.src));
  if ([...recordingSources(edit)].some(src => !available.has(src))) return 'A recording is missing or no longer selected.';
  return sourcePrivacyProblem(edit, rules);
}

export function VersionHistory({project, current, base, media, sourceRules, stale, onReopen, onClose, onRestore}: Props): React.ReactElement {
  const panel = useRef<HTMLElement>(null);
  const player = useRef<PlayerRef>(null);
  const frame = useRef<number | null>(null);
  const [list, setList] = useState<SavedList | null>(null);
  const [stamp, setStamp] = useState<string>(); // the selected entry's entryKey
  const [candidate, setCandidate] = useState<EditDoc>();
  const [showCurrent, setShowCurrent] = useState(false);
  const [error, setError] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [status, setStatus] = useState(''); // what was last kept or removed by name
  const [unread, setUnread] = useState<string[]>([]); // a list that failed, whatever is selected since
  const selection = useRef(stamp); // for an answer that comes after another entry was picked
  selection.current = stamp;

  // The keyboard comes here while the panel is up, so its keys don't edit the cut, and goes back after.
  useEffect(() => {
    const before = document.activeElement;
    panel.current!.focus();
    return () => {
      if (before instanceof HTMLElement && before !== document.body) before.focus();
    };
  }, []);
  useEffect(() => {
    let active = true;
    // Either list shows without the other.
    const failed = (kind: string) => (err: unknown): {versions: never[]; skipped: number} => {
      const reason = message(err);
      if (active) setUnread(before => [...before, reason.startsWith(kind) ? reason : `${kind} could not be read. ${reason}`]);
      return {versions: [], skipped: 0};
    };
    void Promise.all([
      api.versions(project).catch(failed('Automatic versions')),
      api.keptCuts(project).catch(failed('Named cuts')),
    ]).then(([automatic, named]) => {
      if (!active) return;
      const first: SavedCut | undefined = automatic.versions[0] ?? named.versions[0];
      setList({versions: [...named.versions, ...automatic.versions], skipped: automatic.skipped, skippedNamed: named.skipped});
      setStamp(first && entryKey(first));
    });
    return () => {active = false;};
  }, [project]);

  const selected = list?.versions.find(item => entryKey(item) === stamp);
  const time = selected?.stamp;
  const isNamed = !!selected?.name;
  // Unlike the automatic history, named cuts can include the current one. Restoring it would only add an empty undo step.
  const isCurrent = isNamed && !!candidate && canon(candidate) === canon(current);
  useEffect(() => {
    if (!time) return;
    let active = true;
    void (isNamed ? api.keptCut(project, time) : api.version(project, time)).then(edit => {
      if (active) setCandidate(edit);
    }).catch(err => {if (active) setError(message(err));});
    return () => {active = false;};
  }, [project, time, isNamed]);

  const start = frame.current ?? selected?.frame ?? 0;
  const empty = list?.versions.length === 0;
  const preview = showCurrent ? current : candidate;
  const problem = preview && sourceRules !== undefined ? previewProblem(preview, media, sourceRules) : null;
  const jump = ({inCurrent, frame: target}: VersionJump): void => {
    player.current?.pause();
    if (inCurrent === showCurrent) {
      player.current?.seekTo(target);
      return;
    }
    frame.current = target;
    setShowCurrent(inCurrent);
  };
  const restore = async () => {
    if (!candidate || stale || restoring || showCurrent) return;
    player.current?.pause();
    setRestoring(true);
    try {
      await onRestore(candidate);
      onClose();
    } catch (err) {
      setError(message(err));
      setRestoring(false);
    }
  };
  const select = (key: string | undefined): void => {
    setCandidate(undefined);
    setError('');
    setStamp(key);
    frame.current = null;
  };
  const remove = async (button: HTMLButtonElement): Promise<void> => {
    if (removing || !list || !selected?.name) return;
    const {name} = selected;
    if (!window.confirm(`Remove the named cut “${name}”? You cannot undo this.\n\nYour original footage, the current cut and the automatic versions stay.`)) return;
    const key = entryKey(selected);
    const index = list.versions.indexOf(selected);
    const next: SavedCut | undefined = list.versions[index + 1] ?? list.versions[index - 1];
    setRemoving(true);
    setError('');
    setStatus('');
    try {
      await api.removeKeptCut(project, selected);
      setStatus(`Removed “${name}”.`);
      setList(before => before && {...before, versions: before.versions.filter(item => entryKey(item) !== key)});
      if (selection.current === key) {
        // The button goes with its cut. Keep the keyboard in the panel, on the entry that takes over.
        const entries = [...panel.current?.querySelectorAll<HTMLElement>('.version-list button') ?? []];
        const target = entries[index + 1] ?? entries[index - 1] ?? panel.current?.querySelector<HTMLElement>('.keep-cut button');
        if (document.activeElement === button) target?.focus();
        select(next && entryKey(next));
      }
    } catch (err) {
      setError(err instanceof HttpError ? `“${name}” was not removed. ${err.message}`
        : `Studio isn’t answering, so “${name}” may still be there. Check that it is running, then open the version history again.`);
    }
    setRemoving(false);
  };
  const size = (seconds: number, clips: number, texts: number, scenes = 0) => [
    seconds.toFixed(1) + ' s',
    ...(clips || !scenes ? [clips + (clips === 1 ? ' clip' : ' clips')] : []),
    ...(scenes ? [scenes + (scenes === 1 ? ' scene' : ' scenes')] : []),
    ...(texts || !scenes ? [texts + (texts === 1 ? ' text' : ' texts')] : []),
  ].join(' · ');
  const groups: {title: string; items: SavedCut[]}[] = [];
  for (const item of list?.versions ?? []) {
    const title = item.name ? 'Kept by name' : dayOf(item.stamp);
    if (groups.at(-1)?.title === title) groups.at(-1)!.items.push(item);
    else groups.push({title, items: [item]});
  }
  return (
    <aside ref={panel} className="versions" aria-label="Saved versions" tabIndex={-1}
      onClick={() => setTimeout(() => {
        // A click leaves the focus on the page (focusRelease.ts), where the editor's keys are.
        if (document.activeElement === document.body) panel.current?.focus({preventScroll: true});
      })}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Escape' && !e.isDefaultPrevented() && !restoring) onClose();
        if (e.key !== ' ' || e.target !== e.currentTarget) return;
        e.preventDefault();
        player.current?.toggle();
      }}>
      <div className="versions-head">
        <h3>Version history</h3>
        <button className="icon-btn" aria-label="Close versions" title="Close (Esc)" disabled={restoring} onClick={onClose}><IconClose/></button>
      </div>
      <KeepCut project={project} base={base} disabled={!list || stale || restoring} status={status} onStatus={setStatus} onKept={cut => {
        setList(before => before && {...before, versions: [cut, ...before.versions]});
        setStamp(before => before ?? entryKey(cut));
      }}/>
      <div className="version-list" aria-label="Earlier cuts" role="group">
        <p className="version-now"><b>Current cut</b><small>{size(timelineFrames(current) / current.fps, current.clips.length, current.texts.length, current.scenes?.length)}</small></p>
        {empty && !unread.length && <p className="muted">No earlier cuts yet. Previous versions appear here as you edit.</p>}
        {groups.map(({title, items}) => (
          <section key={title}>
            <h4>{title}</h4>
            {items.map((item, i) => (
              <button key={entryKey(item)} disabled={restoring} aria-pressed={stamp === entryKey(item)}
                onClick={() => {
                  if (stamp !== entryKey(item)) select(entryKey(item));
                  setShowCurrent(false);
                }}>
                {item.name && <b>{item.name}</b>}
                <time dateTime={new Date(item.stamp).toISOString()}>
                  {item.name ? `${date.format(item.stamp)}, ` : ''}
                  {(sameSecond(item.stamp, items[i-1]?.stamp) || sameSecond(item.stamp, items[i+1]?.stamp) ? precise : clock).format(item.stamp)}
                </time>
                <small>{size(item.seconds, item.clips, item.texts, item.scenes)}</small>
                {item.summary && <span title={item.summary}>{item.summary}</span>}
              </button>
            ))}
          </section>
        ))}
        {!!list?.skipped && <p className="muted">Some versions could not be read.</p>}
        {!!list?.skippedNamed && <p className="muted">Some named cuts could not be read. Their files are still in this project’s .studio/kept folder.</p>}
        {unread.map(text => <div key={text} className="msg error" role="alert">{text}</div>)}
      </div>
      {!empty && <div className="version-review">
        <div className="review-player">
          {problem ? <span>Preview hidden</span> : preview ? <CutPlayer key={showCurrent ? 'current' : stamp} player={player}
            project={project} edit={preview} media={media} start={start} spaceKeyToPlayOrPause={false}/>
            : <span>{error ? 'Preview unavailable' : 'Loading preview…'}</span>}
        </div>
        <div className="review-meta">
          <div className="review-tabs seg">
            {['Current cut', 'Saved version'].map((label, index) => (
              <button key={label} aria-pressed={showCurrent === (index === 0)} disabled={!candidate || restoring}
                onClick={() => {
                  frame.current = player.current?.getCurrentFrame() ?? start;
                  setShowCurrent(index === 0);
                }}>{label}</button>
            ))}
          </div>
          {!stale && (candidate || !error) && <VersionChanges key={stamp} current={current} saved={candidate}
            disabled={restoring} onJump={jump}/>}
          {problem && <div className="msg error" role="alert">
            {problem} {!showCurrent && 'If you restore this version, the affected footage will stay hidden until you fix it in the editor.'}
          </div>}
          {stale ? <div className="msg error" role="alert">The current cut changed since. <button className="link" onClick={onReopen}>Compare again</button></div>
            : error && <div className="msg error" role="alert">{error}</div>}
        </div>
        <div className="row">
          {isNamed && candidate && <button type="button" className="danger remove-cut" aria-disabled={removing}
            disabled={stale || restoring || showCurrent} onClick={e => void remove(e.currentTarget)}>{removing ? 'Removing…' : 'Remove named cut…'}</button>}
          <button className="primary" title="You can undo a restore" disabled={!candidate || stale || showCurrent || restoring || isCurrent}
            onClick={() => void restore()}>{restoring ? 'Restoring…' : isCurrent ? 'Same as current cut' : 'Restore version'}</button>
        </div>
      </div>}
    </aside>
  );
}
