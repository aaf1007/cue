// Rewrites every videos/*/edit.json from version 1 to version 2 (texts[]). Every file is read and
// converted first, and nothing is written if any of them fails. Then each original is copied byte for
// byte to <project>/.studio/edit.v1.json before its edit.json is replaced. Prints the texts whose
// timing had to be written out (start, dur or hidden) so they show on the same frames as before.
// Afterwards run check-texts.ts and stills.ts.
//
// Usage: node scripts/migrate-texts.ts [--dry-run] [--videos <dir>]
//   --dry-run  print the table, write nothing
//   --videos   the videos/ folder (default: Studio's own; a copy like studio-next needs STUDIO_REPO)
import fs from 'node:fs';
import path from 'node:path';
import {normalizeEdit, orderEdit, textName} from '../shared/texts.ts';
import type {EditDocV1} from '../shared/types.ts';
import {describeV1, v1Texts} from './v1-windows.ts';

const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const videos = opt('--videos') ? path.resolve(opt('--videos')!) : (await import('../server/paths.ts')).VIDEOS;

const projects = fs.readdirSync(videos).filter((n) => fs.existsSync(path.join(videos, n, 'edit.json'))).sort();
const rows: string[][] = [];
let files = 0;
let texts = 0;
let onClips = 0;
// Read and convert everything before writing anything.
const todo: {name: string; file: string; raw: string; edit: ReturnType<typeof normalizeEdit>['edit']}[] = [];
const broken: string[] = [];
for (const name of projects) {
  const file = path.join(videos, name, 'edit.json');
  let raw: string;
  let doc: Record<string, unknown>;
  let result: ReturnType<typeof normalizeEdit>;
  try {
    raw = fs.readFileSync(file, 'utf8');
    doc = JSON.parse(raw);
    result = normalizeEdit(doc as never);
  } catch (e) {
    broken.push(`${name}: ${(e as Error).message}`);
    continue;
  }
  const {edit, warnings} = result;
  if (edit === doc) {
    console.log(`skip  ${name}: already version 2`);
    continue;
  }
  todo.push({name, file, raw, edit});
  files++;
  texts += edit.texts.length;
  onClips += edit.texts.filter((t) => t.kind !== 'end' && !!t.clip).length;
  for (const w of warnings) console.log(`warn  ${name}: ${w}`);
  if (doc.version !== 2) {
    // v1's windows with each clip named by its place, since normalizeEdit may rename a clip (clip 1
    // beside clip "1") and a hand-written doc may repeat an id. A text made from a clip's old field
    // has the id <clip>.<kind>; any other text was already in texts[].
    const byPlace = {...doc, clips: (doc as EditDocV1).clips.map((c, i) => ({...c, id: `#${i}`}))} as EditDocV1;
    const ref = new Map(v1Texts(byPlace).map((r) => [r.id, r]));
    for (const t of edit.texts) {
      if (!t.clip || t.kind === 'end') continue; // the opening title and the end card keep their length
      const fields = [t.start != null && `start: ${t.start}`, t.dur != null && `dur: ${t.dur}`, t.hidden && 'hidden: true'].filter(Boolean);
      if (!fields.length) continue;
      const words = textName(t);
      const place = t.id === `${t.clip}.${t.kind}` ? edit.clips.findIndex((c) => c.id === t.clip) : -1;
      const r = place >= 0 ? ref.get(`#${place}.${t.kind}`) : undefined;
      rows.push([name, t.id, JSON.stringify(words.length > 34 ? `${words.slice(0, 33)}…` : words), r ? describeV1(r, byPlace) : 'already in texts[]', fields.join(', ')]);
    }
  }
}
if (broken.length) {
  for (const b of broken) console.error(`error ${b}`);
  console.error(`Nothing written: ${broken.length} edit.json file${broken.length > 1 ? 's' : ''} could not be read. Fix ${broken.length > 1 ? 'them' : 'it'} and run again.`);
  process.exit(1);
}
if (!dry) {
  for (const {name, file, raw, edit} of todo) {
    const dir = path.join(videos, name, '.studio');
    fs.mkdirSync(dir, {recursive: true});
    let backup = path.join(dir, 'edit.v1.json');
    if (fs.existsSync(backup) && fs.readFileSync(backup, 'utf8') !== raw) backup = path.join(dir, `edit.v1.${Date.now()}.json`);
    fs.writeFileSync(backup, raw);
    // Write beside it and rename, so a running Studio never reads half a file.
    const tmp = `${file}.migrating`;
    fs.writeFileSync(tmp, JSON.stringify(orderEdit(edit), null, 2) + '\n');
    fs.renameSync(tmp, file);
    console.log(`wrote ${name}/edit.json (original in ${path.relative(videos, backup)})`);
  }
}

const head = ['project', 'text', 'words', 'today', 'migrates as'];
const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
const line = (r: string[]) => r.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
console.log('');
console.log(line(head));
console.log(line(widths.map((w) => '-'.repeat(w))));
for (const r of rows) console.log(line(r));
console.log('');
console.log(`${dry ? 'dry run: ' : ''}${files} files to migrate, ${texts} texts, ${onClips} of them on clips: ${rows.length} need their timing written out, the other ${onClips - rows.length} cover their whole clip as before. ${dry ? 'Nothing written.' : 'Originals are in <project>/.studio/edit.v1.json.'}`);
