import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync, writeSync} from 'node:fs';
import path from 'node:path';
import {StudyError} from './protocol.ts';
import {attemptFor, manifestFor, type Attempt, type Manifest} from './run.ts';
import {readJson, shuffled, writeJson} from './study.ts';
import {verifyCollectedExports} from './direction.ts';

export const rubric = [
  ['quality',25,'Visual quality','Is the composition clear, legible and free of artifacts?'],
  ['adherence',20,'Prompt adherence','Did the result follow the brief and preserve explicit constraints?'],
  ['originality',20,'Originality','Do the visual ideas feel specific to this product?'],
  ['motion',15,'Motion and timing','Do cuts, movement and sound feel intentional together?'],
  ['fidelity',10,'Brand or reference fidelity','Did the chosen style and brand details survive?'],
  ['editability',10,'Editability','Did the requested change work without disturbing other elements?'],
] as const;
// Keep the established six weights. Ask for brand fit and preference
// independently so neither is counted a second time in the weighted score.
const directionRubric = [
  ...rubric.map(row=>row[0]==='fidelity'
    ? ['fidelity',10,'Reference match','How closely do framing, action and timing follow the approved reference or style?'] as const
    : row[0]==='originality' ? ['originality',20,'Originality','How fresh are the visual ideas and transitions?'] as const : row),
  ['brand',0,'Brand specificity','Does this feel made for the named product or creator?'],
  ['preference',0,'Preference','How strongly would you choose this edit for the brief?'],
] as const;
export type Rating = Record<typeof rubric[number][0], number> & {brand?:number; preference?:number};
export type Sheet = {ticket:string; ratings: Record<string,Rating>};
type Panel = {tickets:string[]; ids:string[]; direction?:boolean};
type Pair = {id:string; prompt:string; revision:string; materialSet?:number};

function reviewPage(ticket: string, pairs: Pair[], mode: Manifest['mode']): string {
  const demo=mode==='demo';
  const data = JSON.stringify({ticket,pairs,rubric:mode==='direction' ? directionRubric : rubric}).replaceAll('<','\\u003c');
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src 'self' file:">
<title>Motion review</title>
<style>
*{box-sizing:border-box}body{background:#18191b;color:#f5f4f1;font:16px/1.4 system-ui;margin:auto;padding:24px;max-width:1180px}
header,nav,.criterion{display:flex;align-items:center;justify-content:space-between;gap:16px}
header{color:#b8efca;font-weight:650}h1{font-size:clamp(1.25rem,2vw,1.8rem);line-height:1.25;margin-bottom:0}
p,small,figcaption{color:#c4c7cb}small{display:block;font-size:.9rem}main{display:grid;grid-template-columns:1fr 1fr;gap:16px}
figure{margin:0;min-width:0}video{width:100%;height:clamp(140px,34vh,380px);background:#090a0c;border-radius:8px}
.criterion{padding:10px 0;border-top:1px solid #37383c}div[role=radiogroup]{display:flex;gap:6px}
input{position:absolute;opacity:0;width:1px;height:1px}label span,button{display:inline-block;border-radius:8px;background:#303237;color:inherit;border:1px solid #53575f;padding:9px 15px;cursor:pointer;font:inherit}
input:focus-visible+span,button:focus-visible{outline:3px solid #93b9ff}
input:checked+span,#save{background:#b8efca;border-color:#b8efca;color:#12291d}
button:disabled{opacity:.4;cursor:default}nav{margin-top:16px;flex-wrap:wrap}
@media(max-width:680px){body{padding:14px}main{grid-template-columns:1fr}.criterion{align-items:start;flex-direction:column;gap:6px}video{height:23vh}}
</style>
<header><span>${demo ? 'Synthetic practice' : 'Motion review'}</span><span id="progress" aria-live="polite"></span></header>
<h1 id="prompt"></h1><p id="revision"></p>
<main>
<figure><video id="before" controls playsinline preload="metadata"></video><figcaption>First export</figcaption></figure>
<figure><video id="after" controls playsinline preload="metadata"></video><figcaption>After the requested change</figcaption></figure>
</main>
<p>Watch both with sound. Score this pair from 1 (poor) to 5 (excellent). <span id="materials"></span></p>
<form id="ratings"></form>
<nav><button id="back">Previous</button><button id="next">Next</button><button id="save">Download ratings</button></nav>
<p id="status" role="status"></p>
<script>
const {ticket,pairs,rubric}=${data};
const el=id=>document.getElementById(id);
let ratings={},index=0;
try {ratings=JSON.parse(localStorage.getItem(ticket)||'{}')} catch {}
function ready(id){return rubric.every(([key])=>[1,2,3,4,5].includes(ratings[id]?.[key]))}
function update(){
  const count=pairs.filter(pair=>ready(pair.id)).length;
  el('progress').textContent='Pair '+(index+1)+' of '+pairs.length+' · '+count+' scored';
  el('back').disabled=index===0;
  el('next').disabled=index===pairs.length-1;
  el('save').disabled=count!==pairs.length;
}
function show(){
  const pair=pairs[index];
  el('prompt').textContent=pair.prompt;
  el('revision').textContent='Revision request · '+pair.revision;
  el('materials').textContent=pair.materialSet ? 'Use material set '+pair.materialSet+' supplied separately.'
    : 'Use any approved reference supplied separately.';
  el('before').src='media/'+pair.id+'-initial.mp4';
  el('after').src='media/'+pair.id+'-revision.mp4';
  el('ratings').replaceChildren();
  for(const [key,,title,question] of rubric){
    const row=document.createElement('div');
    row.className='criterion';
    row.innerHTML='<div><strong></strong><small></small></div><div role="radiogroup"></div>';
    row.querySelector('strong').textContent=title;
    row.querySelector('small').textContent=question;
    const group=row.lastChild;
    group.setAttribute('aria-label',title);
    for(let score=1;score<=5;score++){
      const label=document.createElement('label');
      label.innerHTML='<input type="radio"><span></span>';
      const input=label.firstChild;
      label.lastChild.textContent=score;
      input.name=key;
      input.checked=ratings[pair.id]?.[key]===score;
      input.onchange=()=>{
        (ratings[pair.id]??={})[key]=score;
        try {localStorage.setItem(ticket,JSON.stringify(ratings));el('status').textContent='Draft saved on this device.'}
        catch {el('status').textContent='Keep this tab open until you download your ratings.'}
        update();
      };
      group.append(label);
    }
    el('ratings').append(row);
  }
  update();
}
el('back').onclick=()=>{index--;show();scrollTo(0,0)};
el('next').onclick=()=>{index++;show();scrollTo(0,0)};
el('save').onclick=()=>{
  if(!pairs.every(pair=>ready(pair.id)))return;
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([JSON.stringify({ticket,ratings})],{type:'application/json'}));
  link.download='ratings-'+ticket+'.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),2000);
};
show();
</script></html>`;
}

export function attempts(dir: string, manifest: Manifest): Attempt[] {
  return manifest.trials.flatMap(t => attemptFor(dir,t) ?? []);
}

// These study exports use H.264 with burned-in graphics. x264 records its
// encoder and quality settings in SEI, outside the usual MP4 metadata.
export function writeReviewMovie(file: string, output: string): void {
  const input = ['-v','error','-protocol_whitelist','file,pipe','-f','mov','-i'];
  execFileSync('ffmpeg',['-nostdin','-n','-xerror',...input,file,
    '-map','0:v:0','-map','0:a:0?','-map_metadata','-1','-map_metadata:s','-1','-map_chapters','-1','-c','copy',
    '-bsf:v','filter_units=remove_types=6','-fflags','+bitexact','-movflags','+faststart',output],{timeout:60_000});

  // FFmpeg also writes its version in a leading AAC fill element every
  // 256 packets. Blank only this exact padding layout at a packet boundary.
  const probe = execFileSync('ffprobe',[...input,output,'-select_streams','a:0','-show_entries',
    'stream=codec_name:packet=pos,size','-of','json'],{timeout:60_000,encoding:'utf8'});
  const {streams,packets}: {streams:{codec_name:string}[]; packets:{pos:string;size:string}[]} = JSON.parse(probe);
  if (streams[0]?.codec_name !== 'aac') return;
  const fd = openSync(output,'r+');
  const head = Buffer.alloc(17);
  try {
    for (const packet of packets) {
      const at = Number(packet.pos);
      if (!Number.isSafeInteger(at) || at < 0 || Number(packet.size) < head.length) continue;
      if (readSync(fd,head,0,head.length,at) !== head.length ||
          !/^\xde\x02\0Lavc\d{2}\.\d{2}\.\d{3}\0$/.test(head.toString('latin1'))) continue;
      if (writeSync(fd,Buffer.alloc(13),0,13,at+3) !== 13) throw new StudyError('Could not clear the AAC encoder label.');
    }
  } finally {
    closeSync(fd);
  }
}

export async function makeReview(dir: string): Promise<string[]> {
  const manifest = manifestFor(dir);
  const all = attempts(dir,manifest);
  if (all.length !== manifest.trials.length || all.some(a => a.status === 'running')) {
    throw new StudyError('Complete the full schedule before starting the blind review.');
  }
  const ready = all.filter(a => a.status === 'complete');
  if (!ready.length) throw new StudyError('No completed pairs. Use report to inspect failures.');
  const target = path.join(dir,'review');
  if (existsSync(target)) throw new StudyError('Review links already exist. Keep the original tickets.');
  if (manifest.mode==='direction') await verifyCollectedExports(dir,ready);
  const staging = mkdtempSync(path.join(dir,'.review-'));
  try {
    const media = path.join(staging,'media');
    mkdirSync(media);
    // Two brands can have the same prompt. Share a number across all
    // reviewers, without revealing brief IDs, paths or held-out status.
    const briefs = [...new Set(ready.map(a=>a.brief))];
    const materialSets = manifest.mode==='direction' && briefs.length>1
      ? Object.fromEntries(shuffled(briefs,manifest.study.seed,'materials').map((brief,i)=>[brief,i+1]))
      : undefined;
    const pairs: Pair[] = ready.map(a => {
      const {prompt,revision} = manifest.study.briefs.find(b => b.id === a.brief)!;
      for (const phase of ['initial','revision']) {
        const file = path.join(dir,'runs',a.id,phase + '.mp4');
        writeReviewMovie(file,path.join(media,a.id + '-' + phase + '.mp4'));
      }
      return {id:a.id,prompt,revision,materialSet:materialSets?.[a.brief]};
    });
    const tickets = Array.from({length:manifest.study.reviewers},() => randomUUID());
    tickets.forEach((ticket,i) => {
      const page = reviewPage(ticket,shuffled(pairs,manifest.study.seed,'review-' + i),manifest.mode);
      writeFileSync(path.join(staging,'reviewer-' + (i+1) + '.html'),page);
    });
    mkdirSync(path.join(dir,'scores'),{recursive:true});
    writeJson(path.join(staging,'panel.json'),{tickets,ids:pairs.map(p => p.id),direction:manifest.mode==='direction',materialSets});
    renameSync(staging,target);
    return tickets.map((_,i) => path.join(target,'reviewer-' + (i+1) + '.html'));
  } finally {
    rmSync(staging,{recursive:true,force:true});
  }
}

export function validateSheet(sheet: Sheet, panel: Panel): void {
  const criteria = panel.direction ? directionRubric : rubric;
  if (!sheet || !panel.tickets.includes(sheet.ticket)) throw new StudyError('Unknown reviewer ticket.');
  if (!sheet.ratings || Object.keys(sheet.ratings).length !== panel.ids.length) throw new StudyError('Rate every completed pair exactly once.');
  for (const id of panel.ids) {
    const rating = sheet.ratings[id];
    if (!rating || Object.keys(rating).length !== criteria.length ||
        criteria.some(([key]) => ![1,2,3,4,5].includes(rating[key] ?? 0))) {
      throw new StudyError('Every score must be an integer from 1 to 5.');
    }
  }
}

export function importScores(dir: string, files: string[]): void {
  if (!files.length) throw new StudyError('Provide one or more downloaded score files.');
  const panel = readJson<Panel>(path.join(dir,'review','panel.json'));
  const seen = new Set<string>();
  const sheets = files.map(file => {
    const sheet = readJson<Sheet>(file);
    validateSheet(sheet,panel);
    const output = path.join(dir,'scores',sheet.ticket + '.json');
    if (seen.has(sheet.ticket) || existsSync(output)) throw new StudyError('Reviewer already scored this study.');
    seen.add(sheet.ticket);
    return {output,sheet};
  });
  for (const {output,sheet} of sheets) writeJson(output,sheet);
}

export function submittedScores(dir: string): Sheet[] {
  const file = path.join(dir,'review','panel.json');
  if (!existsSync(file)) return [];
  const panel = readJson<Panel>(file);
  return panel.tickets.flatMap(ticket => {
    const file = path.join(dir,'scores',ticket + '.json');
    if (!existsSync(file)) return [];
    const sheet: Sheet = JSON.parse(readFileSync(file,'utf8'));
    if (sheet.ticket !== ticket) throw new StudyError('Ticket and review file disagree.');
    validateSheet(sheet,panel);
    return [sheet];
  });
}
