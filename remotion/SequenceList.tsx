import React from 'react';
import {useCurrentFrame, useRemotionEnvironment} from 'remotion';
import type {Span} from '../shared/timing.ts';

type Props<T extends Span> = {
  items: readonly T[];
  offset?: number;
  premount?: number;
  postmount?: number;
  children: (item: T) => React.ReactNode;
};

// Preserve paint order, including overlapping captions and transitions. Only this small
// component subscribes to the clock, so moving the playhead never rebuilds the schedule.
function PlayingSequences<T extends Span>({items, offset = 0, premount = 0, postmount = 0, children}: Props<T>) {
  const frame = useCurrentFrame() + offset;
  const active = items.filter(({from, len}) => frame >= from - premount && frame < from + len + postmount);
  return <>{active.map(children)}</>;
}

export function SequenceList<T extends Span>(props: Props<T>) {
  // Rendering and Remotion Studio still get the complete composition.
  return useRemotionEnvironment().isPlayer ? <PlayingSequences {...props} /> : <>{props.items.map(props.children)}</>;
}
