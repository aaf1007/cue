import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {defaultMotion} from '../shared/motionBrief.ts';
import {sceneAssets} from '../shared/scene.ts';
import {emptyEdit} from '../shared/types.ts';
import {renderEngineFilm} from '../server/engineFilm.ts';
import {importSkill} from '../server/skillImport.ts';
import {launchFiles,launchPin} from './prepareLaunchEngine.ts';

test('preparation refuses changed modules and links without evaluating them',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'launch-check-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const folder=path.join(root,'skills/launch-video/engine');
  await fs.mkdir(folder,{recursive:true});
  const entry=path.join(folder,'color.js');
  await fs.writeFile(entry,'throw Error("unexpected execution");');
  await assert.rejects(launchFiles(root),new RegExp(launchPin));
  await fs.rename(entry,entry+'.real');
  await fs.symlink(entry+'.real',entry);
  await assert.rejects(launchFiles(root),/without links/);
});

const checkout=process.env.CUE_LAUNCH_REPO;
test('the reviewed package exposes six guides and four editable stock builders',{skip:!checkout},async()=>{
  const files=[...await launchFiles(checkout!)].map(([path,text])=>({path,text}));
  const {id,version,runtime:engine,instructions}=await importSkill({folder:'launch',files});
  assert.ok(engine?.operation==='render-shot');
  assert.ok(engine.source.includes(launchPin));
  assert.ok(engine.source.includes('MIT License'));
  assert.equal(instructions.match(/^## references\//gm)?.length,6);
  const brief={...defaultMotion('Make a launch video for Acorn'),seconds:1.4,brand:'Acorn',copy:'Draw the day',
    pictures:['pictures/product-1234abcd.png'],logo:'pictures/logo-1234abcd.png'};
  const run={engine,skill:{id,version},seed:17,signal:new AbortController().signal,confirm:async()=>{}};
  for (const format of ['portrait','landscape','square'] as const) {
    const {after,warnings}=await renderEngineFilm({edit:emptyEdit(),brief:{...brief,format}},run);
    assert.deepEqual(warnings,[]);
    const scenes=after.scenes!;
    assert.deepEqual([...new Set(scenes.map(s=>s.name))],
      ['Launch / bars','Launch / film-strip','Launch / card','Launch / front-page']);
    assert.ok(scenes[0].layers.some(layer=>new Set(layer.keys?.map(k=>k.y)).size>1));
    assert.ok(sceneAssets(scenes[1]).includes(brief.pictures[0]));
    assert.ok(scenes.every(s=>sceneAssets(s).includes(brief.logo)));
    assert.ok(scenes.at(-1)!.layers.some(layer=>layer.type==='text' && layer.text===brief.copy));
  }
});
