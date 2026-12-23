import test from 'node:test';
import assert from 'node:assert/strict';
import {listShots, moveShot, shotChecklist, type Shot} from '../src/shots.ts';

const shots: Shot[] = [
  {text: 'Wide of the door', done: false},
  {text: 'Coffee pour', done: true},
  {text: '  ', done: false},
  {text: ' Train\n window ', done: false},
];
const idea = {title: ' Rainy  morning ', project: 'videos/rainy-morning', shots};
const order = (list: Shot[]): string[] => list.map(shot => shot.text.trim());

test('remaining shots keep their index in the full list', () => {
  assert.deepEqual(listShots(shots, true).map(({index}) => index), [0, 2, 3]);
  assert.deepEqual(listShots(shots, false).map(({index}) => index), [0, 1, 2, 3]);
  assert.equal(listShots(shots, true)[2].shot, shots[3]);
});

test('a move takes the target place and keeps the order of the other shots, hidden ones too', () => {
  assert.deepEqual(order(moveShot(shots, 3, 0)), ['Train\n window', 'Wide of the door', 'Coffee pour', '']);
  assert.deepEqual(order(moveShot(shots, 0, 2)), ['Coffee pour', '', 'Wide of the door', 'Train\n window']);
  assert.deepEqual(order(shots), ['Wide of the door', 'Coffee pour', '', 'Train\n window']);
  for (const [from, to] of [[0, -1], [3, 4], [1, 1]]) assert.equal(moveShot(shots, from, to), shots);
});

test('the full checklist has the title, project and each written shot on one line', () => {
  assert.deepEqual(shotChecklist(idea, false), {
    text: 'Rainy morning\nProject: rainy-morning\n\nShot list\n[ ] Wide of the door\n[x] Coffee pour\n[ ] Train window',
    note: 'Copied 3 shots, left out 1 blank.',
  });
});

test('the filtered checklist holds only the remaining shots', () => {
  assert.deepEqual(shotChecklist({title: '', project: null, shots: shots.slice(0, 2)}, true), {
    text: 'Untitled idea\n\nRemaining shots\n[ ] Wide of the door',
    note: 'Copied 1 remaining shot.',
  });
});

test('nothing to copy says why: no shots, all done or all blank', () => {
  const cases: [Shot[], RegExp][] = [
    [[], /No shots/],
    [[shots[1]], /every shot is done/],
    [[shots[1], shots[2]], /blank/],
  ];
  for (const [list, why] of cases) {
    const {text, note} = shotChecklist({...idea, shots: list}, true);
    assert.equal(text, '');
    assert.match(note, why);
  }
  assert.match(shotChecklist({...idea, shots: [shots[1]]}, false).text, /\[x\] Coffee pour$/);
});
