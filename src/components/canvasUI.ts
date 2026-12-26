// The editor state the canvas overlay needs, shared through a context around the Player (so a
// selection change re-renders the overlay, not the video).
import {createContext, useContext} from 'react';
import type {TextPart} from '../../shared/texts.ts';
import type {Sel, Update} from './EditView.tsx';

export type Box = {x: number; y: number; width: number; height: number}; // composition px
export type {TextPart}; // the [data-text-part] lines, named like their TextItem fields
export type Typing = {id: string; part: TextPart; selectAll?: boolean};

export type CanvasUI = {
  active: boolean; // false outside the editor (the preview test page): the overlay draws nothing
  selection: Sel;
  playing: boolean; // playing, or a play waiting for the audio output to wake (EditView)
  typing: Typing | null; // the line being typed into on the canvas
  onSelect: (s: Sel) => void;
  update: Update;
  endGroup: () => void;
  pause: () => void;
  onType: (id: string, part?: TextPart) => void; // start typing into a text
  finishTyping: () => void; // typing committed (Esc, ⌘Enter, a click elsewhere)
  onGesture: (active: boolean) => void; // a drag or resize began or ended (the autosave waits)
  flash: ReadonlySet<string>; // ids changed by the last reload from disk
  overlayFailed: () => void; // the overlay threw and is gone (its error boundary): no typing on the canvas
  onAudioContext: (ac: AudioContext | null) => void; // the Player's audio context (EditView waits for it to run before playing)
};

const noop = () => {};
export const CanvasUIContext = createContext<CanvasUI>({
  active: false, selection: null, playing: false, typing: null, onSelect: noop, update: noop, endGroup: noop, pause: noop, onType: noop, finishTyping: noop, onGesture: noop, flash: new Set(), overlayFailed: noop, onAudioContext: noop,
});
export const useCanvasUI = () => useContext(CanvasUIContext);

export const OUTLINE = '#18E0FF'; // outlines, handles, the caret: a colour no render may contain (ui-check scans for it)
export const GUIDE = '#FF3DD8'; // snap guides and the flash of changed texts
