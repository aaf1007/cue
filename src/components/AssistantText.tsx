import React from 'react';

// Provider replies are untrusted. Only render simple text formatting. Even in
// an old saved chat, links and HTML stay literal and never fetch any content.
function inline(line: string): React.ReactNode[] {
  return line.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part,i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith('`')) return <code key={i}>{part.slice(1,-1)}</code>;
    return <strong key={i}>{part.slice(2,-2)}</strong>;
  });
}

export const AssistantText = React.memo(function AssistantText({text}: {text:string}): React.ReactElement {
  const blocks: {kind:'p' | 'ul' | 'ol'; lines:string[]}[] = [];
  let previous: typeof blocks[number] | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) {
      previous = undefined;
      continue;
    }
    const list = /^\s*(?:([-+*])|\d+[.)])\s+(.+)$/.exec(line);
    const kind = !list ? 'p' : list[1] ? 'ul' : 'ol';
    if (previous?.kind !== kind) {
      previous = {kind, lines:[]};
      blocks.push(previous);
    }
    previous.lines.push(list?.[2] ?? line);
  }
  return <div className="cue-answer-text">{blocks.map(({kind:Tag, lines},i) =>
    Tag === 'p' ? <p key={i}>{inline(lines.join('\n'))}</p> :
      <Tag key={i}>{lines.map((line,j) => <li key={j}>{inline(line)}</li>)}</Tag>)}</div>;
});
