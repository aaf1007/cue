import {orderText} from '../shared/texts.ts';
import type {EditDoc, TextItem} from '../shared/types.ts';

const TYPOGRAPHY_KEYS = ['font', 'scale', 'color', 'highlight'] as const;

export type PeerCounts = {
  peers: number; // the other texts of the same kind, hidden ones too
  changed: number; // peers whose typography differs
  overwritten: number; // peers that would lose a font, size or color of their own
};

const isPeer = (text: TextItem, source: TextItem): boolean => text.kind === source.kind && text.id !== source.id;
const differs = (text: TextItem, source: TextItem): boolean => TYPOGRAPHY_KEYS.some((key) => text[key] !== source[key]);
const losesOwn = (text: TextItem, source: TextItem): boolean => TYPOGRAPHY_KEYS.some((key) => text[key] != null && text[key] !== source[key]);

export function countPeers(edit: EditDoc, source: TextItem): PeerCounts {
  const peers = edit.texts.filter((text) => isPeer(text, source));
  return {
    peers: peers.length,
    changed: peers.filter((text) => differs(text, source)).length,
    overwritten: peers.filter((text) => losesOwn(text, source)).length,
  };
}

// Give every peer the source's typography. A field the source leaves unset is removed from the peers, so
// they follow the video's style as it does. With nothing to change, the same edit comes back (no undo step).
export function applyTypography(edit: EditDoc, sourceId: string): EditDoc {
  const source = edit.texts.find((text) => text.id === sourceId);
  if (!source || !countPeers(edit, source).changed) return edit;
  const {font, scale, color, highlight} = source;
  return {
    ...edit,
    texts: edit.texts.map((text) => (isPeer(text, source) && differs(text, source) ? orderText({...text, font, scale, color, highlight}) : text)),
  };
}
