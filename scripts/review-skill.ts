// Local review only. No repository, account, project or network access is required.
import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {folderSource} from '../server/skillFolder.ts';
import {reviewPackage} from '../server/skillImport.ts';
import {diffLines} from '../src/desktop/skillLibrary.ts';

type Review = Awaited<ReturnType<typeof reviewPackage>>;
const usage = 'node scripts/review-skill.ts FOLDER --publisher NAME --version 1.0.0 [--against PREVIOUS] [--confirm-rights ID --export NEW_FOLDER]';

function compare(previous:Review, next:Review): string {
  const old = previous.skill.release;
  const current = next.skill.release;
  if (previous.skill.id !== next.skill.id || old.publisher !== current.publisher) {
    throw new Error('Compare releases of the same skill by the same publisher.');
  }
  const before = old.version.split('.').map(Number);
  const delta = current.version.split('.').map((part,i)=>Number(part)-before[i]);
  if ((delta.find(n=>n!==0) ?? 0) <= 0) throw new Error('Choose a newer package version for this update.');
  const changes = ['Changes since '+old.version+' ('+old.digest+')'];
  const files = new Map(previous.files.map(file=>[file.path,file.text]));
  for (const file of next.files) {
    const prior = files.get(file.path);
    files.delete(file.path);
    if (prior === undefined) changes.push('Added '+file.path);
    else if (prior !== file.text) {
      changes.push('Changed '+file.path);
      for (const {kind,lines} of diffLines(prior,file.text)) {
        if (kind !== 'same') for (const line of lines) changes.push((kind === 'add' ? '+ ' : '- ')+line);
      }
    }
  }
  for (const file of files.keys()) changes.push('Removed '+file);
  return changes.join('\n')+'\n';
}

async function writePackage(destination:string, inputs:string[], review:Review) {
  const requested = path.resolve(destination);
  const parent = await fs.realpath(path.dirname(requested));
  const target = path.join(parent,path.basename(requested));
  for (const input of inputs) {
    const source = await fs.realpath(input);
    if (target === source || target.startsWith(source+path.sep)) {
      throw new Error('Export to a new folder outside the source and previous release.');
    }
  }
  // Create once without replacing a destination. Write the declaration
  // first so an interrupted copy never imports as an ordinary loose skill.
  await fs.mkdir(target,{mode:0o700});
  if (review.files.some(file=>file.path.startsWith('references/'))) {
    await fs.mkdir(path.join(target,'references'),{mode:0o700});
  }
  for (const file of review.files) {
    await fs.writeFile(path.join(target,file.path),file.text,{flag:'wx',mode:0o600});
  }
}

async function main() {
  const {positionals,values,tokens} = parseArgs({allowPositionals:true,tokens:true,options:{
    publisher:{type:'string'},version:{type:'string'},against:{type:'string'},
    'confirm-rights':{type:'string'},export:{type:'string'},help:{type:'boolean'},
  }});
  if (values.help) return console.log(usage);
  if (tokens.filter(token=>token.kind==='option').length!==Object.keys(values).length) throw new Error('Duplicate option.');
  const [directory] = positionals;
  const {publisher,version,against,export:destination,'confirm-rights':confirmation} = values;
  if (positionals.length!==1 || !directory || !publisher || !version || against==='' ||
      ((destination!==undefined || confirmation!==undefined) && (!destination || !confirmation))) throw new Error(usage);
  const review = await reviewPackage(await folderSource(directory,{packaged:true}),{publisher,version});
  const {skill,files} = review;
  const changes = against && compare(await reviewPackage(await folderSource(against,{packaged:true})),review);
  if (destination) {
    if (confirmation!==skill.release.digest) throw new Error('That review does not match this package. Review it again.');
    await writePackage(destination,against ? [directory,against] : [directory],review);
    return console.log('Exported locally. Nothing was published.');
  }

  console.log('Local review of '+skill.id+' '+version+' by '+publisher+' (identity unverified)');
  console.log('Licence declared as '+skill.license);
  if (skill.instructions) console.log('Using this guidance in chat shares the instructions with the chosen model. Account costs may apply.');
  if (skill.runtime?.operation==='analyze-timing') console.log('Local timing analyzer, API 1. Only FPS and approved shot lengths.');
  else if (skill.runtime) console.log('Local graphics worker, API 1. Additional inputs — '+(skill.runtime.permissions.join(', ') || 'none'));
  if (changes) console.log(changes);
  console.log('Complete export in UTF-8 with LF line endings');
  for (const file of files) {
    console.log('\n--- '+file.path+' ('+Buffer.byteLength(file.text)+' bytes) ---');
    process.stdout.write(file.text);
    if (!file.text.endsWith('\n')) console.log();
  }
  console.log('\nReview ID '+skill.release.digest);
  console.log('Check for private text. Only if you hold the distribution rights for every file, rerun with --confirm-rights ID --export NEW_FOLDER.');
}

main().catch(error=>{
  console.error(error.message);
  process.exitCode = 1;
});
