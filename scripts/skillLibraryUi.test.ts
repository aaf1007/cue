// What a skill update shows before it is installed. Run: node --test scripts/skillLibraryUi.test.ts
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {SkillPackage} from '../shared/skillLibrary.ts';
import {collapse, diffLines, engineAccess, sameInstallation, packageChanges, shortSource, type DiffBlock} from '../src/desktop/skillLibrary.ts';

const skill: SkillPackage = {
  id: 'pacing', name: 'Pacing', description: 'Edit for pacing', version: 'a'.repeat(64), source: 'Local folder · pacing',
  files: ['SKILL.md', 'beats.md'], omitted: ['run.sh'], tools: ['timeline'], access: ['transcript'], instructions: 'Hold a beat.',
};
const side = (blocks: DiffBlock[], left: 'remove' | 'add'): string =>
  blocks.filter(({kind}) => kind === 'same' || kind === left).flatMap(({lines}) => lines).join('\n');
function check(before: string, after: string): DiffBlock[] {
  const blocks = diffLines(before, after);
  assert.equal(side(blocks, 'remove'), before);
  assert.equal(side(blocks, 'add'), after);
  assert.ok(blocks.every(({kind}, index) => kind !== blocks[index - 1]?.kind), 'neighbouring lines of one kind are one block');
  return blocks;
}

test('a line changed in the middle is the only thing marked', () => {
  assert.deepEqual(check('one\ntwo\nthree', 'one\n2\nthree'), [
    {kind: 'same', lines: ['one']}, {kind: 'remove', lines: ['two']}, {kind: 'add', lines: ['2']}, {kind: 'same', lines: ['three']},
  ]);
  assert.deepEqual(check('same\n', 'same\n'), [{kind: 'same', lines: ['same', '']}]);
});

test('every diff rebuilds both versions, with repeated and blank lines', () => {
  let seed = 7;
  const random = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const text = (): string => Array.from({length: random(12)}, () => 'ab '.charAt(random(4))).join('\n');
  for (let round = 0; round < 500; round++) check(text(), text());
});

test('the longest guidance a skill can have never holds up the window', () => {
  const [before, after] = ['a', 'b'].map(letter => Array(16_384).fill(letter).join('\n'));
  const started = performance.now();
  assert.equal(check('start\n' + before, 'start\n' + after).length, 3);
  assert.ok(performance.now() - started < 1000);
});

test('unchanged text away from a change is counted, not shown', () => {
  const lines = Array.from({length: 20}, (_, index) => 'line ' + index);
  const parts = collapse(diffLines(lines.join('\n'), lines.with(10, 'new').join('\n')));
  assert.deepEqual(parts, [
    {kind: 'gap', count: 8}, {kind: 'same', lines: ['line 8', 'line 9']}, {kind: 'remove', lines: ['line 10']}, {kind: 'add', lines: ['new']},
    {kind: 'same', lines: ['line 11', 'line 12']}, {kind: 'gap', count: 7},
  ]);
});

test('an update names every declaration that changed, and only those', () => {
  assert.deepEqual(packageChanges(skill, {...skill, version: 'b', instructions: 'Cut.'}), []);
  assert.deepEqual(packageChanges(skill, {
    ...skill, source: 'https://github.com/o/r/tree/main/pacing', license: 'MIT', access: ['transcript', 'frames'], omitted: [], files: ['beats.md', 'SKILL.md'],
  }), [
    {label: 'Source', removed: ['Local folder · pacing'], added: ['https://github.com/o/r/tree/main/pacing']},
    {label: 'Licence', removed: ['Not declared'], added: ['MIT']},
    {label: 'Proposed access', removed: [], added: ['frames']},
    {label: 'Left-out files', removed: ['run.sh'], added: []},
  ]);
  assert.equal(shortSource('https://github.com/o/r/tree/main/pacing'), 'GitHub · o/r @ main/pacing');
});

const hybrid={...skill,engine:{id:'pace',version:'1.0.0',api:1,operation:'render-shot',
  permissions:['brand','pictures'],digest:'f'.repeat(64)}} satisfies SkillPackage;

test('switching from artwork to analysis discloses the changed operation and exact inputs',()=>{
  const timing={...skill,engine:{...hybrid.engine,operation:'analyze-timing',permissions:['shot-lengths'],
    digest:'c'.repeat(64)}} satisfies SkillPackage;
  const changes=packageChanges(hybrid,timing);
  assert.deepEqual(changes.map(c=>c.label),['Graphics engine','Timing analyzer','Engine inputs']);
  assert.deepEqual(changes[2].added,['Frame rate and frame counts for the shots you choose']);
  assert.ok(changes[2].removed.includes('Picture aliases'));
});

test('publisher claims and same-version package changes remain visible on update or rollback',()=>{
  const release={publisher:'Old',version:'1.2.3',digest:'a'.repeat(64)};
  const previous={...skill,release};
  const current={...skill,release:{...release,publisher:'New',digest:'b'.repeat(64)}};
  assert.deepEqual(packageChanges(previous,current).map(field=>field.label),['Publisher (unverified)','Package release']);
  assert.deepEqual(packageChanges(current,previous)[0].added,['Old']);
  assert.equal(packageChanges(current,skill)[0].added.length,0);
});

test('the same release can add a reviewed renderer to an installation with only guides',()=>{
  assert.equal(sameInstallation(skill,hybrid),false);
  assert.equal(sameInstallation(hybrid,skill),false);
  assert.equal(sameInstallation(hybrid,{...hybrid,engine:{...hybrid.engine!,digest:'c'.repeat(64)}}),false);
  assert.equal(sameInstallation({...hybrid,version:'b'},hybrid),false);
  assert.equal(sameInstallation(hybrid,hybrid),true);
  assert.equal(sameInstallation(skill,skill),true);
  assert.equal(sameInstallation(undefined,hybrid),false);
});

test('install and rollback show the engine identity, code changes and actual access',()=>{
  const changed={...hybrid,engine:{...hybrid.engine!,permissions:[],digest:'e'.repeat(64)}};
  const updates=packageChanges(hybrid,changed);
  assert.ok(updates.some(field=>field.label==='Graphics engine'));
  assert.deepEqual(updates.find(field=>field.label==='Engine inputs')?.removed,
    ['Brand, copy and accent color','Picture aliases']);
  assert.match(engineAccess(hybrid.engine!).join(', '),/timing/);
  assert.doesNotMatch(engineAccess(changed.engine).join(', '),/Brand|Picture/);
  assert.ok(packageChanges(hybrid,skill).some(field=>field.label==='Graphics engine' && !field.added.length));
});
