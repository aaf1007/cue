import React from 'react';
import type {EditDoc} from '../../shared/types.ts';
import {ChatDialog} from './AgentDialogs.tsx';
import {useEditing} from './EditingContext.tsx';

type Props = {video:string; edit?:EditDoc; busy:boolean; onClose:()=>void; onUse:(message:string)=>void};

export function Decisions({video,edit,busy,onClose,onUse}:Props) {
  const {book} = useEditing();
  const {locks,decisions,assumptions} = book.read(video);
  const locked = edit?.clips.flatMap((clip,index)=>locks.includes(clip.id) ? [{id:clip.id,number:index+1}] : []) ?? [];
  return <ChatDialog title="Decisions & locks" onClose={onClose}>
    <div className="cue-request-content cue-decisions">
      <p>Saved with this video on your Mac. Add a choice to your message to use it in another chat.</p>
      <h3>Locked shots</h3>
      {locked.length ? <div className="cue-chat-actions">
        {locked.map(shot=><button key={shot.id} type="button" disabled={busy}
          title="Allow Cue to edit this shot again" onClick={()=>book.toggleLock(video,shot.id)}>Unlock shot {shot.number}</button>)}
      </div> : <p>Lock a shot in the storyboard to keep its picture, sound and timing in place.</p>}
      <h3>Creative choices</h3>
      {!decisions.length && <p>Your answers and delegated choices will appear here.</p>}
      {decisions.toReversed().map(({turn,question,answer,explanation})=><section key={turn}>
        <b>{question}</b>
        <p>{answer ?? 'Awaiting your answer'}</p>
        {explanation && <p>{explanation}</p>}
        <div className="cue-chat-actions">
          <button type="button" disabled={busy} onClick={()=>{
            book.reopen(video,turn);
            onClose();
          }} title="Return to Direct with me and bring back this question. Locked shots stay locked.">
            {answer ? 'Reopen choice' : 'Answer next'}
          </button>
          {answer && <button type="button" disabled={busy} onClick={()=>{
            onClose();
            onUse([question,answer,explanation].filter(Boolean).join(' '));
          }} title="Copy this choice into your draft for review before sending">Add to message</button>}
        </div>
      </section>)}
      {assumptions.length>0 && <><h3>Latest assumptions</h3>
        {assumptions.map((text,i)=><p key={i}>{text}</p>)}</>}
    </div>
  </ChatDialog>;
}
