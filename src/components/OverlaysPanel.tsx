// The library's cards, each drawn as the video draws it. A press puts one at the playhead.
import React from 'react';
import {CardLook} from '../../remotion/cards.tsx';
import {lookFor, placementOf} from '../../remotion/styles.ts';
import {CARDS} from '../../shared/cards.ts';
import {hasContent, CARD_NAMES, type CardName, type EditDoc, type TextItem} from '../../shared/types.ts';
import {IconPen} from './icons.tsx';
import '../pictures.css';

const [WIDE, HIGH] = [118, 84]; // px of a tile's face
// How tall each is, about, for its width: enough to show it whole.
const TALL: Partial<Record<CardName, number>> = {note: 300, checklist: 430, steps: 380, receipt: 440, quote: 440, stat: 260, arrow: 330, circle: 270};
const GROUPS: [title: string, cards: CardName[]][] = [
  ['Lists', ['checklist', 'steps', 'receipt', 'note']],
  ['Callouts', ['arrow', 'circle', 'stat', 'quote', 'rating']],
  ['Labels', ['name', 'place', 'search', 'comment', 'alert']],
];

const Face: React.FC<{card: CardName; look: ReturnType<typeof lookFor>}> = React.memo(function Face({card, look}) {
  const {start, w} = CARDS[card];
  const item: TextItem = {id: 'tile-' + card, kind: 'card', text: '', ...start, card, x: 0.5, y: 0, w: undefined, align: undefined};
  const tall = TALL[card] ?? 190;
  const wide = card === 'name' ? 560 : card === 'place' ? 460 : placementOf(item, look).w * 1080 || w;
  const scale = Math.min((WIDE - 18) / wide, (HIGH - 16) / tall);
  return (
    <span className="card-face" aria-hidden="true">
      <span style={{width: 1080, height: tall, transform: `translate(-50%, -50%) scale(${scale})`}}><CardLook item={item} look={look} width={1080} height={1920} /></span>
    </span>
  );
});

export const OverlaysPanel: React.FC<{edit: EditDoc; onDraw: () => void; onAdd: (item: Partial<TextItem> & Pick<TextItem, 'kind'>) => void}> = ({edit, onAdd, onDraw}) => {
  const look = lookFor(edit.style);
  const empty = !hasContent(edit);
  return (
    <div className="presets" data-overlays>
      {empty ? <p className="muted small">Overlays go on top of the video, so add a clip first.</p> : null}
      <button className="big-add ink-open" type="button" disabled={empty} onClick={onDraw} aria-haspopup="dialog">
        <IconPen />Draw
      </button>
      {GROUPS.map(([title, cards]) => (
        <React.Fragment key={title}>
          <h3>{title}</h3>
          <div className="preset-grid">
            {cards.map((card) => (
              <button key={card} type="button" className="preset" data-card={card} disabled={empty} title={`${CARDS[card].does}, at the playhead`} onClick={() => onAdd({kind: 'card', card, ...CARDS[card].start})}>
                <Face card={card} look={look} />
                <span className="preset-name">{CARDS[card].name}</span>
              </button>
            ))}
          </div>
        </React.Fragment>
      ))}
    </div>
  );
};
