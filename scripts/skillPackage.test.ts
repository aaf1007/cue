import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {importSkill} from '../server/skillImport.ts';
import {describeEngine, type GraphicsEngine} from '../server/graphicsPlugin.ts';

const guide = {path:'SKILL.md',text:'---\nname: Glide\ndescription: Move between cuts\nlicense: MIT\n---\nRead references/beat.md.\n'};
const beat = {path:'references/beat.md',text:'Leave one beat.\n'};
const identity = {publisher:'Example Studio',version:'1.0.0'};
const engine:GraphicsEngine = {id:'drift',version:'1.0.0',api:1,operation:'render-shot',permissions:['brand'],
  source:'() => {throw Error("Never run this on import")}'};
const render = {path:'cue-engine.json',text:JSON.stringify(engine)};
const hash = (text:string) => createHash('sha256').update(text).digest('hex');
type File = {path:string; text:string};
function pack(files:File[], runtime?:GraphicsEngine):File {
  const declaration = {format:1,id:'glide',...identity,engine:runtime ? describeEngine(runtime) : null,
    files:[...files].sort((a,b)=>a.path<b.path?-1:1).map(({path,text})=>({path,sha256:hash(text)}))};
  return {path:'cue-package.json',text:JSON.stringify(declaration,null,2)+'\n'};
}
const read = (...files:File[]) => importSkill({folder:'proposal',files});

test('packaged instructions, licence and engine must match the reviewed content',async () => {
  const receipt = pack([guide,beat,render],engine);
  const skill = await read(receipt,render,beat,guide);
  assert.deepEqual(skill.release,{...identity,digest:hash(receipt.text)});
  assert.equal(skill.version,hash(receipt.text));
  assert.equal(skill.runtime?.id,'drift');
  assert.ok(skill.files.includes('cue-package.json'));
  assert.ok(skill.instructions.includes('one beat'));
  for (const changed of [beat.text+' ', 'Leave two beats.']) {
    await assert.rejects(read(guide,{...beat,text:changed},render,receipt),/match/);
  }
  await assert.rejects(read(guide,beat,render,pack([guide,beat,render])),/match/);
  await assert.rejects(read(guide,beat,render,pack([guide,beat,render],{...engine,permissions:['pictures']})),/match/);
  await assert.rejects(read(guide,beat,receipt),/match/);
});

test('a declared package fails closed if it contains unlisted or private files',async () => {
  const receipt = pack([guide,beat]);
  for (const path of ['project.json','preferences.json','clips/clip.mp4','.env','node_modules/pkg/LICENSE',
    'scripts/draw.js','references/private.txt','references/../private.txt','cue-PACKAGE.json']) {
    await assert.rejects(read(guide,beat,receipt,{path,text:'not for sharing'}));
  }
  await assert.rejects(read(guide,beat,{...receipt,text:'{'}),/package/i);
  await assert.rejects(read(guide,beat,{...receipt,text:receipt.text.replace('1.0.0','next')}),/version/);
  await assert.rejects(read(guide,beat,{...receipt,text:receipt.text.replace('Example Studio','a\\nb')}),/publisher/);
  await assert.rejects(read(guide,beat,{...receipt,text:receipt.text.replace('"format": 1','"format": 2')}),/match/);
  const loose = await read(guide,beat,{path:'project.json',text:'private'});
  assert.deepEqual(loose.omitted,['project.json']);
  assert.equal(loose.release,undefined);
});

test('a self-consistent package still cannot claim unsupported dependencies or omit its licence',async () => {
  for (const field of ['requires: other','tools: [Bash]','access: frames','plugin: hosted','metadata: {private: true}','']) {
    const main = {...guide,text:guide.text.replace('license: MIT',field)};
    await assert.rejects(read(main,beat,pack([main,beat])));
  }
  const incompatible = {...render,text:render.text.replace('"api":1','"api":2')};
  await assert.rejects(read(guide,beat,incompatible,pack([guide,beat,incompatible])),/engine/i);
  const runner = {...guide,text:guide.text+'Run node commands.js.'};
  await assert.rejects(read(runner,beat,pack([runner,beat])));
});
