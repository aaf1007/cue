// Find and replace for the words of the cut: the Text track's button (and the / key) and its dialog. The
// dialog sits beside the video, so a result picked in it shows in the preview while it stays open.
import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal, flushSync} from 'react-dom';
import type {PlayerRef} from '@remotion/player';
import type {EditDoc} from '../../shared/types.ts';
import {findMatches, matchCount, matchPage, matchSummary, matchTime, PAGE_SIZE, pageOf, replaceMatches, type TextMatch} from '../findText.ts';
import type {TextPart} from './canvasUI.ts';
import type {Sel, Update} from './EditView.tsx';
import '../findText.css';

type Props = {
  player: PlayerRef | null;
  edit: EditDoc;
  onSelect: (selection: Sel) => void;
  onSeek: (frame: number) => void;
  update: Update;
};
type Terms = {query: string; replacement: string; matchCase: boolean};
type DialogProps = Props & {terms: Terms; setTerms: (terms: Terms) => void; onClose: () => void};

const FIELD_NAMES: Record<TextPart, string> = {text: '', time: 'time · ', sub: 'subtitle · ', bar: 'title bar · ', button: 'button · '};
const CHANGED = 'The cut changed, so nothing was replaced. Check the matches again.';

export function FindText(props: Props): React.ReactElement {
  const {player} = props;
  const [open, setOpen] = useState(false);
  const [terms, setTerms] = useState<Terms>({query: '', replacement: '', matchCase: false}); // kept for the next time it opens
  const show = (): void => {
    player?.pause();
    setOpen(true);
  };

  useEffect(() => {
    if (open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return; // Shift types it on some keyboards
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
      if (document.querySelector('dialog[open], [role="dialog"]')) return;
      event.preventDefault();
      show();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, player]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <button type="button" className="find-open" aria-haspopup="dialog" aria-keyshortcuts="/" aria-label="Find and replace text"
        title="Find and replace text (/)" onClick={(event) => {event.stopPropagation(); show();}}>
        <svg className="icon" width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" /><path d="m10.4 10.4 3.1 3.1" />
        </svg>
        <span>Text</span>
      </button>
      {open ? <FindDialog {...props} terms={terms} setTerms={setTerms} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function FindDialog({player, edit, onSelect, onSeek, update, terms, setTerms, onClose}: DialogProps): React.ReactPortal {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const summary = useRef<HTMLParagraphElement>(null);
  const [active, setActive] = useState(''); // the match last shown in the preview
  const [review, setReview] = useState<EditDoc | null>(null); // the cut "Replace all" is being reviewed on
  const [notice, setNotice] = useState('');
  const [wantedPage, setPage] = useState(0); // matchPage keeps it in range
  const {query, replacement, matchCase} = terms;
  const matches = useMemo(() => findMatches(edit, query, matchCase), [edit, query, matchCase]);
  const matchesRef = useRef(matches); // the newest, for replaceOne once its edit is in
  matchesRef.current = matches;
  const changes = matches.filter((match) => match.hit !== replacement); // the rest already read that way
  const reviewing = review === edit;
  const shown = reviewing ? changes : matches;
  const {page, last, start, rows} = matchPage(shown, wantedPage);

  // A layout effect, so it closes while still in the page and the browser gives the focus back.
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    search.current!.focus();
    search.current!.select();
    // A clicked button gives up the focus (focusRelease.ts), and keys then go to the page behind: the
    // editor's shortcuts must not get them.
    const guard = (event: KeyboardEvent): void => {
      if (!(event.target instanceof Node && modal.contains(event.target))) event.stopPropagation();
    };
    window.addEventListener('keydown', guard, true);
    return () => {
      window.removeEventListener('keydown', guard, true);
      modal.close();
    };
  }, []);

  // A layout effect, so a new page starts at its top before the match shown on it is scrolled to.
  useLayoutEffect(() => {
    list.current?.scrollTo(0, 0);
  }, [page, query, matchCase]);

  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({block: 'nearest'});
  }, [active]);

  const change = (patch: Partial<Terms>): void => {
    setTerms({...terms, ...patch});
    if (patch.replacement === undefined) setPage(0); // other results; a new replacement keeps the place
    setReview(null);
    setNotice('');
  };
  const focusSummary = (): void => {
    requestAnimationFrame(() => summary.current?.focus());
  };
  const show = (match: TextMatch): void => {
    player?.pause();
    onSelect({kind: 'text', id: match.id});
    if (match.seek !== null) onSeek(match.seek);
    setActive(match.key);
    setNotice('');
  };
  // Enter in the Find field shows the next match, Shift+Enter the one before, on whichever page it is.
  const step = (event: React.KeyboardEvent): void => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || !shown.length) return;
    event.preventDefault();
    const index = shown.findIndex((match) => match.key === active);
    const next = event.shiftKey ? (index > 0 ? index : shown.length) - 1 : (index + 1) % shown.length;
    setPage(pageOf(next));
    show(shown[next]);
  };
  // One update, so one undo step. It is checked against the newest cut, not the one on screen.
  const apply = (targets: TextMatch[]): boolean => {
    let applied = false;
    update((current) => {
      const next = replaceMatches(current, targets, replacement);
      applied = next !== current;
      return next;
    });
    setReview(null);
    setNotice(applied ? '' : CHANGED);
    return applied;
  };
  const replaceOne = (match: TextMatch, index: number): void => {
    if (!apply([match])) return;
    show(match);
    // On to the next result, past any new match inside the replacement itself, turning the page if it is there.
    requestAnimationFrame(() => {
      const next = index + matchesRef.current.length - matches.length + 1;
      if (next >= matchesRef.current.length) {
        summary.current?.focus();
        return;
      }
      flushSync(() => setPage(pageOf(next)));
      list.current?.querySelectorAll<HTMLButtonElement>('.find-hit')[next % PAGE_SIZE]?.focus();
    });
  };
  const startReview = (): void => {
    setNotice('');
    setReview(edit);
    focusSummary();
  };
  const replaceAll = (): void => {
    if (!apply(changes)) return;
    setNotice(`Replaced ${matchSummary(changes)}. One Undo brings them back.`);
    focusSummary();
  };

  const status = (): string => {
    if (notice) return notice;
    if (reviewing) {
      const usesDefault = !replacement && changes.some(({field, start, end, value}) => (field === 'bar' || field === 'button') && end - start === value.length);
      return [`Replace ${matchSummary(changes)}?`, replacement ? '' : 'The words are removed and each text stays.',
        usesDefault ? 'An empty popup bar or button shows its default words.' : '', 'One Undo brings them back.'].filter(Boolean).join(' ');
    }
    if (review) return CHANGED;
    if (!query) return 'Type the words to find.';
    return matches.length ? `${matchSummary(matches)}.` : 'No matches.';
  };

  return createPortal(
    // Clicks and keys stay in here: React would pass them on to the timeline the button sits in.
    <dialog ref={dialog} className="find-dialog" aria-label="Find and replace text" onClose={onClose}
      onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      <div className="review-top">
        <b>Find and replace</b>
        <button type="button" aria-label="Close find and replace" onClick={onClose}>×</button>
      </div>
      <div className="find-fields">
        <label className="field col">
          <span>Find</span>
          <input ref={search} value={query} autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="search"
            aria-describedby="find-scope" onChange={(event) => change({query: event.target.value})} onKeyDown={step} />
        </label>
        <label className="field col">
          <span>Replace with</span>
          <input value={replacement} autoComplete="off" autoCapitalize="off" placeholder="Nothing (removes the words)"
            onChange={(event) => change({replacement: event.target.value})} />
        </label>
        <label className="field check">
          <input type="checkbox" checked={matchCase} onChange={(event) => change({matchCase: event.target.checked})} />
          <span>Match case</span>
        </label>
        <p id="find-scope" className="muted small">Searches every text in the cut, including hidden and off-screen ones. Notes and a popup’s default words are left out.</p>
      </div>
      {/* aria-disabled at either end, not disabled: the button keeps focus. Before the list, so Tab goes on to its first result. */}
      {last > 0 ? (
        <div className="find-pages" role="group" aria-label="Pages of results">
          <button type="button" aria-label="Previous page" aria-disabled={page === 0 || undefined} onClick={() => setPage(page - 1)}>Previous</button>
          <span aria-live="polite">{`${start + 1} – ${start + rows.length} of ${shown.length}`}</span>
          <button type="button" aria-label="Next page" aria-disabled={page === last || undefined} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      ) : null}
      {shown.length ? (
        <ul ref={list} className="find-results" aria-label={reviewing ? 'Replacements to review' : 'Matches'}>
          {rows.map((match, index) => (
            <li key={match.key}>
              <button type="button" className="find-hit" aria-current={match.key === active ? 'true' : undefined} title="Show in the preview" onClick={() => show(match)}>
                <span className="find-source">
                  <span className={`kind ${match.kind}`}>{match.kind}</span> {FIELD_NAMES[match.field]}{matchTime(match.from, edit.fps)}
                  {match.unseen ? <em> · {match.unseen}</em> : null}
                </span>
                <span className="find-words">
                  {match.before}
                  {reviewing ? <><del>{match.hit}</del><ins>{replacement}</ins></> : <mark>{match.hit}</mark>}
                  {match.after}
                </span>
              </button>
              {reviewing ? null : (
                <button type="button" disabled={match.hit === replacement} title={match.hit === replacement ? 'Already reads this way' : undefined}
                  aria-label={`Replace “${match.hit}” in the ${match.kind} at ${matchTime(match.from, edit.fps)}`} onClick={() => replaceOne(match, start + index)}>Replace</button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="find-foot">
        <p ref={summary} role="status" tabIndex={-1}>{status()}</p>
        {/* Back takes the place of Review all, so a double click never confirms. */}
        {reviewing ? (
          <div className="row">
            <button type="button" onClick={() => {setReview(null); focusSummary();}}>Back</button>
            <span className="spacer" />
            <button type="button" className="primary" onClick={replaceAll}>Replace {matchCount(changes.length)}</button>
          </div>
        ) : (
          <button type="button" disabled={!changes.length} onClick={startReview}>Review all{changes.length ? ` (${changes.length})` : ''}</button>
        )}
      </div>
    </dialog>, document.body,
  );
}
