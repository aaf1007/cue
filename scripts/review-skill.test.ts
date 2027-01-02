import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {promisify} from 'node:util';
import {readSkillFolder} from '../server/skillFolder.ts';

const script = path.join(import.meta.dirname,'review-skill.ts');
const source = '---\nname: Glide\ndescription: Plan a steady cut\nlicense: MIT\n---\nRead references/beat.md.\n';
async function fixture(t:TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cue-publish-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const draft = path.join(dir,'draft');
  await fs.mkdir(path.join(draft,'references'),{recursive:true});
  await fs.writeFile(path.join(draft,'SKILL.md'),source.replaceAll('\n','\r\n'));
  const beat = path.join(draft,'references/beat.md');
  await fs.writeFile(beat,'Leave one beat.\n');
  const run = async (...flags:string[]) => (await promisify(execFile)(process.execPath,[script,'draft',
    ...(flags.includes('--publisher')?[]:['--publisher','Example Studio']),
    ...(flags.includes('--version')?[]:['--version','1.0.0']),...flags],{cwd:dir})).stdout;
  return {draft,dir,beat,run};
}

function reviewed(text:string) {
  const digest = text.match(/^Review ID ([a-f0-9]{64})$/m)?.[1];
  assert.ok(digest);
  return ['--confirm-rights',digest,'--export','release'];
}

test('author reviews every byte before a new local export and cannot overwrite it',async t=>{
  const {dir,run,beat} = await fixture(t);
  const report = await run();
  assert.ok(report.includes(source));
  assert.match(report,/Leave one beat\./);
  assert.match(report,/cue-package\.json/);
  assert.deepEqual(await fs.readdir(dir),['draft']);
  const args = reviewed(report);
  await assert.rejects(run('--export','release'),/confirm-rights/);
  await assert.rejects(run(...args.slice(0,2),'--export','draft/inside'),/outside/);
  await assert.rejects(run('--publisher','Other',...args),/does not match this package/);
  await fs.writeFile(beat,'A change after review');
  await assert.rejects(run(...args),/does not match this package/);
  assert.deepEqual(await fs.readdir(dir),['draft']);
  await fs.writeFile(beat,'Leave one beat.\n');
  await run(...args);
  const installed = await readSkillFolder(path.join(dir,'release'));
  assert.equal(installed.release?.digest,args[1]);
  assert.equal(installed.release?.publisher,'Example Studio');
  assert.equal(await fs.readFile(path.join(dir,'release/SKILL.md'),'utf8'),source);
  await assert.rejects(run(...args),/exist/i);
  await fs.writeFile(path.join(dir,'release/references/beat.md'),'Altered.');
  await assert.rejects(readSkillFolder(path.join(dir,'release')),/match/);
});

test('one leading byte order mark round trips and a second is rejected before export',async t=>{
  const {dir,run,beat} = await fixture(t);
  await fs.writeFile(beat,'\uFEFF\uFEFFLeave one beat.\n');
  await assert.rejects(run(),/hidden control/);
  await fs.writeFile(beat,'\uFEFFLeave one beat.\n');
  const args = reviewed(await run());
  await run(...args);
  assert.equal((await readSkillFolder(path.join(dir,'release'))).release?.digest,args[1]);
});

test('comparison checks identity and versions, showing the engine, removed guide and changed copy',async t=>{
  const {draft,run,beat} = await fixture(t);
  await run(...reviewed(await run()));
  await fs.rm(beat);
  await fs.writeFile(path.join(draft,'SKILL.md'),source.replace('Read references/beat.md.','Use two beats.'));
  await fs.writeFile(path.join(draft,'cue-engine.json'),JSON.stringify({
    id:'glide',api:1,operation:'render-shot',version:'1.0.0',permissions:['pictures'],source:'() => {throw Error("never run")}',
  }));
  await assert.rejects(run('--against','release'),/newer/);
  const compare = ['--version','1.0.1','--against','release'];
  await assert.rejects(run('--publisher','Other',...compare),/same publisher/);
  const changes = await run(...compare);
  assert.match(changes,/Removed references\/beat.md/);
  assert.match(changes,/Added cue-engine.json/);
  assert.match(changes,/\+ Use two beats\./);
  assert.match(changes,/pictures/);
  assert.match(changes,/never run/);
});

test('hidden, linked, executable, unused or private files cannot enter a catalogue export', async t=>{
  const {draft,beat,run}=await fixture(t);
  const unsafe=path.join(draft,'.private');
  await fs.mkdir(unsafe);
  await fs.writeFile(path.join(unsafe,'notes.txt'),'never print this');
  await assert.rejects(run(),/folder/i);
  await fs.rm(unsafe,{recursive:true});
  await fs.symlink('references/beat.md',unsafe);
  await assert.rejects(run(),/links/);
  await fs.unlink(unsafe);
  await fs.chmod(beat,0o755);
  await assert.rejects(run(),/package/);
  await fs.chmod(beat,0o600);
  for (const name of ['.env','project.json','references/unused.md','clip.mov','secrets.txt']) {
    const file=path.join(draft,name);
    await fs.writeFile(file,'never print this');
    await assert.rejects(run(),error=>error instanceof Error && 'stdout' in error && error.stdout===''
      && !error.message.includes('never print this'));
    await fs.rm(file);
  }
});
