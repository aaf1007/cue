import React, {useLayoutEffect, useRef, useState} from 'react';
import {coverageLabel, summarizeCoverage} from '../../shared/coverage.ts';
import {effortName, type StudioModel} from '../../shared/assistant.ts';
import {plainExchange, type DesktopReference, type DesktopRequest, type RequestPreview} from '../../shared/desktopAgent.ts';
import type {DesktopVideo} from '../../shared/desktopLibrary.ts';
import {MOVE_NAMES} from '../../shared/effects.ts';
import {defaultMatch, validMatch, type MatchChoices} from '../../shared/referenceMatch.ts';
import {transitionName} from '../../shared/transitions.ts';
import {allowedSharing, chatRequest, checkPreview, matchVideoMessage, recentTurns, referenceStillCount, type Chat, type ChatInput, type Sharing} from './agentChat.ts';
import {desktopApi} from './api.ts';
import {messageOf, providerName, revoke} from './AgentDialogs.tsx';
import {MatchControls} from './MatchControls.tsx';
import {StyleReferencePicker} from './StyleReferencePicker.tsx';

export type Outgoing = {request: DesktopRequest; preview?: RequestPreview; claim: (signal: AbortSignal) => Promise<RequestPreview>};
export type MessageInput = ChatInput & {firstCut:boolean; usedSources:ReadonlySet<string>; cut:string; protections:string};
type RequestProps = {
  input: MessageInput;
  chat: Chat;
  ready?: Outgoing;
  setReady: (value?: Outgoing) => void;
  references?: Pick<DesktopVideo, 'id' | 'title'>[];
  model: StudioModel;
  onEnableSharing: (choice: 'frames' | 'transcript') => void;
  onReferenceChange?:(reference:DesktopReference|undefined,match:MatchChoices)=>void;
  onCollapse: () => void;
  onClose: () => void;
};

// Optional inline controls. The normal send path needs no intermediate UI.
export function MessageContext({input, chat, ready, setReady, references = [], model, onEnableSharing, onReferenceChange, onCollapse, onClose}: RequestProps): React.ReactElement {
  const [sharing, setSharing] = useState(input.sharing);
  const [sceneLabels, setSceneLabels] = useState(!!input.sceneLabels);
  const [match, setMatch] = useState(input.match ?? defaultMatch);
  const [reference, setReference] = useState<DesktopReference | undefined>(input.reference);
  const [importing, setImporting] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const needsReference = !input.revise && !reference && (choosing || chat.draft === matchVideoMessage(input));
  const missing = reference?.kind === 'cut' && !references.some(item => item.id === reference.id);
  const [problem, setProblem] = useState('');
  const prompt = useRef<HTMLPreElement>(null);
  const [more, setMore] = useState(needsReference || !!input.reference);
  const provider = providerName(model);
  const heading = 'Cue’s message to ' + provider;
  useLayoutEffect(() => {
    if (!chat.draft.trim() || importing || needsReference || (reference && !input.range && !validMatch(match))) {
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
    const request = chatRequest({...input, chat, sharing, sceneLabels, reference, match});
    let token: string | undefined;
    let timer: number | undefined;
    let pending: Promise<RequestPreview> | undefined;
    let claimed = false;
    const prepare = (): Promise<RequestPreview> => pending ??= desktopApi.prepare(request, abort.signal);
    // Enter takes ownership of this exact request, even during the debounce
    // or frame sampling. Don't extract the same frames or send twice.
    const claim = (signal: AbortSignal): Promise<RequestPreview> => {
      signal.throwIfAborted();
      claimed = true;
      const cancel = (): void => abort.abort();
      signal.addEventListener('abort', cancel, {once:true});
      return prepare().finally(() => signal.removeEventListener('abort', cancel));
    };
    setReady({request, claim});
    setProblem('');
    // Don't restart frame extraction on every keystroke in an open panel.
    const delay = window.setTimeout(() => {
      void prepare().then(preview => {
        if (claimed) return;
        if (abort.signal.aborted) return revoke(preview.id);
        token = preview.id;
        checkPreview(request, preview);
        setReady({request, preview, claim});
        timer = window.setTimeout(() => {
          revoke(preview.id);
          token = undefined;
          pending = undefined;
          setReady({request, claim});
          setProblem('This preview expired. Cue will check your selected context again when you send.');
        }, preview.expiresAt - Date.now());
      }).catch(error => {
        if (claimed || abort.signal.aborted) return;
        if (token) revoke(token);
        token = undefined;
        pending = undefined;
        setReady({request, claim});
        setProblem(messageOf(error));
      });
    }, chat.draft === input.chat.draft ? 0 : 250);
    return () => {
      window.clearTimeout(delay);
      window.clearTimeout(timer);
      if (claimed) return;
      abort.abort();
      if (token) revoke(token);
    };
  }, [input, chat, sharing, sceneLabels, reference, match, missing, importing, needsReference, setReady]);

  const recent = plainExchange({...input, sharing, sceneLabels, reference}) ? recentTurns(input) : 0;
  const choices: [keyof Sharing, string, boolean?][] = [
    ['details', input.revise ? 'Preview timeline' : input.firstCut ? 'Clip list' : 'Timeline', !!input.revise],
    ['frames', 'Still frames'],
    ['transcript', 'Transcript'],
    ['notes', 'Notes & style guidance', !!input.range || !sharing.details || !sharing.transcript],
    ['history', 'Previous messages', !!input.range || !input.chat.turns.length || !sharing.notes || !sharing.frames],
  ];
  const change = (key: keyof Sharing, checked: boolean): void => {
    if (key === 'details' && !checked) {
      onReferenceChange?.(undefined,match);
      setReference(undefined);
      setSceneLabels(false);
      setChoosing(false);
    }
    if (checked && ((key === 'frames' && !input.allowFrames) || (key === 'transcript' && !input.allowTranscript))) {
      onEnableSharing(key);
      setSharing({...sharing, [key]:true, history:false});
      return;
    }
    setSharing(allowedSharing({...input, sceneLabels, reference}, {...sharing, [key]:checked}));
  };
  const choice = ([key, label, disabled]: typeof choices[number]): React.ReactElement =>
    <label key={key}><input type="checkbox" checked={sharing[key]} aria-label={label}
      disabled={disabled || importing} onChange={event => change(key, event.target.checked)}/>{label}</label>;
  const preview = ready?.preview;
  const analysis = preview?.analysis;
  const sourceCount = preview?.sourceCount;
  const sheets = preview?.frames.filter(frame => frame.cells).length ?? 0;
  const footageStills = preview?.frames.filter(frame => !frame.reference).length ?? 0;
  return <section className="cue-request-content cue-message-context" aria-label="Included context"
    onKeyDown={event => {
      if (event.key === 'Escape' && !importing) {event.stopPropagation(); onCollapse();}
    }}>
      <button type="button" className="cue-context-reset" disabled={importing} onClick={onClose}>Reset</button>
      <fieldset>
        <legend>What Cue sees</legend>
        <div className="cue-choices">{choices.slice(0,3).map(choice)}{recent > 0 && choice(['history', 'Recent chat'])}</div>
        {sharing.details && input.firstCut && input.direction && !input.range && <div className="cue-choices">
          <label><input type="checkbox" checked={sceneLabels} aria-label="Scene labels" disabled={importing}
            onChange={event=>{setSceneLabels(event.target.checked); setSharing({...sharing,history:false});}}/>
            Scene labels · text only, this message</label>
        </div>}
        {recent > 0 && sharing.history && <p className="cue-chat-caption">
          Includes the last {recent === 1 ? 'message and reply' : recent + ' messages and replies'} with this model.
        </p>}
        <p className="cue-chat-caption" role="status">
          {!sharing.details ? <><b>{choices[0][1]} off.</b> Include it to let Cue edit your footage.</> :
            !input.firstCut ? 'Timeline includes clip numbers, timing, selection and style.' :
            sourceCount === 0 ? <><b>No clips included.</b> Check for missing, protected or reference-only media.</> :
            <>{sourceCount !== undefined && <b>{sourceCount} {sourceCount === 1 ? 'clip' : 'clips'} included. </b>}
              {provider} gets clip numbers, durations, style and any shot times picked on this Mac. Filenames stay private.</>}
          {sharing.details && !sharing.frames && ' Add stills for visual context.'}
        </p>
        {(!input.allowFrames || !input.allowTranscript) && <p className="cue-chat-caption">
          Selecting {[!input.allowFrames && 'stills', !input.allowTranscript && 'a transcript'].filter(Boolean).join(' or ')} also enables sharing in Settings. Both start off for each message.
        </p>}
        <details className="cue-request-more" open={more} onToggle={event => setMore(event.currentTarget.open)}>
          <summary>{input.revise ? 'Notes and history' : 'Reference, notes and history'}{(reference || sharing.notes) &&
            ' · ' + [reference && 'reference', sharing.notes && 'notes', sharing.history && 'history'].filter(Boolean).join(', ') + ' included'}</summary>
          {!input.revise && <StyleReferencePicker project={input.video.projectId} usedSources={input.usedSources} cuts={references}
            enabled={sharing.details} allowFrames value={reference} importing={importing}
            needsReference={needsReference}
            onImport={busy => {
              setImporting(busy);
              if (busy) {
                onReferenceChange?.(undefined,match);
                setReference(undefined);
                setChoosing(true);
              }
            }}
            onChange={next => {
              if (next?.kind === 'file' && next.frames && !input.allowFrames) onEnableSharing('frames');
              if (next && recent) setSharing({...sharing, history:false});
              setChoosing(false);
              setReference(next);
              onReferenceChange?.(next,match);
            }}/> }
          {reference && !input.range && <MatchControls value={match} onChange={value=>{
            setMatch(value);
            onReferenceChange?.(reference,value);
          }} firstCut={input.firstCut}/>}
          {analysis && <div className="cue-reference-summary" role="status">
            <b>{analysis.shots} estimated {analysis.shots === 1 ? 'shot' : 'shots'} · {analysis.seconds} s</b>
            <span>{analysis.medianSeconds} s median shot{analysis.looks.length ? ' · ' + analysis.looks.join(', ') : ' · No clear grade'}</span>
            {!!analysis.moves?.length && <span>Camera movement · {analysis.moves.map(type => MOVE_NAMES[type]).join(', ')}</span>}
            {!!analysis.transitions?.length && <span>Transitions · {analysis.transitions.map(transitionName).join(', ')}</span>}
            {analysis.titleY != null && <span>Fixed headline about {Math.round(100 * analysis.titleY)}% from the top</span>}
            {analysis.textUnavailable && <span>Couldn’t check text in this reference. Try again to match captions and titles.</span>}
            {analysis.captionY != null && <span>Centered captions about {Math.round(100 * analysis.captionY)}% from the top</span>}
          </div>}
          <div className="cue-choices">{choices.slice(3, recent ? 4 : 5).map(choice)}</div>
          <p className="cue-chat-caption">
            {reference?.kind === 'cut' && ' The reference shares timing, text styling, shot effects and transitions only. Its words, media and notes stay private.'}
            {!sharing.details ? ' Select ' + choices[0][1] + ' to choose a reference.' :
              !input.revise && !reference && ' Imported references stay in this project’s Library, off the timeline.'}
            {input.range ? ' A range excludes notes and previous messages.' :
              ' Notes require ' + choices[0][1] + ' and Transcript. Sharing conversations with attachments also requires notes and stills.'}
          </p>
        </details>
      </fieldset>
      {problem ? <p className="cue-chat-error" role="alert">{problem}</p> : preview ?
        <section className="cue-outgoing" aria-label="Outgoing content">
          <p className="cue-chat-caption">{model.label}{preview.effort && ' · '+effortName(preview.effort)+' effort'}</p>
          {preview.coverage && <details className="cue-request-more">
            <summary>On this Mac · {coverageLabel(summarizeCoverage(preview.coverage))}</summary>
            <p className="cue-chat-caption">{sceneLabels ? 'Sharing estimated labels and sample times.' : 'Labels stay on this Mac.'} Labels can be wrong.</p>
            {preview.coverage.takes.map(({alias,evidence},index)=><p key={alias} className="cue-chat-caption">
              <b>Clip {index+1} · </b>{evidence.status==='visual' ? evidence.samples.filter(s=>s.labels.length)
                .map(s=>s.at.toFixed(1)+'s '+s.labels.join(', ')).join(' · ') :
                evidence.samples.length ? 'Timing only · no clear subject' : 'Timing only · couldn’t inspect frames'}
            </p>)}
          </details>}
          {preview.skills?.map(skill=><details className="cue-request-more" key={skill.id}>
            <summary>{skill.name} · {skill.role} · {skill.version.slice(0,7)}</summary>
            <p className="cue-chat-caption">{skill.reason}. Only written guidance is included.</p>
            {skill.omitted.length>0 && <p className="cue-chat-caption">Skipped {skill.omitted.join(', ')}</p>}
          </details>)}
          {!!preview.omitted?.length && <div className="cue-omissions" role="status">
            <b>Not included</b>
            <ul>{preview.omitted.map(({kind, reason}, index) =>
              <li key={index}><b>{kind}</b> · {reason}</li>)}</ul>
          </div>}
          <details className="cue-request-more" onToggle={event => {
            // The provider instructions come first. Open at the message and included context.
            if (event.currentTarget.open && prompt.current) prompt.current.scrollTop = prompt.current.scrollHeight;
          }}>
            <summary>{heading} · {sheets ? <>
              {referenceStillCount(preview)} reference stills in {sheets} sheets
              {!!footageStills && ' · '+footageStills+' footage still'+(footageStills === 1 ? '' : 's')}
            </> : preview.frames.length+' still'+(preview.frames.length === 1 ? '' : 's')}</summary>
            <p className="cue-chat-caption">The {provider} CLI may add its own instructions.</p>
            <pre tabIndex={0} aria-label={heading} ref={prompt}>{preview.prompt}</pre>
          </details>
          {preview.frames.length > 0 && <div className="cue-request-frames">
            {preview.frames.map(({description,url,cells}, index) =>
              <figure key={index} data-sheet={cells}><img src={url} alt={description}/><figcaption>{description}</figcaption></figure>)}
          </div>}
        </section> : <p role="status">{importing ? 'Importing into Library…' : needsReference ?
          'Choose a reference video.' : !chat.draft.trim() ? 'Type a message to see the outgoing content.' : reference?.kind === 'file' ?
          'Analyzing the reference on this Mac…' : input.firstCut && sharing.details && !sharing.frames && !sharing.transcript ?
          'Finding moments on this Mac…' : 'Preparing a local preview…'}</p>}
  </section>;
}
