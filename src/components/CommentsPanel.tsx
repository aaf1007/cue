import {hasContent} from '../../shared/types.ts';
// Comments on the cut: the panel that lists them, the pins over the video and the marks on the timeline's ruler. A new one is
// for the moment at the playhead when it is typed in the panel, and for a place in the picture when the video is clicked:
// then it is typed there (CommentBox.tsx).
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {addComment, commentName, commentsInOrder, findComment, patchComment, removeComment, type Placed} from '../../shared/comments.ts';
import type {Comment, EditDoc} from '../../shared/types.ts';
import {spotIn, type Spot} from '../commentDraft.ts';
import type {Update} from './EditView.tsx';
import {timecode} from '../navigation.ts';
import {newId} from '../util.ts';
import {IconCheck, IconComment, IconPlace, IconTrash} from './icons.tsx';
import '../comments.css';

export type Commenting = {
  chosen: string | null;
  choose: (id: string | null) => void;
  words: string; // typed in the panel so far
  setWords: (words: string) => void;
  placing: boolean; // the next press on the video is the place the new one is about
  begin: () => void; // a new one, from the keyboard or its button
  stop: () => void;
  draft: Comment | null; // the one being typed on the picture
  open: (draft: Comment) => void;
  close: () => void;
};
export function useCommenting(): Commenting {
  const [chosen, choose] = useState<string | null>(null);
  const [words, setWords] = useState('');
  const [placing, setPlacing] = useState(false);
  const [draft, setDraft] = useState<Comment | null>(null);
  const begin = useCallback(() => {
    choose(null);
    setPlacing(true);
  }, []);
  const stop = useCallback(() => setPlacing(false), []);
  const close = useCallback(() => setDraft(null), []);
  // Words typed in the panel before the place was picked go along to it.
  const carried = placing && !draft ? words : '';
  const open = useCallback((next: Comment) => {
    setPlacing(false);
    setDraft({...next, text: carried});
    if (carried) setWords('');
  }, [carried]);
  return useMemo(() => ({chosen, choose, words, setWords, placing, begin, stop, draft, open, close}), [chosen, words, placing, begin, stop, draft, open, close]);
}

export const at = (frame: number, fps: number): string => timecode(frame, fps).slice(1).join(':');
const FILTERS = ['open', 'resolved', 'all'] as const;
type Filter = (typeof FILTERS)[number];
const NAMES: Record<Filter, string> = {open: 'Open', resolved: 'Resolved', all: 'All'};
const NONE: Record<Filter, string> = {open: 'Nothing is open. Press C, then click the video where something should change.', resolved: 'Nothing is resolved yet.', all: 'No comments yet. Press C, then click the video where something should change.'};

type Props = {
  edit: EditDoc;
  frame: number;
  commenting: Commenting;
  update: Update;
  endGroup: () => void;
  onJump: (frame: number) => void;
  onAsk: () => void; // the assistant goes through the open ones
  busy: boolean; // it is at work
};

export const CommentsPanel: React.FC<Props> = ({edit, frame, commenting, update, endGroup, onJump, onAsk, busy}) => {
  const {chosen, choose, words, setWords, placing, begin, stop} = commenting;
  const [filter, setFilter] = useState<Filter>('open');
  const composer = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const all = commentsInOrder(edit);
  const open = all.filter(({comment}) => !comment.done).length;
  // One that is resolved while it is the chosen one stays in view until another is chosen.
  const shown = all.map((one, i) => ({...one, n: i + 1})).filter(({comment: {id, done}}) => filter === 'all' || id === chosen || !!done === (filter === 'resolved'));
  useEffect(() => {
    if (placing) composer.current?.focus();
  }, [placing]);
  useEffect(() => {
    if (chosen) list.current?.querySelector(`[data-comment="${CSS.escape(chosen)}"]`)?.scrollIntoView({block: 'nearest'});
  }, [chosen]);
  useEffect(() => stop, [stop]);
  const add = () => {
    const text = words.trim();
    if (!text || !hasContent(edit)) return;
    const id = newId('n');
    update((doc) => addComment(doc, id, {text}, frame));
    setWords('');
    stop();
    setFilter((now) => (now === 'resolved' ? 'open' : now));
    choose(id);
  };
  return (
    <aside className="inspector comments" data-panel="comments" aria-label="Comments">
      <h3>Comments</h3>
      <form className="comment-new" onSubmit={(e) => {
        e.preventDefault();
        add();
      }}>
        <textarea ref={composer} rows={3} value={words} disabled={!hasContent(edit)} aria-label={`New comment at ${at(frame, edit.fps)}`} placeholder={hasContent(edit) ? `Comment at ${at(frame, edit.fps)}` : 'Add a clip first'}
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              add();
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              stop();
              e.currentTarget.blur();
            }
          }} />
        <div className="comment-bar">
          <button type="button" className={`link ${placing ? 'on' : ''}`} aria-pressed={placing} disabled={!hasContent(edit)} onClick={() => (placing ? stop() : begin())}><IconPlace size={14} /> {placing ? 'Click the video…' : 'Pick a place'}</button>
          <button type="submit" className="primary" disabled={!words.trim()}>Comment</button>
        </div>
      </form>
      <div className="seg sound-parts" role="group" aria-label="Which comments">
        {FILTERS.map((one) => <button key={one} type="button" aria-pressed={filter === one} onClick={() => setFilter(one)}>{NAMES[one]}{one === 'open' && open ? ` ${open}` : ''}</button>)}
      </div>
      <div className="comment-list" ref={list}>
        {shown.map(({comment, frame: when, n}) => {
          const {id, text, done, x} = comment;
          const picked = id === chosen;
          return (
            <div key={id} data-comment={id} className={`comment ${picked ? 'on' : ''} ${done ? 'done' : ''}`}>
              <button type="button" className="comment-at" aria-label={`Go to comment ${n}`} onClick={() => {
                choose(id);
                if (when != null) onJump(when);
              }}><b className={x === undefined ? '' : 'pinned'}>{n}</b><span>{when == null ? 'Its clip is gone' : at(when, edit.fps)}</span></button>
              {picked ? (
                <textarea aria-label={`Comment ${n}`} value={text} onChange={(e) => update((doc) => patchComment(doc, id, {text: e.target.value}), {group: `${id}:text`})} onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.blur()}
                  onBlur={() => {
                    endGroup();
                    update((doc) => (findComment(doc, id)?.text.trim() ? doc : removeComment(doc, id)));
                  }} />
              ) : <p onClick={() => {
                choose(id);
                if (when != null) onJump(when);
              }}>{text}</p>}
              <span className="comment-acts">
                <button type="button" className={`icon-btn ${done ? 'on' : ''}`} aria-pressed={!!done} aria-label={done ? 'Reopen' : 'Resolve'} title={done ? 'Reopen' : 'Resolve'} onClick={() => update((doc) => patchComment(doc, id, {done: done ? undefined : true}))}><IconCheck size={16} /></button>
                <button type="button" className="icon-btn" aria-label="Delete comment" title="Delete" onClick={() => update((doc) => removeComment(doc, id))}><IconTrash size={16} /></button>
              </span>
            </div>
          );
        })}
        {shown.length ? null : <p className="muted small">{NONE[filter]}</p>}
      </div>
      {open ? <button type="button" className="field-btn comment-ask" disabled={busy} onClick={onAsk}>{open === 1 ? 'Ask the assistant to do it' : `Ask the assistant to do all ${open}`}</button> : null}
    </aside>
  );
};

type PinsProps = {
  edit: EditDoc;
  frame: number;
  commenting: Commenting;
  onOpen: (id: string) => void;
  onPlace: (spot: Spot) => void;
  focusPlacement?: boolean;
  children?: React.ReactNode; // the box of the one being typed
};
// Over the video: the ones at a place, around their moment, and where the next one goes.
export const CommentPins: React.FC<PinsProps> = ({edit, frame, commenting, onOpen, onPlace, focusPlacement, children}) => {
  const {chosen, placing, draft} = commenting;
  const pin = (x: number, y: number): React.CSSProperties => ({left: `${x * 100}%`, top: `${y * 100}%`});
  const near = commentsInOrder(edit).map((one, i) => ({...one, n: i + 1}))
    .filter(({comment: {id, done, x}, frame: when}) => x !== undefined && when != null && Math.abs(when - frame) <= edit.fps && (!done || id === chosen));
  return (
    <div className="comment-pins">
      {near.map(({comment, n}) => (
        <button key={comment.id} type="button" className={`comment-pin ${comment.id === chosen ? 'on' : ''}`} data-pin={comment.id} style={pin(comment.x!, comment.y!)} title={commentName(comment)} aria-label={`Comment ${n}: ${commentName(comment)}`} onClick={() => onOpen(comment.id)}>{n}</button>
      ))}
      {draft ? <span className="comment-pin on" style={pin(draft.x!, draft.y!)}><IconComment size={12} /></span> : null}
      {children}
      {placing ? (
        <button type="button" className="comment-place" data-placing autoFocus={focusPlacement}
          aria-label="Click a spot to comment. Press Enter to pin the center or Escape to cancel."
          onPointerDown={(e) => {
            e.preventDefault(); // Keep any words in the panel focused until a point is chosen.
            if (e.button === 0) onPlace(spotIn(e.currentTarget.getBoundingClientRect(), e));
          }}
          onClick={e => {if (e.detail === 0) onPlace({x: 0.5, y: 0.5});}} />
      ) : null}
    </div>
  );
};

// On the ruler: the open ones, each at its moment.
export const CommentMarks: React.FC<{comments: Placed[]; x: (frame: number) => number; onOpen: (id: string) => void}> = ({comments, x, onOpen}) => (
  <>
    {comments.map(({comment, frame}) => (frame == null || comment.done ? null : (
      <button key={comment.id} type="button" className="comment-mark" data-mark={comment.id} style={{left: x(frame)}} title={commentName(comment)} aria-label={`Comment: ${commentName(comment)}`}
        onPointerDown={(e) => e.stopPropagation()} onClick={() => onOpen(comment.id)} />
    )))}
  </>
);
