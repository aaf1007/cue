import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openingPitch} from '../server/openingPitch.ts';
import {emptyEdit} from '../shared/types.ts';
import type {FootageCoverage} from '../shared/desktopAgent.ts';

const aliases = new Map([['raw/one.mov','source1'],['raw/two.mov','source2'],['raw/three.mov','source3']]);
const edit = {...emptyEdit(),clips:[...aliases.keys()].map(src=>({id:'shot-'+src,src,in:2,out:5}))};
const coverage:FootageCoverage = {unavailable:0,protected:0,takes:[...aliases.values()].map((alias,i)=>({
  alias,evidence:{status:'visual',samples:[
    {at:1.8,labels:['Before start']},{at:2.5,labels:[i===1?'train':'coffee']},{at:5,labels:['At end']},
  ]},
}))};

test('the alternate is a contrasting moment in the proposed cut, with no label in the question',()=>{
  const pitch = openingPitch(edit,coverage,aliases)!;
  assert.equal(pitch.teaserShot,2);
  assert.match(pitch.localCue!,/coffee.*train.*shot 2/);
  assert.match(pitch.question,/Shot 2 runs 3s/);
  assert.doesNotMatch(pitch.question,/coffee|train/);
  assert.equal(openingPitch(edit,coverage,aliases,3)?.teaserShot,3);
  const camera = structuredClone(coverage);
  camera.takes[0].evidence.samples[1].labels = ['structure','outdoor','rocks','bridge'];
  camera.takes[1].evidence.samples[1].labels = ['outdoor','land','hill','road','sky'];
  camera.takes[2].evidence.samples[1].labels = ['rocks','structure','outdoor','sky','water','ocean'];
  const aerial = openingPitch(edit,camera,aliases)!;
  assert.match(aerial.localCue!,/bridge.*ocean.*shot 3.*1.5s/);
  assert.doesNotMatch(aerial.localCue!,/rocks|water/);
  assert.doesNotMatch(aerial.question,/bridge|ocean/);
});

test('the same subjects in a different order do not invent a visual reveal',()=>{
  const same = structuredClone(coverage);
  same.takes.forEach((take,i)=>{take.evidence.samples[1].labels = i ? ['cup','coffee'] : ['coffee','cup'];});
  const pitch = openingPitch(edit,same,aliases)!;
  assert.match(pitch.localCue!,/coffee/);
  assert.doesNotMatch(pitch.localCue!,/shot [23]/i);
});

test('local observations never describe a hidden shot, a sample outside a cut or a later part of the teaser source',()=>{
  const clips = edit.clips.map(c=>({...c,in:3}));
  assert.equal(openingPitch({...edit,clips},coverage,aliases)?.localCue,undefined);
  const shifted = edit.clips.map((c,i)=>i===0?c:{...c,in:0});
  assert.doesNotMatch(openingPitch({...edit,clips:shifted},coverage,aliases)?.localCue!,/train|Before start/);
  assert.equal(openingPitch(edit,coverage,new Map())?.localCue,undefined);
  assert.equal(openingPitch({...edit,clips:[]},coverage,aliases),undefined);
});
