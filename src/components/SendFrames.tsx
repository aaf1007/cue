// "Send frames" for a first cut, on Home and in an editor with nothing on the timeline: on, unless the creator turned
// it off in either place.
import React, {useState} from 'react';
import {FRAMES} from '../../shared/assistant.ts';
import {read, write} from '../workspace.ts';

export const sendsFrames = (): boolean => read('studio.home.frames') !== '0';

export function useSendFrames(): [boolean, React.ReactNode] {
  const [frames, setFrames] = useState(sendsFrames);
  return [frames, (
    <label className="send-frames" title={`Up to ${FRAMES.clips} small stills of your clips go with your request, so the cut is made from what they show. Without them, only names and lengths are known.`}>
      <input type="checkbox" checked={frames} onChange={(e) => {setFrames(e.target.checked); write('studio.home.frames', e.target.checked ? null : '0');}}/>
      Send frames
    </label>
  )];
}
