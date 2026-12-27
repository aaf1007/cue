import {defaultMatch, validMatch} from '../../shared/referenceMatch.ts';
import {MatchControls} from './MatchControls.tsx';
import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {PlayerRef} from '@remotion/player';
import type {StudioModel} from '../../shared/assistant.ts';
import {reviewMoments} from '../../shared/comparison.ts';
import type {DesktopReference, DesktopRequest, RequestPreview} from '../../shared/desktopAgent.ts';
import {ReferenceReview} from './ReferenceReview.tsx';
import type {DesktopMedia, DesktopVideo} from '../../shared/desktopLibrary.ts';
import {MOVE_NAMES} from '../../shared/effects.ts';
import {transitionName} from '../../shared/transitions.ts';
import {totalFrames, type EditDoc, type MediaInfo} from '../../shared/types.ts';
import {CutPlayer} from '../components/CutPlayer.tsx';
import {IconClose} from '../components/icons.tsx';
import {allowedSharing, chatRequest, checkPreview, initialReviewMoment, matchVideoMessage, reviewLoop, type ChatInput, type Sharing, type Turn} from './agentChat.ts';
import {desktopApi} from './api.ts';
import {StyleReferencePicker} from './StyleReferencePicker.tsx';
import {useDesktopDialog} from './useDesktopDialog.ts';

export const providerName = (model: StudioModel): string => model.provider === 'Claude' ? 'Claude Code' : 'Codex';
export const policyNames = {Review:'Ask first', Hybrid:'Apply small edits', Ask:'Advice only'};
export const messageOf = (error: unknown): string => error instanceof Error ? error.message : 'Something went wrong. Try again.';
export const revoke = (id: string): void => {
  // Never reuse a token even if the service is offline. Unused tokens expire on the server.
  void desktopApi.revoke(id).catch(() => {});
};

type DialogProps = {title: string; onClose: () => void; children: React.ReactNode; className?: string; busy?: boolean};

export function ChatDialog({title, onClose, children, className = '', busy}: DialogProps): React.ReactElement {
  const dialog = useDesktopDialog({busy, onClose});
  return <dialog {...dialog} className={'cue-chat-dialog ' + className} aria-label={title}>
    <div className="cue-dialog-title">
      <b>{title}</b>
      <button type="button" className="cue-icon" disabled={busy} aria-label="Close" onClick={onClose}><IconClose/></button>
    </div>
    {children}
  </dialog>;
}

export type Outgoing = {request: DesktopRequest; preview: RequestPreview};
type RequestProps = {
  input: ChatInput & {firstCut: boolean; usedSources: ReadonlySet<string>};
  references?: Pick<DesktopVideo, 'id' | 'title'>[];
  model: StudioModel;
  onClose: () => void;
  onSend: (outgoing: Outgoing) => void;
};

export function RequestDialog({input, references = [], model, onClose, onSend}: RequestProps): React.ReactElement {
  const [sharing, setSharing] = useState(input.sharing);
  const [match, setMatch] = useState(defaultMatch);
  const [reference, setReference] = useState<DesktopReference>();
  const [importing, setImporting] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const needsReference = !reference && (choosing || input.chat.draft === matchVideoMessage(input));
  const missing = reference?.kind === 'cut' && !references.some(item => item.id === reference.id);
  const [ready, setReady] = useState<Outgoing>();
  const [problem, setProblem] = useState('');
  const sent = useRef(false);
  const prompt = useRef<HTMLPreElement>(null);
  const provider = providerName(model);
  const heading = 'Cue’s message to ' + provider;
  useLayoutEffect(() => {
    // The provider instructions come first. Start at the message and included context.
    if (prompt.current) prompt.current.scrollTop = prompt.current.scrollHeight;
  }, [ready]);
  useLayoutEffect(() => {
    if (importing || needsReference || (reference && !input.range && !validMatch(match))) {
      setReady(undefined);
      setProblem('');
      return;
    }
    if (missing) {
      setReady(undefined);
      setProblem('The reference is unavailable. Choose another video or remove it.');
      return;
    }
    const abort = new AbortController();
    const request = chatRequest({...input, sharing, reference, match});
    let token: string | undefined;
    let timer: number | undefined;
    setReady(undefined);
    setProblem('');
    void desktopApi.prepare(request, abort.signal).then(preview => {
      if (abort.signal.aborted) return revoke(preview.id);
      token = preview.id;
      checkPreview(request, preview);
      setReady({request, preview});
      timer = window.setTimeout(() => {
        if (sent.current) return;
        revoke(preview.id);
        token = undefined;
        setReady(undefined);
        setProblem('This preview expired. Go back to review your request again.');
      }, preview.expiresAt - Date.now());
    }).catch(error => {
      if (abort.signal.aborted) return;
      if (token) revoke(token);
      token = undefined;
      setProblem(messageOf(error));
    });
    return () => {
      abort.abort();
      window.clearTimeout(timer);
      if (token && !sent.current) revoke(token);
    };
  }, [input, sharing, reference, match, missing, importing, needsReference]);

  const choices: [keyof Sharing, string, boolean?][] = [
    ['details', input.firstCut ? 'Source aliases & durations' : 'Edit details'],
    ['transcript', 'Transcript', !input.allowTranscript],
    ['frames', 'Still frames', !input.allowFrames],
    ['notes', 'Notes & style guidance', !!input.range || !sharing.details || !sharing.transcript],
    ['history', 'Previous messages', !!input.range || !input.chat.turns.length || !sharing.notes || !sharing.frames],
  ];
  const change = (key: keyof Sharing, checked: boolean): void => {
    if (key === 'details' && !checked) {
      setReference(undefined);
      setChoosing(false);
    }
    setSharing(allowedSharing(input, {...sharing, [key]:checked}));
  };
  const analysis = ready?.preview.analysis;
  const sourceCount = ready?.preview.sourceCount;
  return <ChatDialog title="Review request" busy={importing} onClose={onClose}>
    <div className="cue-request-content">
      <div className="cue-request-model"><b>{provider} · {model.label}</b><span>{policyNames[input.policy]}</span></div>
      <p className="cue-request-message">{input.chat.draft}</p>
      <fieldset>
        <legend>Include with this message</legend>
        <div className="cue-choices">{choices.map(([key, label, disabled]) =>
          <label key={key}><input type="checkbox" checked={sharing[key]} aria-label={label}
            disabled={disabled || importing} onChange={event => change(key, event.target.checked)}/>{label}</label>)}</div>
        {input.firstCut && <p className="cue-chat-caption" role="status">
          {!sharing.details ? <><b>Clip list off.</b> Select Source aliases &amp; durations to include your recordings in the plan.</> :
            sourceCount === 0 ? <><b>No clips included.</b> Check for missing, protected or reference-only media.</> :
            <>{sourceCount !== undefined && <b>{sourceCount} {sourceCount === 1 ? 'clip' : 'clips'} included. </b>}
              {provider} gets numbered aliases, durations and style settings. Filenames stay private.</>}
          {input.policy === 'Ask' && <> Advice only gives suggestions. Go back and choose <b>Ask first</b> to review a proposed cut.</>}
        </p>}
        <StyleReferencePicker project={input.video.projectId} usedSources={input.usedSources} cuts={references}
          enabled={sharing.details} allowFrames={input.allowFrames} value={reference} importing={importing}
          needsReference={needsReference}
          onImport={busy => {
            setImporting(busy);
            if (busy) {
              setReference(undefined);
              setChoosing(true);
            }
          }}
          onChange={next => {
            setChoosing(false);
            setReference(next);
          }}/>
        {reference && !input.range && <MatchControls value={match} onChange={setMatch} firstCut={input.firstCut}/>}
        {analysis && <div className="cue-reference-summary" role="status">
          <b>{analysis.shots} estimated {analysis.shots === 1 ? 'shot' : 'shots'} · {analysis.seconds} s</b>
          <span>{analysis.medianSeconds} s median shot{analysis.looks.length ? ' · ' + analysis.looks.join(', ') : ' · No clear grade'}</span>
          {!!analysis.moves?.length && <span>Camera movement · {analysis.moves.map(type => MOVE_NAMES[type]).join(', ')}</span>}
          {!!analysis.transitions?.length && <span>Transitions · {analysis.transitions.map(transitionName).join(', ')}</span>}
          {analysis.titleY != null && <span>Fixed headline about {Math.round(100 * analysis.titleY)}% from the top</span>}
          {analysis.textUnavailable && <span>Couldn’t check text in this reference. Try again to match captions and titles.</span>}
          {analysis.captionY != null && <span>Centered captions about {Math.round(100 * analysis.captionY)}% from the top</span>}
        </div>}
      </fieldset>
      <p className="cue-chat-caption">
        {input.firstCut
          ? 'Include still frames to help pick shots by what they show.'
          : 'Edit details include source aliases, selection, timing and style settings.'}
        {reference?.kind === 'cut' && ' The reference shares timing, text styling, shot effects and transitions only. Its words, media and notes stay private.'}
        {!sharing.details ? ' Select ' + choices[0][1] + ' to choose a reference.' :
          !reference && ' Imported references stay in this project’s Library, off the timeline.'}
        {input.range ? ' A range excludes notes and previous messages.' :
          ' Notes require ' + (input.firstCut ? 'source aliases' : 'edit details') + ' and transcript. Previous messages also require notes and stills.'}
        {(!input.allowFrames || !input.allowTranscript) && ' Enable ' +
          [!input.allowFrames && 'still frames', !input.allowTranscript && 'transcripts'].filter(Boolean).join(' and ') +
          ' in Settings → Agent → Footage sharing.'}
      </p>
      {problem ? <p className="cue-chat-error" role="alert">{problem}</p> : ready ?
        <section className="cue-outgoing" aria-label="Outgoing content">
          {!!ready.preview.omitted?.length && <div className="cue-omissions" role="status">
            <b>Not included</b>
            <ul>{ready.preview.omitted.map(({kind, reason}, index) =>
              <li key={index}><b>{kind}</b> · {reason}</li>)}</ul>
          </div>}
          <b>{heading} · {ready.preview.frames.length} still{ready.preview.frames.length === 1 ? '' : 's'}</b>
          <p className="cue-chat-caption">The {provider} CLI may add its own instructions.</p>
          <pre tabIndex={0} aria-label={heading} ref={prompt}>{ready.preview.prompt}</pre>
          {ready.preview.frames.length > 0 && <div className="cue-request-frames">
            {ready.preview.frames.map(({description,url}, index) =>
              <figure key={index}><img src={url} alt={description}/><figcaption>{description}</figcaption></figure>)}
          </div>}
        </section> : <p role="status">{importing ? 'Importing into Library…' : needsReference ?
          'Choose a style reference or go back to edit your message.' : reference?.kind === 'file' ?
          'Analyzing the reference on this Mac…' : 'Preparing a local preview…'}</p>}
    </div>
    <div className="cue-dialog-actions">
      <button className="cue-pill" disabled={importing} onClick={onClose}>Back</button>
      <button className="cue-pill cue-primary" disabled={!ready} onClick={() => {
        if (!ready || sent.current) return;
        sent.current = true;
        onSend(ready);
      }}>Send to {provider}</button>
    </div>
  </ChatDialog>;
}

export type Comparison = {item: Turn; example?:DesktopMedia; before: EditDoc; after: EditDoc; media: MediaInfo[]};

type ComparisonProps = {comparison: Comparison; busy: boolean; onClose: () => void; onApply?: () => void};

export function ComparisonDialog({comparison, busy, onClose, onApply}: ComparisonProps): React.ReactElement {
  const {item, before, after, media, example} = comparison;
  const moments = useMemo(() => reviewMoments(before, after), [before, after]);
  const player = useRef<PlayerRef>(null);
  const [current, setCurrent] = useState(false);
  const [selected, setSelected] = useState(() => initialReviewMoment(moments, item.target));
  const [frame, setFrame] = useState(selected?.frame ?? 0);
  const [looping, setLooping] = useState(true);
  const edit = current ? before : after;
  const duration = edit.clips.length ? totalFrames(edit) : 0;
  const bounds = reviewLoop(selected?.range, duration);
  const show = (original: boolean): void => {
    if (current === original) return;
    player.current?.pause();
    setFrame(player.current?.getCurrentFrame() ?? frame);
    setCurrent(original);
  };
  const paired = example && item.example && Array.isArray(item.example.lengths) && item.example.lengths.every(v => Number.isSafeInteger(v) && v>0) && frame < duration;
  return <ChatDialog className={'cut-review' + (paired ? ' reference-pair' : '')} title={item.plan!.title} onClose={onClose} busy={busy}>
    <div className="review-body">
      <div className="review-player">
        {paired ? <ReferenceReview key={String(current)} player={player} project={item.project} edit={edit} media={media}
          start={frame} reference={example} lengths={item.example!.lengths} referenceFps={item.example!.referenceFps}/> : frame >= duration ? <span>{duration ? 'No frame at this time' : 'Empty cut'}</span> :
          <CutPlayer key={String(current)} player={player} project={item.project} edit={edit} media={media} start={frame}
            loopRange={looping ? bounds : undefined}/>}
      </div>
      <div className="review-meta">
        <div className="review-tabs">
          <button aria-pressed={current} onClick={() => show(true)}>Current</button>
          <button aria-pressed={!current} onClick={() => show(false)}>Proposed</button>
        </div>
        <p>{edit.clips.length} clip{edit.clips.length === 1 ? '' : 's'} · {(duration / edit.fps).toFixed(2)} s</p>
        {bounds && <label><input type="checkbox" checked={looping} onChange={event => {
          player.current?.pause();
          setLooping(event.target.checked);
        }}/> Loop drawing range</label>}
        {!!moments.length && <div className="review-moments">
          <b>Jump to a change</b>
          {moments.map((moment, index) => <button key={index} title={moment.label} onClick={() => {
            player.current?.pause();
            setSelected(moment);
            setFrame(moment.frame);
            if (moment.frame < duration) player.current?.seekTo(moment.frame);
          }}>
            <time>{(moment.frame / edit.fps).toFixed(2)}s</time><span>{moment.label}</span>
          </button>)}
        </div>}
        <ul>{item.plan!.changes.map((change, index) => <li key={index}>{change}</li>)}</ul>
        {!onApply && <p>Advice only is on. Change edit approval to apply this suggestion.</p>}
        <div className="row">
          <button className="cue-pill" disabled={busy} onClick={onClose}>Back</button>
          {onApply && <button className="cue-pill cue-primary" disabled={busy} onClick={onApply}>{busy ? 'Applying…' : 'Apply'}</button>}
        </div>
      </div>
    </div>
  </ChatDialog>;
}
