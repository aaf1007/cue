import test from 'node:test';
import assert from 'node:assert/strict';
import {inView, isNarrowed, revealImport, sortSources, type BinView} from '../src/binView.ts';
import type {MediaInfo} from '../shared/types.ts';

const source = (name: string, duration: number): MediaInfo => ({
  src: 'raw/' + name, width: 720, height: 1280, duration, rotation: 0, hdr: false, thumb: null, proxy: null,
});
const all: BinView = {query: '', usage: 'all', order: 'default'};
const media: MediaInfo[] = [
  source('IMG_10.MOV', 4), source('IMG_2.MOV', 9), source('beach walk.mp4', 4), source('coffee-2.MOV', 1.5), source('coffee.mp4', 75),
];
const used: ReadonlySet<string> = new Set(['raw/IMG_2.MOV', 'raw/coffee.mp4']);
const names = (list: MediaInfo[]): string[] => list.map(item => item.src.slice(4));
const shown = (change: Partial<BinView>, inCut: ReadonlySet<string> = used): string[] =>
  names(media.filter(item => inView(item.src, inCut, {...all, ...change})));

test('the default view is the full list in its original order', () => {
  assert.equal(sortSources(media, 'default'), media);
  assert.deepEqual(shown({}), names(media));
  assert.equal(isNarrowed(all), false);
  assert.equal(isNarrowed({...all, query: '  ', order: 'name'}), false);
});

test('search ignores case, spacing and word order, and leaves out the raw folder', () => {
  assert.deepEqual(shown({query: ' img '}), ['IMG_10.MOV', 'IMG_2.MOV']);
  assert.deepEqual(shown({query: 'walk  BEACH'}), ['beach walk.mp4']);
  assert.deepEqual(shown({query: 'coffee.mp4'}), ['coffee.mp4']);
  assert.deepEqual(shown({query: 'raw'}), []);
  assert.deepEqual(shown({query: '.*'}), []);
});

test('an accent matches however the filename stores it', () => {
  const [composed, decomposed] = ['caf\u00e9', 'cafe\u0301'];
  assert.ok(inView('raw/' + decomposed + '.mov', used, {...all, query: composed}));
  assert.ok(inView('raw/' + composed + '.mov', used, {...all, query: decomposed}));
});

test('used and unused follow the cut, together with the search', () => {
  assert.deepEqual(shown({usage: 'used'}), ['IMG_2.MOV', 'coffee.mp4']);
  assert.deepEqual(shown({usage: 'unused'}), ['IMG_10.MOV', 'beach walk.mp4', 'coffee-2.MOV']);
  assert.deepEqual(shown({usage: 'unused', query: 'coffee'}), ['coffee-2.MOV']);
  const added = new Set([...used, 'raw/coffee-2.MOV']);
  assert.deepEqual(shown({usage: 'unused', query: 'coffee'}, added), []);
  assert.deepEqual(shown({usage: 'unused', query: 'coffee'}), ['coffee-2.MOV'], 'undo brings it back');
});

test('names sort by number, durations keep ties in the original order, the list is not changed', () => {
  const before = [...media];
  const byName = ['beach walk.mp4', 'coffee.mp4', 'coffee-2.MOV', 'IMG_2.MOV', 'IMG_10.MOV'];
  assert.deepEqual(names(sortSources(media, 'name')), byName);
  assert.deepEqual(names(sortSources(media, 'nameDesc')), byName.toReversed());
  assert.deepEqual(names(sortSources(media, 'shortest')), ['coffee-2.MOV', 'IMG_10.MOV', 'beach walk.mp4', 'IMG_2.MOV', 'coffee.mp4']);
  assert.deepEqual(names(sortSources(media, 'longest')), ['coffee.mp4', 'IMG_2.MOV', 'IMG_10.MOV', 'beach walk.mp4', 'coffee-2.MOV']);
  assert.deepEqual(media, before);
});

test('an import clears only a stale filter that would hide it', () => {
  const stale: BinView = {query: 'beach', usage: 'unused', order: 'longest'};
  assert.deepEqual(revealImport(stale, stale, 'raw/train.mp4', used), {query: '', usage: 'all', order: 'longest'});
  assert.equal(revealImport(stale, stale, 'raw/beach-2.mp4', used), stale);
  const onlyUsed: BinView = {...all, usage: 'used'};
  assert.deepEqual(revealImport(onlyUsed, onlyUsed, 'raw/train.mp4', used), all);
  const typedMeanwhile: BinView = {...stale, query: 'coffee'};
  assert.equal(revealImport(typedMeanwhile, stale, 'raw/train.mp4', used), typedMeanwhile);
  const sortedMeanwhile: BinView = {...stale, order: 'name'};
  assert.deepEqual(revealImport(sortedMeanwhile, stale, 'raw/train.mp4', used), {...all, order: 'name'});
});
