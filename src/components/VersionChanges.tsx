import React, {useMemo} from 'react';
import type {EditDoc} from '../../shared/types.ts';
import {compareVersions, type VersionChange, type VersionJump} from '../versionCompare.ts';
import '../versionCompare.css';

type Props = {
  current: EditDoc;
  saved?: EditDoc; // undefined while it loads
  disabled: boolean;
  onJump: (jump: VersionJump) => void;
};

const OPEN_LIMIT = 4; // with more changes than this, the groups start closed

export function VersionChanges({current, saved, disabled, onJump}: Props): React.ReactElement {
  const groups = useMemo(() => saved && compareVersions(current, saved), [current, saved]);
  const open = !!groups && groups.reduce((total, group) => total + group.changes.length, 0) <= OPEN_LIMIT;
  const row = ({label, detail, jump}: VersionChange): React.ReactElement => {
    const words = <span><b>{label}</b>{detail && <span>{detail}</span>}</span>;
    if (!jump) return <div>{words}</div>;
    const place = jump.inCurrent ? 'current cut' : 'saved version';
    return <button disabled={disabled} title={'Show in the ' + place} onClick={() => onJump(jump)}>
      {words} <small>{jump.seconds.toFixed(2)} s in {place}</small>
    </button>;
  };
  return (
    <section className="version-compare" aria-label="What restoring changes">
      {!groups ? <p>Comparing with the current cut…</p>
        : !groups.length ? <p>This version matches the current cut. Restoring it changes nothing.</p>
        : <>
          <b>Restoring this version will:</b>
          {groups.map(({verb, title, changes}) => (
            <details key={verb} open={open}>
              <summary>{title}</summary>
              <ul>{changes.map((change, i) => <li key={i}>{row(change)}</li>)}</ul>
            </details>
          ))}
        </>}
    </section>
  );
}
