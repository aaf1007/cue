// The texts of one kind: giving them all what one of them has (its typography, or how it moves).
import {orderText} from '../shared/texts.ts';
import type {EditDoc, TextItem} from '../shared/types.ts';

export const TYPOGRAPHY_KEYS = ['font', 'scale', 'color', 'highlight'] as const;
type Keys = readonly (keyof TextItem)[];

export type PeerCounts = {
  peers: number; // the other texts of the same kind, hidden ones too
  changed: number; // peers that differ in these fields
  overwritten: number; // peers that would lose a value of their own
};

const isPeer = (text: TextItem, source: TextItem): boolean => text.kind === source.kind && text.id !== source.id;
const differs = (text: TextItem, source: TextItem, keys: Keys): boolean => keys.some((key) => text[key] !== source[key]);
const losesOwn = (text: TextItem, source: TextItem, keys: Keys): boolean => keys.some((key) => text[key] != null && text[key] !== source[key]);

export function countPeers(edit: EditDoc, source: TextItem, keys: Keys): PeerCounts {
  const peers = edit.texts.filter((text) => isPeer(text, source));
  return {
    peers: peers.length,
    changed: peers.filter((text) => differs(text, source, keys)).length,
    overwritten: peers.filter((text) => losesOwn(text, source, keys)).length,
  };
}

// Give every peer these fields of the source. One the source leaves unset is removed from the peers, so they follow the
// video's style as it does. With nothing to change, the same edit comes back (no undo step).
export function copyToPeers(edit: EditDoc, sourceId: string, keys: Keys): EditDoc {
  const source = edit.texts.find((text) => text.id === sourceId);
  if (!source || !countPeers(edit, source, keys).changed) return edit;
  const copied = Object.fromEntries(keys.map((key) => [key, source[key]]));
  return {
    ...edit,
    texts: edit.texts.map((text) => (isPeer(text, source) && differs(text, source, keys) ? orderText({...text, ...copied}) : text)),
  };
}
