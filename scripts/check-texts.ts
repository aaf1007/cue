// Checks the version 1 → 2 text migration. Every text must show on exactly the frames it showed on in
// version 1 (scripts/v1-windows.ts re-implements v1's rule on its own), with the same words and in the
// same stacking order, and nothing but texts may change. Then synthetic docs: empty, title only, no
// title, speed clips, split/duplicate/delete, a missing clip, a mixed legacy doc, the lane's drags and
// rows. Exits 1 on any failure.
//
// Usage: node scripts/check-texts.ts [--videos <dir>] [--history]
//        node scripts/check-texts.ts --synthetic        (or: npm run check:texts -- --synthetic)
//   --videos    the videos/ folder (default: Studio's own; a copy like studio-next needs STUDIO_REPO)
//   --history   also check every .studio/history snapshot
//   --synthetic needs no library and touches none: it generates a small sample library in a temp folder
//               (a version 1 project with a v1 and a v2 history snapshot, and a version 2 project with its
//               v1 backup), checks it and the in-memory docs, then deletes it. Incompatible with --videos
//               and --history, which name a real library.
// A project whose edit.json is already v2 is checked against .studio/edit.v1.json (migrate-texts.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {addText, anchorText, checkEdit, clipSpans, deleteClip, duplicateClip, heldTexts, laneRows, laneSpan, normalizeEdit, orderEdit, patchText, retimeText, secondsFor, splitClip, textName, textWindow, type Span} from '../shared/texts.ts';
import {TEXT_KINDS, boxOn, clipFrames, clipSpeed, emptyEdit, totalFrames, type ClipV1, type EditDoc, type EditDocV1, type FontName, type StyleName, type TextAlign, type TextItem} from '../shared/types.ts';
import {validate} from '../server/validate.ts';
import {ANCHOR, LOOKS, defaultPlacement, lookFor, placementOf, withFont} from '../remotion/styles.ts';
import {describeV1, v1Texts} from './v1-windows.ts';

const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const syntheticOnly = args.includes('--synthetic');
if (syntheticOnly && (args.includes('--videos') || args.includes('--history'))) {
  console.error('check-texts: --synthetic generates its own library and history; drop --videos and --history');
  process.exit(2);
}

// A small generated library in a temp folder, removed when the process exits. Version 1 and version 2
// projects come from one v1 doc, so the migration, the v1 backup and the history snapshots all run.
function createSampleLibrary(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cue-check-texts-')));
  process.on('exit', () => fs.rmSync(root, {recursive: true, force: true}));
  const write = (file: string, data: unknown) => {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  };
  const v1: EditDocV1 = {
    version: 1,
    fps: 30,
    width: 1080,
    height: 1920,
    title: {text: 'Sample', sub: 'a tiny cut', seconds: 1.5},
    endCard: {text: 'Thanks for watching', seconds: 1.5},
    clips: [
      {id: 'a', src: 'raw/sample.mp4', in: 0, out: 90, label: {time: '9:00', text: 'Morning'}, caption: 'first words'},
      {id: 'b', src: 'raw/sample.mp4', in: 90, out: 150, caption: 'second words', popup: {text: 'Pizza time'}},
      {id: 'c', src: 'raw/sample.mp4', in: 150, out: 240, speed: 2, label: {time: '9:00', text: 'Morning'}},
    ],
  };
  const v2 = normalizeEdit(v1).edit;
  write(path.join(root, 'sample-v1', 'edit.json'), v1);
  write(path.join(root, 'sample-v1', '.studio/history', '1000.json'), v1);
  write(path.join(root, 'sample-v1', '.studio/history', '2000.json'), v2);
  write(path.join(root, 'sample-v2', 'edit.json'), v2);
  write(path.join(root, 'sample-v2', '.studio/edit.v1.json'), v1);
  return root;
}

const videos = syntheticOnly
  ? createSampleLibrary()
  : opt('--videos')
    ? path.resolve(opt('--videos')!)
    : (await import('../server/paths.ts')).VIDEOS;

let passed = 0;
let failed = 0;
function report(name: string, problems: string[], info: string) {
  if (problems.length) {
    failed++;
    console.log(`FAIL  ${name}`);
    for (const p of problems) console.log(`      ${p}`);
  } else {
    passed++;
    console.log(`ok    ${name.padEnd(34)} ${info}`);
  }
}
const fmt = (w: Span | null) => (w ? `${w.from}–${w.from + w.len - 1}` : 'none');

// Everything but the words: what the migration must leave alone.
function nonText(doc: object) {
  const {version: _v, title: _t, endCard: _e, texts: _x, clips, ...rest} = doc as Record<string, unknown>;
  // A clip numbered in a hand-written doc reads as its string (as normalizeEdit reads it when no other
  // clip has that string; compareWithV1 names such clips as the v2 doc does before it gets here).
  return {...rest, clips: (clips as Record<string, unknown>[]).map(({label: _l, caption: _c, bubble: _b, popup: _p, title: _t, ...c}) => (typeof c.id === 'number' ? {...c, id: String(c.id)} : c))};
}

// A v2 doc against the v1 doc it came from.
function compareWithV1(v1: EditDocV1, v2: EditDoc): string[] {
  const problems: string[] = [];
  // A clip id that isn't a string is named as the v2 doc names the clip in its place (normalizeEdit
  // makes 1 "1", or "1-2" beside a clip "1"; true "true"), so texts pair up by clip, not by spelling.
  v1 = {...v1, clips: v1.clips.map((c, i) => (typeof c.id === 'string' ? c : {...c, id: v2.clips[i]?.id ?? c.id}))};
  const ref = v1Texts(v1);
  const ids = (xs: {id: string}[]) => xs.map((x) => x.id).join(', ');
  if (ids(ref) !== ids(v2.texts)) problems.push(`stacking order differs\n        v1: ${ids(ref)}\n        v2: ${ids(v2.texts)}`);
  const byId = new Map(v2.texts.map((t) => [t.id, t]));
  const held = heldTexts(v2);
  for (const r of ref) {
    const t = byId.get(r.id);
    if (!t) {
      problems.push(`${r.id}: missing`);
      continue;
    }
    if (t.kind !== r.kind) problems.push(`${r.id}: kind ${t.kind}, v1 drew a ${r.kind}`);
    const want = r.len > 0 ? {from: r.from, len: r.len} : null;
    const got = textWindow(v2, t);
    if (!isDeepStrictEqual(got, want)) problems.push(`${r.id}: shows on frames ${fmt(got)}, v1 showed it on ${fmt(want)}`);
    for (const [k, v] of Object.entries(r.words)) {
      const w = (t as Record<string, unknown>)[k] ?? '';
      if (w !== v) problems.push(`${r.id}: ${k} is ${JSON.stringify(w)}, v1 had ${JSON.stringify(v)}`);
    }
    for (const [k, v] of Object.entries(r.fields ?? {})) {
      const w = (t as Record<string, unknown>)[k];
      if (w !== (v == null ? undefined : Number(v))) problems.push(`${r.id}: ${k} is ${JSON.stringify(w)}, v1 had ${JSON.stringify(v)}`);
    }
    // Held: drawn without a new rise or pop, as v1 drew a line repeated from the clip before.
    if (r.len > 0 && (r.kind === 'label' || r.kind === 'caption') && held.has(r.id) !== !!r.held) problems.push(`${r.id}: ${held.has(r.id) ? 'held' : 'animates'}, v1 ${r.held ? 'held it' : 'animated it'}`);
  }
  if (v2.version !== 2) problems.push(`version is ${v2.version}`);
  if (!isDeepStrictEqual(nonText(v1), nonText(v2))) problems.push('something besides the texts changed (clips, fps, size, style or notes)');
  return problems;
}

// Normalizing again changes nothing; neither does writing to disk and reading back.
function stable(v2: EditDoc): string[] {
  const problems: string[] = [];
  const again = normalizeEdit(v2);
  if (again.edit !== v2 || again.warnings.length) problems.push(`normalizing twice changed it (${again.warnings.join('; ')})`);
  const disk = JSON.parse(JSON.stringify(orderEdit(v2))) as EditDoc;
  const reread = normalizeEdit(disk);
  if (reread.edit !== disk || reread.warnings.length) problems.push('the doc as written to disk is not a clean v2 doc');
  if (!isDeepStrictEqual(disk, JSON.parse(JSON.stringify(v2)))) problems.push('writing to disk changed more than key order');
  v2.texts.forEach((t, i) => {
    if (!isDeepStrictEqual(textWindow(disk, disk.texts[i]), textWindow(v2, t))) problems.push(`${t.id}: its window changed on disk`);
  });
  return problems;
}

const isTimed = (t: TextItem) => t.kind !== 'end' && t.id !== 'title' && (t.start != null || t.dur != null || !!t.hidden);
const bakedList = (v2: EditDoc) =>
  v2.texts.filter(isTimed).map((t) => `${t.id} ${[t.start != null && `start ${t.start}`, t.dur != null && `dur ${t.dur}`, t.hidden && 'hidden'].filter(Boolean).join(' ')}`);

function checkDoc(name: string, v1: EditDocV1 | null, v2: EditDoc, extra: string[] = [], source = '') {
  const problems = [...extra, ...(v1 ? compareWithV1(v1, v2) : []), ...stable(v2)];
  const baked = bakedList(v2);
  const warnings = checkEdit(v2).map((w) => w.msg);
  report(name, problems, `${v2.texts.length} texts, ${baked.length} timed${baked.length ? ` (${baked.join(', ')})` : ''}${warnings.length ? `; warnings: ${warnings.join('; ')}` : ''}${source ? ` [${source}]` : ''}`);
}

// ---------- projects ----------
const projects = fs.existsSync(videos) ? fs.readdirSync(videos).filter((n) => fs.existsSync(path.join(videos, n, 'edit.json'))).sort() : [];
console.log(`check-texts: ${projects.length} projects in ${videos}`);
// A mistyped --videos must not pass by checking nothing.
report('projects found', projects.length ? [] : [`no project with an edit.json in ${videos}`], `${projects.length} projects`);
const readJson = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
for (const name of projects) {
  const dir = path.join(videos, name);
  const doc = readJson(path.join(dir, 'edit.json'));
  const backup = path.join(dir, '.studio/edit.v1.json');
  if (doc.version !== 2) {
    checkDoc(name, doc, normalizeEdit(doc).edit, [], 'v1 edit.json, migrated in memory');
  } else {
    const n = normalizeEdit(doc);
    const extra = n.warnings.map((w) => `on disk: ${w}`);
    if (fs.existsSync(backup)) {
      const v1 = readJson(backup);
      const same = isDeepStrictEqual(normalizeEdit(v1).edit, doc);
      checkDoc(name, v1, n.edit, extra, `v2 edit.json vs .studio/edit.v1.json${same ? '' : ', edited since the migration'}`);
    } else checkDoc(name, null, n.edit, extra, 'v2 edit.json, no v1 backup');
  }
}

if (syntheticOnly || args.includes('--history')) {
  for (const name of projects) {
    const hdir = path.join(videos, name, '.studio/history');
    if (!fs.existsSync(hdir)) continue;
    const files = fs.readdirSync(hdir).filter((f) => f.endsWith('.json')).sort();
    const problems: string[] = [];
    let v1n = 0;
    for (const f of files) {
      try {
        const doc = readJson(path.join(hdir, f));
        const v2 = normalizeEdit(doc).edit;
        if (doc.version !== 2) {
          v1n++;
          problems.push(...compareWithV1(doc, v2).map((p) => `${f}: ${p}`));
        }
        problems.push(...stable(v2).map((p) => `${f}: ${p}`));
      } catch (e) {
        problems.push(`${f}: ${e}`);
      }
    }
    report(`${name} history`, problems, `${files.length} snapshots (${v1n} v1)`);
  }
}

// ---------- synthetic docs ----------
const base = {fps: 30, width: 1080, height: 1920};
const clip = (id: string, out: number, extra: Partial<ClipV1> = {}): ClipV1 => ({id, src: 'raw/a.mp4', in: 0, out, ...extra});
const synthetic: Record<string, EditDocV1> = {
  'empty': {version: 1, ...base, clips: []},
  'empty, with title and end card': {version: 1, ...base, title: {text: 'hi', seconds: 2}, endCard: {text: 'bye', seconds: 1.5}, clips: []},
  'title only': {
    version: 1, ...base, title: {text: 'a day', sub: 'as an intern', seconds: 2.5},
    clips: [
      clip('a', 1.5, {label: {time: '8:00', text: 'under the title'}, caption: 'never seen', bubble: 'nope'}),
      clip('b', 2, {label: {time: '9:00', text: 'straddles'}, caption: 'late *start*', bubble: 'pop'}),
      clip('c', 1, {caption: 'clear', bubble: 'b'}),
    ],
  },
  'no title': {
    version: 1, ...base, endCard: {text: 'follow', seconds: 2},
    clips: [
      clip('a', 2, {label: {time: '1:00', text: 'first'}, bubble: 'hey'}),
      clip('b', 1.5, {caption: 'cut by the end card', bubble: 'bubbles outlive it'}),
      clip('c', 1, {label: {time: '2:00', text: 'under the end card'}, caption: 'hidden', bubble: 'also hidden'}),
    ],
  },
  'speed clips': {
    version: 1, ...base, title: {text: 'fast\nand slow', seconds: 2.2}, endCard: {text: 'bye', seconds: 1.6},
    clips: [
      clip('s1', 3.3, {in: 0.4, speed: 2, label: {time: '7:00', text: 'double'}, bubble: 'zoom'}),
      clip('s2', 1.1, {in: 0.2, speed: 0.5, caption: 'half *speed*'}),
      clip('s3', 2.9, {in: 1.3, speed: 0.8, label: {time: '', text: 'no time'}, caption: 'slow', bubble: 'slow pop'}),
      clip('s4', 4.2, {in: 2.05, speed: 1.25, caption: 'last', bubble: 'last pop'}),
    ],
  },
  'tiny clips, zero-length title': {
    version: 1, ...base, title: {text: 'blink', seconds: 0}, endCard: {text: 'gone', seconds: 0.1},
    clips: [clip('t1', 0.1, {bubble: 'too short to pop', caption: 'brief'}), clip('t2', 0.04, {label: {time: '0:01', text: 'one frame'}}), clip('t3', 1, {caption: 'normal'})],
  },
  // v1 allowed clip ids that are numbers, from 0: the texts must keep matching their clips.
  'numeric clip ids': {
    version: 1, ...base, title: {text: 'hi', seconds: 1},
    clips: [clip(0 as unknown as string, 2, {label: {time: '9:00', text: 'zero'}, caption: 'hello'}), clip(1 as unknown as string, 3, {bubble: 'pop'})],
  },
  // A negative card length drew no card in v1 and held back no words.
  'negative card lengths': {
    version: 1, ...base, title: {text: 'never', seconds: -1}, endCard: {text: 'never', seconds: -1.5},
    clips: [clip('a', 2, {label: {time: '1:00', text: 'from the start'}, bubble: 'pop'}), clip('b', 2, {caption: 'to the end'})],
  },
  // A negative end card still counted in v1's "cut before the end card" (total - its frames - start),
  // so popups and clips' own titles near the end were cut that much later, past the video's end.
  'negative end card: a popup on the last frames': {
    version: 1, ...base, endCard: {text: 'never', seconds: -1},
    clips: [clip('a', 2), clip('b', 0.4, {popup: {text: 'hi'}})],
  },
  'negative end card: a clip title past the end': {
    version: 1, ...base, endCard: {text: 'never', seconds: -1},
    clips: [clip('a', 1, {title: {text: 'act two', seconds: 3}}), clip('b', 1)],
  },
  'negative end card: a popup past the end': {
    version: 1, ...base, endCard: {text: 'never', seconds: -1},
    clips: [clip('a', 2), clip('b', 1, {popup: {text: 'hi', seconds: 2}})],
  },
  // Clips' own titles: over the opening title's end (its words wait for both), a chain where a later
  // clip's title starts under an earlier one's, one cut short by the end card, one the end card
  // covers, one with no length, one with no words, one with a length written as a string.
  'clip titles': {
    version: 1, ...base, title: {text: 'open', sub: 'ing', seconds: 1.5}, endCard: {text: 'bye', seconds: 1},
    clips: [
      clip('a', 1, {label: {time: '1', text: 'a'}, title: {text: 'second act', seconds: 1}}),
      clip('b', 1, {caption: 'waits for a', bubble: 'b', title: {text: 'b title', sub: 'sub 🇺🇸', seconds: 1.5}}),
      clip('c', 1, {label: {time: '3', text: 'c'}, title: {text: 'c title', seconds: '0.5' as unknown as number}}),
      clip('d', 2, {caption: 'd', title: {text: '', sub: 'no words', seconds: 1}}),
      clip('e', 1, {label: {time: '5', text: 'e'}, title: {text: 'no length'} as never}),
      clip('f', 2, {caption: 'f', title: {text: 'cut short', seconds: 3}}),
      clip('g', 1, {label: {time: '7', text: 'g'}, title: {text: 'under the end card', seconds: 1}}),
    ],
  },
  // Popups: the defaults, every field, past their clip, cut short by the end card, too short to draw
  // (6 frames), none under the end card, a start written as a string, one with no words.
  'popups': {
    version: 1, ...base, title: {text: 't', seconds: 1}, endCard: {text: 'e', seconds: 1.5},
    clips: [
      clip('a', 1, {popup: {text: 'under the title'}}),
      clip('b', 1, {popup: {text: 'all fields', title: 'Alert', button: 'OK', at: 0.5, seconds: 1.4, y: 0.3}}),
      clip('c', 1, {popup: {text: 'six frames', at: 0.1, seconds: 0.2}}),
      clip('d', 1, {popup: {text: 'seven frames', at: 0.1, seconds: 0.23}}),
      clip('e', 1, {popup: {text: 'string start', at: '0.4' as unknown as number}}),
      clip('f', 1, {popup: {text: '', title: 'no words'}}),
      clip('g', 2, {popup: {text: 'cut short', at: 0.2, seconds: 3}}),
      clip('h', 1, {popup: {text: 'under the end card'}}),
    ],
  },
  // A title with no length drew no title in v1 (its seconds times fps was NaN) and held back no words;
  // a title of length "" and an end card of length null drew nothing either (0 frames).
  'title without a length': {
    version: 1, ...base, title: {text: 'day in\nmy life', sub: 'as a swe intern'} as never, endCard: {text: 'e', seconds: 1},
    clips: [clip('a', 3, {label: {time: '8:00', text: 'from the start'}, bubble: 'pop'}), clip('b', 1, {caption: 'b'})],
  },
  'cards of no length': {
    version: 1, ...base, title: {text: 't', seconds: '' as unknown as number}, endCard: {text: 'e', seconds: null as unknown as number},
    clips: [clip('a', 2, {label: {time: '1:00', text: 'a'}, bubble: 'pop'}), clip('b', 2, {caption: 'to the very end'})],
  },
  // Lines repeated from the clip before: held when this clip's words start with it and the last
  // clip's showed; not when a title delays them, after a clip under the title, or with other words.
  'held lines': {
    version: 1, ...base, style: 'bold', title: {text: 't', seconds: 1}, endCard: {text: 'e', seconds: 1},
    clips: [
      clip('a', 0.5, {label: {time: '9:30 AM', text: 'drive'}, caption: 'same'}),
      clip('b', 1, {label: {time: '9:30 AM', text: 'drive'}, caption: 'same'}),
      clip('c', 1, {label: {time: '9:30 AM', text: 'drive'}, caption: 'same', bubble: 'b'}),
      clip('d', 1, {label: {time: '9:30 AM', text: 'other'}, caption: 'same'}),
      clip('e', 1, {label: {time: '9:30 AM', text: 'other'}, caption: 'new', title: {text: 'delay', seconds: 0.5}}),
      clip('f', 1, {label: {time: '9:30 AM', text: 'other'}, caption: 'new'}),
      clip('g', 1, {caption: 'new'}),
      clip('h', 1, {label: {time: '9:30 AM', text: 'other'}, caption: 'new'}),
    ],
  },
};
for (const [name, doc] of Object.entries(synthetic)) checkDoc(`synthetic: ${name}`, doc, normalizeEdit(doc).edit);

function expect(problems: string[], ok: boolean, what: string) {
  if (!ok) problems.push(what);
}
const win = (e: EditDoc, id: string) => {
  const t = e.texts.find((x) => x.id === id);
  return t ? textWindow(e, t) : undefined;
};
const shifted = (w: Span | null | undefined, by: number) => (w ? {from: w.from + by, len: w.len} : w);

// A doc for the clip edits: whole-clip, start-only and start+dur texts on b.
const opsDoc = (() => {
  const e = normalizeEdit({
    version: 1, ...base, title: {text: 't', seconds: 1}, endCard: {text: 'e', seconds: 1},
    clips: [clip('a', 2, {label: {time: '1', text: 'a'}, caption: 'whole a'}), clip('b', 3, {caption: 'whole b', bubble: 'b pop'}), clip('c', 4, {speed: 2, caption: 'c'})],
  }).edit;
  e.texts.push(
    {id: 'early', kind: 'caption', clip: 'b', start: 0.5, dur: 1, text: 'early'},
    {id: 'late', kind: 'caption', clip: 'b', start: 2, dur: 0.5, text: 'late'},
    {id: 'open', kind: 'caption', clip: 'b', start: 0.2, text: 'open-ended'},
    {id: 'free', kind: 'caption', start: 1, dur: 2, text: 'not on a clip'},
  );
  return e;
})();
const total = (e: EditDoc) => clipSpans(e).reduce((n, s) => n + s.len, 0);
const aLen = clipFrames(opsDoc.clips[0], 30); // 60
const bLen = clipFrames(opsDoc.clips[1], 30); // 90

{
  const p: string[] = [];
  const e = opsDoc;
  const s = splitClip(e, 'b', 45, 'b2', (t) => `${t.id}~2`);
  expect(p, s.clips.map((c) => c.id).join() === 'a,b,b2,c', `clips are ${s.clips.map((c) => c.id)}`);
  expect(p, s.clips[1].out === 1.5 && s.clips[2].in === 1.5, 'the halves meet at 1.5 s');
  expect(p, total(s) === total(e), 'the split changed the length');
  expect(p, isDeepStrictEqual(win(s, 'b.caption'), {from: aLen, len: 45}), `b.caption on the first half: ${fmt(win(s, 'b.caption')!)}`);
  expect(p, isDeepStrictEqual(win(s, 'b.caption~2'), {from: aLen + 45, len: 45}), `copy on the second half: ${fmt(win(s, 'b.caption~2')!)}`);
  expect(p, s.texts.find((t) => t.id === 'b.caption~2')?.clip === 'b2', 'the copy sticks to b2');
  expect(p, isDeepStrictEqual(win(s, 'early'), win(e, 'early')), 'early moved');
  expect(p, s.texts.find((t) => t.id === 'early')?.clip === 'b', 'early left b');
  expect(p, isDeepStrictEqual(win(s, 'late'), win(e, 'late')), `late moved: ${fmt(win(s, 'late')!)} vs ${fmt(win(e, 'late')!)}`);
  const late = s.texts.find((t) => t.id === 'late');
  expect(p, late?.clip === 'b2' && late.start === 0.5, `late is on ${late?.clip} at ${late?.start}`);
  // The first half's whole-clip texts are the same entries, untouched.
  for (const id of ['b.caption', 'early']) expect(p, isDeepStrictEqual(s.texts.find((t) => t.id === id), e.texts.find((t) => t.id === id)), `${id} changed on the first half`);
  // Start-only texts (open at +6 frames, the migrated b.bubble at +5) ran to b's end: they stay on the
  // first half, now ending at the cut, and the second half gets a whole-clip copy (as version 1 did).
  expect(p, isDeepStrictEqual(win(s, 'open'), {from: aLen + 6, len: 39}) && isDeepStrictEqual(s.texts.find((t) => t.id === 'open'), e.texts.find((t) => t.id === 'open')), `open: ${fmt(win(s, 'open')!)} ${JSON.stringify(s.texts.find((t) => t.id === 'open'))}`);
  expect(p, isDeepStrictEqual(win(s, 'b.bubble'), {from: aLen + 5, len: 40}), `b.bubble: ${fmt(win(s, 'b.bubble')!)}`);
  for (const id of ['open', 'b.bubble']) {
    const copy = s.texts.find((t) => t.id === `${id}~2`);
    expect(p, isDeepStrictEqual(win(s, `${id}~2`), {from: aLen + 45, len: 45}) && copy?.clip === 'b2' && copy.start === undefined && copy.dur === undefined, `${id}~2: ${fmt(win(s, `${id}~2`)!)} ${JSON.stringify(copy)}`);
  }
  for (const id of ['a.label', 'a.caption', 'c.caption', 'free', 'title', 'end']) expect(p, isDeepStrictEqual(win(s, id), win(e, id)), `${id} moved`);
  // A text starting exactly at the cut goes to the second half, at its start.
  {
    const at = {...e, texts: [...e.texts, {id: 'at', kind: 'caption' as const, clip: 'b', start: 1.5, dur: 0.5, text: 'at the cut'}, {id: 'at-open', kind: 'caption' as const, clip: 'b', start: 1.5, text: 'at the cut, open'}]};
    const sa = splitClip(at, 'b', 45, 'b2', (t) => `${t.id}~2`);
    expect(p, isDeepStrictEqual(sa.texts.find((t) => t.id === 'at'), {id: 'at', kind: 'caption', clip: 'b2', dur: 0.5, text: 'at the cut'}), `at: ${JSON.stringify(sa.texts.find((t) => t.id === 'at'))}`);
    expect(p, isDeepStrictEqual(sa.texts.find((t) => t.id === 'at-open'), {id: 'at-open', kind: 'caption', clip: 'b2', text: 'at the cut, open'}) && !sa.texts.some((t) => t.id === 'at-open~2'), `at-open: ${JSON.stringify(sa.texts.filter((t) => t.id.startsWith('at-open')))}`);
  }
  // Splitting and deleting the second half shows what trimming the clip to the cut shows.
  {
    const cutAway = deleteClip(s, 'b2');
    const trimmed = {...e, clips: e.clips.map((c) => (c.id === 'b' ? {...c, out: 1.5} : c))};
    for (const id of ['b.caption', 'b.bubble', 'open', 'early', 'a.label', 'c.caption', 'title', 'end']) expect(p, isDeepStrictEqual(win(cutAway, id), win(trimmed, id)), `split + delete vs trim, ${id}: ${fmt(win(cutAway, id)!)} vs ${fmt(win(trimmed, id)!)}`);
  }
  expect(p, splitClip(e, 'b', 0, 'x', (t) => t.id) === e && splitClip(e, 'b', bLen, 'x', (t) => t.id) === e, 'a split at an edge changed the doc');
  // The cut stays inside the clip for any offset, not only the whole frames the editor passes: a clip
  // 0.3 frames long counts as 1 frame, and offsets 0.2 and 0.9 would put the cut before its in point
  // or past its out point.
  const tiny = {...e, clips: [...e.clips, clip('t', 1.01, {in: 1})]};
  for (const off of [0.2, 0.9]) expect(p, splitClip(tiny, 't', off, 'x', (t) => t.id) === tiny, `a split at +${off} of a 0.3-frame clip changed the doc`);
  const s2 = splitClip(e, 'c', 30, 'c2', (t) => `${t.id}~2`); // speed 2: 30 output frames = 2 s of source
  expect(p, s2.clips[2].out === 2 && s2.clips[3].in === 2 && total(s2) === total(e), 'split of a 2x clip');
  report('synthetic: split', p, 'whole-clip texts copied; timed ones kept their frames; start-only ones end at the cut with a whole-clip copy after it (for texts that start before the cut, split + delete = trim); edges ignored; a cut never lands outside the clip');
}
{
  // A split never changes the video's length: every split point of every clip in the projects, plus
  // clips whose length in frames ends in .5 (b03 in v2-serif: 2.9–4.15 s is 37.5 frames, shown as 38).
  const p: string[] = [];
  const docs: EditDoc[] = projects.map((n) => normalizeEdit(readJson(path.join(videos, n, 'edit.json'))).edit);
  docs.push({...emptyEdit(), texts: [], clips: [clip('h1', 4.15, {in: 2.9}), clip('h2', 1.05, {in: 0.2, speed: 0.75}), clip('h3', 2.35, {in: 0.1, speed: 1.5}), clip('h4', 0.75)]});
  // A grid of lengths, starts, frame rates and speeds (float error rounds some exact cuts the wrong way).
  for (const fps of [25, 29.97, 30]) {
    for (const speed of [1, 0.8, 1.25, 2]) {
      const clips: ClipV1[] = [];
      for (const start of [0, 0.1, 2.9]) for (let l = 5; l <= 200; l++) clips.push(clip(`g${clips.length}`, start + l / 100, {in: start, ...(speed !== 1 ? {speed} : {})}));
      docs.push({...emptyEdit(), fps, texts: [], clips});
    }
  }
  let points = 0;
  for (const d of docs) {
    const len = total(d);
    for (const c of d.clips) {
      const n = clipFrames(c, d.fps);
      for (let off = 1; off < n; off++) {
        points++;
        const s = splitClip(d, c.id, off, `${c.id}~split`, (t) => `${t.id}~split`);
        if (s === d) p.push(`${c.id} +${off}: not split`);
        else if (total(s) !== len) p.push(`${c.id} (${c.in}–${c.out} s at ${d.fps} fps, speed ${c.speed ?? 1}) split at +${off}: ${total(s)} frames instead of ${len}`);
        else if (clipFrames(s.clips.find((x) => x.id === c.id)!, d.fps) !== off) p.push(`${c.id} split at +${off}: the first half has ${clipFrames(s.clips.find((x) => x.id === c.id)!, d.fps)} frames`);
        if (p.length > 10) break;
      }
      if (p.length > 10) break;
    }
  }
  report('synthetic: split keeps the length', p, `${points} split points in ${docs.length} docs (projects, .5-frame clips, 25/29.97/30 fps x 4 speeds); the first half always ends at the playhead`);
}
{
  const p: string[] = [];
  const e = opsDoc;
  const d = duplicateClip(e, 'b', 'bx', (t) => `${t.id}+`);
  expect(p, d.clips.map((c) => c.id).join() === 'a,b,bx,c', `clips are ${d.clips.map((c) => c.id)}`);
  for (const t of e.texts.filter((t) => t.clip === 'b')) {
    const i = d.texts.findIndex((x) => x.id === t.id);
    expect(p, d.texts[i + 1]?.id === `${t.id}+` && d.texts[i + 1].clip === 'bx', `${t.id} has no copy right after it`);
    expect(p, isDeepStrictEqual(win(d, `${t.id}+`), shifted(win(e, t.id), bLen)), `${t.id}+ is not ${bLen} frames after ${t.id}`);
  }
  expect(p, isDeepStrictEqual(win(d, 'c.caption'), shifted(win(e, 'c.caption'), bLen)), 'c.caption did not move with c');
  expect(p, isDeepStrictEqual(win(d, 'end'), shifted(win(e, 'end'), bLen)), 'the end card did not stay at the end');
  for (const id of ['a.label', 'title', 'free']) expect(p, isDeepStrictEqual(win(d, id), win(e, id)), `${id} moved`);
  report('synthetic: duplicate', p, 'copies with new ids, later texts moved with their clips');
}
{
  const p: string[] = [];
  const e = opsDoc;
  const d = deleteClip(e, 'b');
  expect(p, !d.texts.some((t) => t.clip === 'b'), 'texts on b survived');
  expect(p, d.texts.length === e.texts.filter((t) => t.clip !== 'b').length, 'other texts were lost');
  expect(p, isDeepStrictEqual(win(d, 'c.caption'), shifted(win(e, 'c.caption'), -bLen)), 'c.caption did not move with c');
  for (const id of ['a.label', 'title', 'free']) expect(p, isDeepStrictEqual(win(d, id), win(e, id)), `${id} moved`);
  report('synthetic: delete', p, "the clip's texts went with it");
}
{
  const p: string[] = [];
  const m = {...opsDoc, texts: [...opsDoc.texts, {id: 'ghost', kind: 'caption' as const, clip: 'zz', text: 'ghost'}]};
  expect(p, win(m, 'ghost') === null, 'a text on a missing clip has a window');
  expect(p, checkEdit(m).some((w) => w.textId === 'ghost' && w.fix === 'missing-clip'), 'no missing-clip warning');
  report('synthetic: missing clip', p, 'not drawn, warned with a fix');
}
{
  // Titles and popups stuck to a clip have their own length (2 s unless dur): they never stretch to the
  // clip. A split leaves one on the half where it starts, with its frames; a duplicate copies it; a delete
  // takes it; a lane drag re-anchors it; + title / + popup on a clip make one, stacked under the titles
  // (a popup) or the end card (a title).
  const p: string[] = [];
  const e: EditDoc = {...opsDoc, texts: [
    ...opsDoc.texts.filter((t) => t.kind !== 'title' && t.kind !== 'end'),
    {id: 'b.popup', kind: 'popup', clip: 'b', start: 0.25, text: 'hi', bar: 'Alert', button: 'OK', y: 0.3},
    {id: 'late.popup', kind: 'popup', clip: 'b', start: 2, dur: 0.5, text: 'after the cut'},
    ...opsDoc.texts.filter((t) => t.kind === 'title'),
    {id: 'b.title', kind: 'title', clip: 'b', text: 'stuck', sub: 'to b'},
    ...opsDoc.texts.filter((t) => t.kind === 'end'),
  ]};
  expect(p, isDeepStrictEqual(win(e, 'b.title'), {from: aLen, len: 60}) && isDeepStrictEqual(win(e, 'b.popup'), {from: aLen + 8, len: 60}) && isDeepStrictEqual(win(e, 'late.popup'), {from: aLen + 60, len: 15}), `windows: ${fmt(win(e, 'b.title')!)} ${fmt(win(e, 'b.popup')!)} ${fmt(win(e, 'late.popup')!)}`);
  const s = splitClip(e, 'b', 45, 'b2', (t) => `${t.id}~2`);
  for (const id of ['b.title', 'b.popup', 'late.popup']) expect(p, isDeepStrictEqual(win(s, id), win(e, id)), `split moved ${id}: ${fmt(win(s, id)!)}`);
  expect(p, !s.texts.some((t) => t.id === 'b.title~2' || t.id === 'b.popup~2' || t.id === 'late.popup~2'), 'split copied a title or popup');
  expect(p, s.texts.find((t) => t.id === 'b.title')?.clip === 'b' && s.texts.find((t) => t.id === 'b.popup')?.clip === 'b', 'split moved a title or popup that starts before the cut');
  expect(p, isDeepStrictEqual(s.texts.find((t) => t.id === 'late.popup'), {id: 'late.popup', kind: 'popup', clip: 'b2', start: 0.5, dur: 0.5, text: 'after the cut'}), `late.popup: ${JSON.stringify(s.texts.find((t) => t.id === 'late.popup'))}`);
  const d = duplicateClip(e, 'b', 'bx', (t) => `${t.id}+`);
  for (const id of ['b.title', 'b.popup', 'late.popup']) {
    const t = d.texts.find((x) => x.id === `${id}+`);
    expect(p, t?.clip === 'bx' && isDeepStrictEqual(win(d, `${id}+`), shifted(win(e, id), bLen)) && isDeepStrictEqual({...t, id, clip: 'b'}, e.texts.find((x) => x.id === id)), `duplicate of ${id}: ${JSON.stringify(t)}`);
  }
  const x = deleteClip(e, 'b');
  expect(p, !x.texts.some((t) => ['b.title', 'b.popup', 'late.popup'].includes(t.id)), 'delete kept a title or popup of b');
  expect(p, x.texts.some((t) => t.id === 'title') && x.texts.some((t) => t.id === 'end'), 'delete took the opening title or end card');
  // Lane drags: onto c (10 frames in) for a second, and back to the very start of b.
  const cFrom = aLen + bLen;
  for (const id of ['b.title', 'b.popup']) {
    const r = retimeText(e, id, cFrom + 10, 30);
    const t = r.texts.find((y) => y.id === id);
    expect(p, t?.clip === 'c' && t.start === 0.33 && t.dur === 1 && isDeepStrictEqual(win(r, id), {from: cFrom + 10, len: 30}), `${id} dragged onto c: ${JSON.stringify(t)} ${fmt(win(r, id)!)}`);
    const back = retimeText(e, id, aLen, 60);
    expect(p, isDeepStrictEqual(win(back, id), {from: aLen, len: 60}) && back.texts.find((y) => y.id === id)?.clip === 'b', `${id} dragged to b's start: ${JSON.stringify(back.texts.find((y) => y.id === id))}`);
  }
  // + title and + popup on c.
  const ids = (doc: EditDoc) => doc.texts.map((t) => t.id);
  const at = addText(e, 'title', 'c.title', {clip: 'c'});
  const ct = at.texts.find((t) => t.id === 'c.title');
  expect(p, isDeepStrictEqual(ct, {id: 'c.title', kind: 'title', clip: 'c', dur: 2, text: 'day in\nmy life', sub: 'as a swe intern'}) && isDeepStrictEqual(win(at, 'c.title'), {from: cFrom, len: 60}), `+ title: ${JSON.stringify(ct)} ${fmt(win(at, 'c.title')!)}`);
  expect(p, ids(at).indexOf('c.title') === ids(at).indexOf('end') - 1 && ids(at).indexOf('c.title') > ids(at).indexOf('b.title'), `+ title stacked at ${ids(at).indexOf('c.title')}: ${ids(at)}`);
  const ap = addText(e, 'popup', 'c.popup', {clip: 'c'});
  const cp = ap.texts.find((t) => t.id === 'c.popup');
  expect(p, isDeepStrictEqual(cp, {id: 'c.popup', kind: 'popup', clip: 'c', start: 0.25, dur: 2, text: 'new reminder'}) && isDeepStrictEqual(win(ap, 'c.popup'), {from: cFrom + 8, len: 60}), `+ popup: ${JSON.stringify(cp)} ${fmt(win(ap, 'c.popup')!)}`);
  expect(p, ids(ap).indexOf('c.popup') === ids(ap).indexOf('title') - 1, `+ popup stacked at ${ids(ap).indexOf('c.popup')}: ${ids(ap)}`);
  // The T button with a popup or title: its own length at the playhead.
  const tp = addText(e, 'popup', 'tp', {at: cFrom + 5});
  expect(p, isDeepStrictEqual(win(tp, 'tp'), {from: cFrom + 5, len: 60}), `popup at the playhead: ${fmt(win(tp, 'tp')!)}`);
  // A whole-clip caption split in two is held across the cut (it doesn't pop again); the bubble isn't.
  const held = heldTexts(splitClip(opsDoc, 'b', 45, 'b2', (t) => `${t.id}~2`));
  expect(p, held.has('b.caption~2') && held.has('open~2') && !held.has('b.caption') && !held.has('b.bubble~2'), `held after a split: ${[...held]}`);
  expect(p, heldTexts(opsDoc).size === 0, `held in opsDoc: ${[...heldTexts(opsDoc)]}`);
  report('synthetic: titles and popups on clips', p, 'own 2 s length; split leaves them where they start, duplicate copies, delete takes, a drag re-anchors; + title / + popup on a clip; a split caption is held across the cut');
}
{
  const p: string[] = [];
  const mixed = {
    version: 2, ...base,
    clips: [
      {id: 'a', src: 'raw/a.mp4', in: 0, out: 2, label: {time: '9:57', text: 'new words'}},
      {id: 'b', src: 'raw/a.mp4', in: 0, out: 2, caption: 'stray caption'},
    ],
    texts: [
      {id: 'a.label', kind: 'label', clip: 'a', start: 0.5, time: '9:00', text: 'old words', x: 0.3, y: 0.2, scale: 1.4, font: 'Caveat'},
      {id: 'title', kind: 'title', dur: 3, text: 'old title', scale: 1.2},
    ],
    title: {text: 'new title', sub: 'new sub', seconds: 2},
  };
  const n = normalizeEdit(mixed);
  const get = (id: string) => n.edit.texts.find((t) => t.id === id);
  expect(p, isDeepStrictEqual(get('a.label'), {id: 'a.label', kind: 'label', clip: 'a', start: 0.5, time: '9:57', text: 'new words', x: 0.3, y: 0.2, scale: 1.4, font: 'Caveat'}), `a.label: ${JSON.stringify(get('a.label'))}`);
  expect(p, isDeepStrictEqual(get('b.caption'), {id: 'b.caption', kind: 'caption', clip: 'b', text: 'stray caption'}), `b.caption: ${JSON.stringify(get('b.caption'))}`);
  expect(p, isDeepStrictEqual(get('title'), {id: 'title', kind: 'title', dur: 3, text: 'new title', sub: 'new sub', scale: 1.2}), `title: ${JSON.stringify(get('title'))}`);
  expect(p, !n.edit.clips.some((c) => 'label' in c || 'caption' in c || 'bubble' in c) && !('title' in n.edit), 'old fields remain');
  expect(p, n.warnings.length === 3, `warnings: ${n.warnings.join('; ')}`);
  expect(p, isDeepStrictEqual(nonText(mixed), nonText(n.edit)), 'clips changed');
  // A new clip text goes under the cards, as in version 1 and as "+ caption" does.
  expect(p, n.edit.texts.map((t) => t.id).join() === 'a.label,b.caption,title', `stacking: ${n.edit.texts.map((t) => t.id)}`);
  p.push(...stable(n.edit));
  report('synthetic: mixed legacy doc', p, 'words merged, position, size, font and timing kept, new clip text under the title, 3 warnings');
}
{
  // A version 1 doc that kept texts[] (a stale writer): texts[] keeps its timing and look; the old
  // fields bring only their words, and new ones get v1's timing.
  const p: string[] = [];
  const stale = {
    version: 1, ...base,
    title: {text: 'new title', sub: 'new sub', seconds: 2},
    endCard: {text: 'bye', seconds: 1.5},
    clips: [
      {id: 'a', src: 'raw/a.mp4', in: 0, out: 3, caption: 'new words'},
      {id: 'b', src: 'raw/a.mp4', in: 0, out: 3, caption: 'brand new'},
    ],
    texts: [
      {id: 'a.caption', kind: 'caption', clip: 'a', start: 0.5, dur: 1, text: 'old words', y: 0.3, color: '#FF0000'},
      {id: 'title', kind: 'title', dur: 2, text: 'old title', x: 0.2, scale: 1.3, font: 'Caveat'},
    ],
  };
  const n = normalizeEdit(stale);
  const get = (id: string) => n.edit.texts.find((t) => t.id === id);
  expect(p, isDeepStrictEqual(get('a.caption'), {id: 'a.caption', kind: 'caption', clip: 'a', start: 0.5, dur: 1, text: 'new words', y: 0.3, color: '#FF0000'}), `a.caption: ${JSON.stringify(get('a.caption'))}`);
  expect(p, isDeepStrictEqual(get('title'), {id: 'title', kind: 'title', dur: 2, text: 'new title', sub: 'new sub', x: 0.2, scale: 1.3, font: 'Caveat'}), `title: ${JSON.stringify(get('title'))}`);
  // b.caption is new: v1 drew it on all of b except the end card's last 1.5 s.
  expect(p, isDeepStrictEqual(get('b.caption'), {id: 'b.caption', kind: 'caption', clip: 'b', dur: 1.5, text: 'brand new'}), `b.caption: ${JSON.stringify(get('b.caption'))}`);
  expect(p, n.edit.texts.map((t) => t.id).join() === 'a.caption,b.caption,title,end', `stacking: ${n.edit.texts.map((t) => t.id)}`);
  expect(p, n.warnings.filter((w) => w.includes('updated the words')).length === 2 && n.warnings.filter((w) => w.includes('was turned into')).length === 2, `warnings: ${n.warnings.join('; ')}`);
  expect(p, n.edit.version === 2 && !('title' in n.edit) && !n.edit.clips.some((c) => 'caption' in c), 'old fields remain');
  p.push(...stable(n.edit));
  report('synthetic: v1 doc that kept texts[]', p, 'texts[] timing and look kept, old fields brought their words');
}
{
  // Version 1 card lengths: a numeric string worked in v1. A title with no length drew no title and held
  // back no words: it keeps its words with a length of 0 (the project list's cover), with a warning. An
  // end card whose length isn't a number broke every window in v1: it gets the default, with a warning.
  const p: string[] = [];
  const doc = (title: unknown, end: unknown) => ({version: 1, ...base, title: {text: 't', seconds: title}, endCard: {text: 'e', seconds: end}, clips: [clip('a', 6, {caption: 'c'})]}) as unknown as EditDocV1;
  const asString = normalizeEdit(doc('2', '1.5'));
  expect(p, isDeepStrictEqual(asString.edit, normalizeEdit(doc(2, 1.5)).edit) && asString.warnings.length === 0, `seconds as strings: ${JSON.stringify(asString.edit.texts)} ${asString.warnings}`);
  const missing = normalizeEdit(doc(undefined, 'soon'));
  const title = missing.edit.texts.find((t) => t.id === 'title');
  expect(p, title?.dur === 0 && title.text === 't' && !title.hidden && missing.edit.texts.find((t) => t.id === 'end')?.dur === 1.5, `lengths: ${JSON.stringify(missing.edit.texts)}`);
  expect(p, isDeepStrictEqual(win(missing.edit, 'a.caption'), {from: 0, len: 135}) && win(missing.edit, 'title') === null, `a.caption: ${fmt(win(missing.edit, 'a.caption')!)}, title ${fmt(win(missing.edit, 'title')!)}`);
  expect(p, missing.warnings.length === 2 && missing.warnings.some((w) => w.startsWith('the title had no length') && w.includes('stays hidden')), `warnings: ${missing.warnings.join('; ')}`);
  const stray = normalizeEdit({version: 2, ...base, clips: [clip('a', 3)], texts: [], title: {text: 'x'}});
  expect(p, stray.edit.texts[0]?.dur === 2 && typeof stray.edit.texts[0]?.dur === 'number', `stray title: ${JSON.stringify(stray.edit.texts)}`);
  report('synthetic: card lengths', p, 'numeric strings read as v1 did; a title with no length stays hidden (length 0), an end card with none gets the default, each with a warning');
}
{
  // Entries Claude might write by hand: nothing may reach the composition that would throw.
  const p: string[] = [];
  const n = normalizeEdit({
    version: 2, ...base, clips: [clip('a', 3)],
    texts: [
      {id: 'ok', kind: 'caption', clip: 'a', text: 'fine'},
      {id: 'no-words', kind: 'caption', clip: 'a'},
      {id: 'num-time', kind: 'label', clip: 'a', time: 957, text: 42},
      null,
      'a string',
      {kind: 'bubble', clip: 'a', text: 'no id'},
      {id: 'bad-numbers', kind: 'caption', clip: 'a', start: '0.5', dur: 'soon', scale: 'big', hidden: 'true', text: 'x'},
    ],
  });
  const t = n.edit.texts;
  expect(p, t.map((x) => x.id).join() === 'ok,no-words,num-time,text-6,bad-numbers', `ids: ${t.map((x) => x.id)}`);
  expect(p, t.every((x) => typeof x.text === 'string') && t[2].time === '957' && t[2].text === '42' && t[1].text === '', `words: ${JSON.stringify(t)}`);
  expect(p, t[4].start === 0.5 && !('dur' in t[4]) && !('scale' in t[4]) && t[4].hidden === true, `numbers: ${JSON.stringify(t[4])}`);
  expect(p, n.warnings.length === 10, `${n.warnings.length} warnings: ${n.warnings.join('; ')}`);
  expect(p, normalizeEdit(n.edit).warnings.length === 0, 'the fixed doc is not clean');
  const clean = normalizeEdit({version: 2, ...base, clips: [clip('a', 3)], texts: [{id: 'ok', kind: 'caption', clip: 'a', text: 'fine'}]});
  const again = normalizeEdit(clean.edit);
  expect(p, again.edit === clean.edit && again.warnings.length === 0, 'a clean doc was copied');
  p.push(...stable(n.edit));
  report('synthetic: hand-written entries', p, 'missing words, numbers as text, non-entries and a missing id fixed, 10 warnings');
}
{
  const p: string[] = [];
  const bare = normalizeEdit({version: 2, ...base, clips: []});
  expect(p, isDeepStrictEqual(bare.edit.texts, []) && bare.warnings.length === 1, 'a v2 doc without texts[]');
  const ee = emptyEdit();
  expect(p, normalizeEdit(ee).edit === ee, 'emptyEdit() is not clean v2');
  expect(p, isDeepStrictEqual(win(ee, 'title'), {from: 0, len: 60}) && win(ee, 'end') === null, 'emptyEdit() windows');
  expect(p, checkEdit(ee).length === 0, `emptyEdit() warnings: ${checkEdit(ee).map((w) => w.msg)}`);
  expect(p, (() => {
    try {
      normalizeEdit({version: 2});
      return false;
    } catch {
      return true;
    }
  })(), 'a doc without clips was accepted');
  for (const fps of [24, 25, 30, 60]) for (let f = 0; f <= 3000; f++) if (Math.round(secondsFor(f, fps) * fps) !== f) p.push(`secondsFor(${f}, ${fps}) = ${secondsFor(f, fps)}`);
  report('synthetic: new and bare docs', p, 'emptyEdit() is clean v2; secondsFor round-trips 0..3000 frames at 24/25/30/60 fps');
}
{
  // Kinds, aligns, fonts and ids Claude might get wrong: fixed (with a warning) so the text is drawn and
  // the doc can still be saved.
  const p: string[] = [];
  const n = normalizeEdit({
    version: 2, ...base, clips: [clip('a', 3)],
    texts: [
      {id: 'e1', kind: 'endCard', text: 'follow'},
      {id: 'c1', kind: 'Caption', clip: 'a', text: 'case'},
      {id: 's1', kind: 'sticker', clip: 'a', text: 'unknown'},
      {id: 'l1', clip: 'a', time: '9:57', text: 'no kind, has a time'},
      {id: 'n1', clip: 'a', text: 'no kind'},
      {id: 'al', kind: 'caption', clip: 'a', text: 'x', align: 'middle'},
      {id: 'al2', kind: 'caption', clip: 'a', text: 'x', align: 'justify'},
      {id: 'f1', kind: 'caption', clip: 'a', text: 'x', font: 'caveat'},
      {id: 'f2', kind: 'caption', clip: 'a', text: 'x', font: 'Comic Sans'},
      {id: 'dup', kind: 'caption', clip: 'a', text: 'first'},
      {id: 'dup', kind: 'caption', clip: 'a', text: 'second'},
      {id: 'dup-2', kind: 'caption', clip: 'a', text: 'third'},
    ],
  });
  const t = Object.fromEntries(n.edit.texts.map((x) => [x.id, x]));
  expect(p, t.e1?.kind === 'end' && t.c1?.kind === 'caption' && t.s1?.kind === 'caption' && t.l1?.kind === 'label' && t.n1?.kind === 'caption', `kinds: ${n.edit.texts.map((x) => `${x.id}=${x.kind}`)}`);
  expect(p, t.al?.align === 'center' && !('align' in t.al2) && t.f1?.font === 'Caveat' && (t.f2?.font as string) === 'Comic Sans', `align/font: ${JSON.stringify([t.al, t.al2, t.f1, t.f2])}`);
  expect(p, n.edit.texts.map((x) => x.id).join() === 'e1,c1,s1,l1,n1,al,al2,f1,f2,dup,dup-3,dup-2' && n.edit.texts[10].text === 'second', `ids: ${n.edit.texts.map((x) => x.id)}`);
  expect(p, n.warnings.length === 9, `${n.warnings.length} warnings: ${n.warnings.join('; ')}`);
  expect(p, checkEdit(n.edit).map((w) => w.msg).join() === 'text f2 has an unknown font "Comic Sans" (it uses the style\'s font)', `checkEdit: ${checkEdit(n.edit).map((w) => w.msg)}`);
  try {
    validate(n.edit);
  } catch (err) {
    p.push(`the fixed doc can't be saved: ${err}`);
  }
  p.push(...stable(n.edit));
  report('synthetic: kinds, aligns, fonts, ids', p, 'endCard/Caption/unknown/missing kinds, bad aligns, a font in the wrong case and repeated ids fixed with warnings; the doc saves');
}
{
  // Old-style fields bring only the words they have: a partial or bare-string field never blanks
  // words a text already has, and numbers become strings.
  const p: string[] = [];
  const has = [
    {id: 'a.label', kind: 'label', clip: 'a', time: '9:57 am', text: 'old', x: 0.2},
    {id: 'b.caption', kind: 'caption', clip: 'b', text: 'kept', y: 0.4},
    {id: 'title', kind: 'title', text: 'my tuesday', sub: 'as an intern', dur: 2},
    {id: 'end', kind: 'end', text: 'follow!', dur: 1.5},
  ];
  const mixed = (extra: object, clipsExtra: Record<string, object> = {}) => normalizeEdit({version: 2, ...base, clips: [clip('a', 3, clipsExtra.a), clip('b', 3, clipsExtra.b)], texts: has.map((x) => ({...x})), ...extra});
  const get = (r: ReturnType<typeof normalizeEdit>, id: string) => r.edit.texts.find((x) => x.id === id);
  let r = mixed({}, {a: {label: {text: 'coffee run'}} as never});
  expect(p, get(r, 'a.label')?.time === '9:57 am' && get(r, 'a.label')?.text === 'coffee run' && get(r, 'a.label')?.x === 0.2, `label with only a text: ${JSON.stringify(get(r, 'a.label'))}`);
  r = mixed({}, {a: {label: 'bare string'}});
  expect(p, get(r, 'a.label')?.time === '9:57 am' && get(r, 'a.label')?.text === 'bare string', `label as a string: ${JSON.stringify(get(r, 'a.label'))}`);
  r = mixed({title: {sub: 'week 3'}});
  expect(p, get(r, 'title')?.text === 'my tuesday' && get(r, 'title')?.sub === 'week 3', `title with only a sub: ${JSON.stringify(get(r, 'title'))}`);
  r = mixed({title: 'new title'});
  expect(p, get(r, 'title')?.text === 'new title' && get(r, 'title')?.sub === 'as an intern', `title as a string: ${JSON.stringify(get(r, 'title'))}`);
  r = mixed({endCard: {seconds: 2}});
  expect(p, get(r, 'end')?.text === 'follow!' && get(r, 'end')?.dur === 1.5, `end card with only seconds: ${JSON.stringify(get(r, 'end'))}`);
  r = mixed({}, {b: {caption: 42} as never});
  expect(p, get(r, 'b.caption')?.text === '42' && get(r, 'b.caption')?.y === 0.4, `number caption: ${JSON.stringify(get(r, 'b.caption'))}`);
  // New texts from such fields: a string title, a number caption on a clip without one.
  r = normalizeEdit({version: 2, ...base, clips: [clip('a', 3, {caption: 7} as never)], texts: [], title: 'hello'});
  expect(p, get(r, 'a.caption')?.text === '7' && get(r, 'title')?.text === 'hello' && !('sub' in get(r, 'title')!) && get(r, 'title')?.dur === 2, `new from odd fields: ${JSON.stringify(r.edit.texts)}`);
  // The same in a version 1 doc that kept texts[], and in a plain version 1 doc.
  r = normalizeEdit({version: 1, ...base, clips: [clip('a', 3, {label: {text: 'coffee run'}} as never)], texts: [{id: 'a.label', kind: 'label', clip: 'a', time: '9:57 am', text: 'old'}]});
  expect(p, get(r, 'a.label')?.time === '9:57 am' && get(r, 'a.label')?.text === 'coffee run', `v1 with texts[]: ${JSON.stringify(get(r, 'a.label'))}`);
  r = normalizeEdit({version: 1, ...base, clips: [clip('a', 3, {caption: 12} as never)], title: 'just words'});
  expect(p, get(r, 'a.caption')?.text === '12' && get(r, 'title')?.text === 'just words' && !('sub' in get(r, 'title')!), `plain v1, odd fields: ${JSON.stringify(r.edit.texts)}`);
  for (const d of [r.edit, mixed({title: 'x'}).edit]) {
    try {
      validate(d);
    } catch (err) {
      p.push(`can't be saved: ${err}`);
    }
    p.push(...stable(d));
  }
  report('synthetic: old fields keep words', p, 'partial, bare-string and number fields merge only their own words; new texts get strings');
}
{
  // Old-style fields that would give two texts one id (two v1 clips sharing an id): the words get the
  // same id fix as texts[].
  const p: string[] = [];
  const r = normalizeEdit({version: 1, ...base, clips: [clip('a', 2, {label: {time: '9:00', text: 'one'}}), clip('a', 2, {label: {time: '10:00', text: 'two'}})]});
  const ids = r.edit.texts.map((x) => x.id);
  expect(p, new Set(ids).size === ids.length && ids.join() === 'a.label,a.label-2', `ids: ${ids}`);
  expect(p, r.warnings.some((w) => w.includes('two texts had the id a.label')), `warnings: ${r.warnings.join('; ')}`);
  report('synthetic: repeated ids from old fields', p, 'two v1 clips with one id: their labels get distinct ids, with a warning');
}
{
  // The warnings the banner and the chat context show.
  const p: string[] = [];
  const doc = normalizeEdit({version: 2, ...base, clips: [clip('a', 2)], texts: [
    {id: 'title', kind: 'title', clip: 'a', text: 'hi'},
    {id: 'end', kind: 'end', clip: 'a', text: 'bye'},
    {id: 'late', kind: 'caption', start: 5, text: 'after the end'},
    {id: 'gone', kind: 'caption', clip: 'zz', text: 'no clip'},
    {id: 'none', kind: 'caption', clip: 'a', dur: 0, text: 'no time'},
  ]}).edit;
  const msgs = checkEdit(doc).map((w) => w.msg);
  const want = [
    'text end: "clip" is ignored on the end card', 'text late starts after the video ends',
    "text gone is stuck to clip zz, which doesn't exist", 'text none never shows (it has no time on screen)',
  ];
  expect(p, isDeepStrictEqual([...msgs].sort(), [...want].sort()), `warnings: ${JSON.stringify(msgs)}`);
  report('synthetic: warnings', p, 'clip on the end card (a title may stick to one), a text after the end, a missing clip, no time on screen');
}
{
  // Where a text sits with an align but no x: on that side of its kind's default box (the title's runs
  // from its left margin to the frame's edge, so right mirrors the margin), never off the frame. An x
  // of its own is kept, and an align that isn't one falls back to the default.
  const p: string[] = [];
  for (const [style, look] of Object.entries(LOOKS)) {
    for (const kind of TEXT_KINDS) {
      const b = defaultPlacement(kind, look);
      const margin = b.x - ANCHOR[b.align] * b.w; // the default box's left edge
      for (const align of ['left', 'center', 'right'] as const) {
        const pl = placementOf({kind, align}, look);
        const left = pl.x - ANCHOR[align] * pl.w;
        const edge = {left, center: pl.x, right: left + pl.w}[align];
        const want = align === b.align ? {left: b.x, center: b.x, right: b.x}[align] : {left: margin, center: 0.5, right: 1 - margin}[align];
        if (pl.align !== align || Math.abs(edge - want) > 1e-9 || left < -1e-9 || left + pl.w > 1 + 1e-9 || pl.y !== b.y || pl.w !== b.w) {
          p.push(`${style} ${kind} align ${align}: x ${pl.x.toFixed(4)}, box ${left.toFixed(4)}..${(left + pl.w).toFixed(4)}, ${align} edge ${edge.toFixed(4)} (want ${want.toFixed(4)})`);
        }
      }
      const own = placementOf({kind, align: 'right', x: 0.3, y: 0.2, w: 0.4}, look);
      const odd = placementOf({kind, align: 'middle' as never}, look);
      if (own.x !== 0.3 || own.y !== 0.2 || own.w !== 0.4 || own.align !== 'right' || odd.align !== b.align || odd.x !== b.x) p.push(`${style} ${kind}: own x ${JSON.stringify(own)}, odd align ${JSON.stringify(odd)}`);
    }
  }
  report('synthetic: placement from align', p, `align without x keeps every kind on its default box's side in ${Object.keys(LOOKS).length} looks; own x and bad aligns`);
}
{
  // Lengths when a text has no dur, and a dur of 0.
  const p: string[] = [];
  const e = normalizeEdit({version: 2, ...base, clips: [clip('a', 3), clip('b', 4)], texts: [
    {id: 'title', kind: 'title', text: 't'},
    {id: 'end', kind: 'end', text: 'e'},
    {id: 'free', kind: 'caption', start: 1.5, text: 'f'},
    {id: 'zero', kind: 'caption', clip: 'b', dur: 0, text: 'z'},
    {id: 'whole', kind: 'caption', clip: 'b', text: 'w'},
    {id: 'open', kind: 'caption', clip: 'b', start: 1, text: 'o'},
    {id: 'b.title', kind: 'title', clip: 'b', start: 0.5, text: 'own'},
    {id: 'b.popup', kind: 'popup', clip: 'b', text: 'p'},
    {id: 'popup', kind: 'popup', start: 1, text: 'free'},
  ]}).edit;
  expect(p, isDeepStrictEqual(win(e, 'title'), {from: 0, len: 60}), `title: ${fmt(win(e, 'title')!)}`);
  expect(p, isDeepStrictEqual(win(e, 'b.title'), {from: 105, len: 60}) && isDeepStrictEqual(win(e, 'b.popup'), {from: 90, len: 60}) && isDeepStrictEqual(win(e, 'popup'), {from: 30, len: 60}), `own lengths: ${fmt(win(e, 'b.title')!)} ${fmt(win(e, 'b.popup')!)} ${fmt(win(e, 'popup')!)}`);
  expect(p, isDeepStrictEqual(win(e, 'end'), {from: 210 - 45, len: 45}), `end: ${fmt(win(e, 'end')!)}`);
  expect(p, isDeepStrictEqual(win(e, 'free'), {from: 45, len: 60}), `free: ${fmt(win(e, 'free')!)}`);
  expect(p, win(e, 'zero') === null, `dur 0: ${fmt(win(e, 'zero')!)}`);
  expect(p, isDeepStrictEqual(win(e, 'whole'), {from: 90, len: 120}) && isDeepStrictEqual(win(e, 'open'), {from: 120, len: 90}), `clip texts: ${fmt(win(e, 'whole')!)} ${fmt(win(e, 'open')!)}`);
  report('synthetic: default lengths', p, 'title 2 s, end card 1.5 s, free text 2 s, dur 0 never shows, clip texts run to the clip end; a title or popup on a clip lasts 2 s');
}
{
  // Keys Studio doesn't know (a note field Claude invents, a future field) survive every edit.
  const p: string[] = [];
  const doc = normalizeEdit({version: 2, ...base, clips: [clip('a', 3)], texts: [{id: 'k', kind: 'caption', clip: 'a', text: 'x', mood: 'happy'}, {id: 'w', kind: 'caption', clip: 'a', start: 1, text: 'y', mood: 'calm'}]}).edit;
  const keeps = (d: EditDoc, what: string) => expect(p, d.texts.filter((t) => t.id.startsWith('k') || t.id.startsWith('w')).every((t) => (t as Record<string, unknown>).mood), `${what} dropped an unknown key: ${JSON.stringify(d.texts)}`);
  keeps(doc, 'normalize');
  keeps(orderEdit(doc), 'orderEdit');
  keeps(patchText(doc, 'k', {y: 0.3}), 'patchText');
  keeps(splitClip(doc, 'a', 45, 'a2', (t) => `${t.id}~2`), 'splitClip');
  keeps(duplicateClip(doc, 'a', 'a2', (t) => `${t.id}~2`), 'duplicateClip');
  keeps(retimeText(doc, 'k', 10, 20), 'retimeText');
  report('synthetic: unknown keys', p, 'kept through normalize, orderEdit, patchText, split, duplicate and retime');
}
{
  // Any texts[] at all: normalizing gives a doc the composition can draw and the server accepts, and a
  // second normalize changes nothing. Random junk, seeded so a failure repeats.
  const p: string[] = [];
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  const junk = () => pick<unknown>([undefined, null, '', 'x', 'endCard', 'Caption', 'label', 'title', 'end', 'bubble', 0, 1, -1, 2.5, NaN, Infinity, '0.5', 'soon', true, false, 'true', [], {}, {text: 'o'}, 'centre', 'right', 'Inter', 'caveat', '#FF0000']);
  const keys = ['id', 'kind', 'clip', 'start', 'dur', 'hidden', 'time', 'text', 'sub', 'x', 'y', 'w', 'align', 'scale', 'font', 'color', 'highlight', 'note'];
  let n = 0;
  for (let i = 0; i < 3000; i++) {
    const texts = Array.from({length: 1 + Math.floor(rnd() * 6)}, () => {
      if (rnd() < 0.05) return junk();
      const t: Record<string, unknown> = {};
      for (const k of keys) if (rnd() < 0.5) t[k] = k === 'clip' && rnd() < 0.7 ? pick(['a', 'b', 'zz']) : k === 'id' && rnd() < 0.6 ? pick(['t1', 't2', 't1']) : junk();
      return t;
    });
    let r: ReturnType<typeof normalizeEdit>;
    try {
      r = normalizeEdit({version: 2, ...base, clips: [clip('a', 2), clip('b', 3)], texts});
    } catch (err) {
      p.push(`normalize threw on ${JSON.stringify(texts)}: ${err}`);
      continue;
    }
    n++;
    const bad = (why: string) => p.length < 8 && p.push(`${why}: ${JSON.stringify(texts)} -> ${JSON.stringify(r.edit.texts)}`);
    try {
      validate(r.edit);
    } catch (err) {
      bad(`not saveable (${err})`);
    }
    const ids = new Set<string>();
    for (const t of r.edit.texts) {
      if (ids.has(t.id)) bad(`repeated id ${t.id}`);
      ids.add(t.id);
      if (!TEXT_KINDS.includes(t.kind)) bad(`kind ${t.kind}`);
      for (const k of ['text', 'time', 'sub', 'clip'] as const) if (t[k] != null && typeof t[k] !== 'string') bad(`${k} is a ${typeof t[k]}`);
      for (const k of ['start', 'dur', 'x', 'y', 'w', 'scale'] as const) if (t[k] != null && !Number.isFinite(t[k])) bad(`${k} is ${t[k]}`);
      if (t.align != null && !['left', 'center', 'right'].includes(t.align)) bad(`align ${t.align}`);
      if (t.hidden != null && typeof t.hidden !== 'boolean') bad('hidden is not a boolean');
      if (t.font != null && typeof t.font !== 'string') bad('font is not a string');
      textWindow(r.edit, t);
    }
    const again = normalizeEdit(JSON.parse(JSON.stringify(r.edit)));
    if (again.warnings.length || !isDeepStrictEqual(again.edit, JSON.parse(JSON.stringify(r.edit)))) bad(`not stable (${again.warnings.join('; ')})`);
    if (p.length >= 8) break;
  }
  report('synthetic: any texts[]', p, `${n} random docs: every text has a kind, string words, finite numbers, a real align and a unique id; each saves and normalizes to itself`);
}

{
  // The lane: a drag asks for a window in frames; the text must land on exactly that window.
  const p: string[] = [];
  const e = opsDoc; // a: 0–59, b: 60–149, c: 150–209 (speed 2), title 0–29, end 180–209
  const exact = (d: EditDoc, id: string, from: number, len: number, what: string) =>
    expect(p, isDeepStrictEqual(win(d, id), {from, len}), `${what}: ${fmt(win(d, id)!)} instead of ${fmt({from, len})}`);
  const get = (d: EditDoc, id: string) => d.texts.find((t) => t.id === id)!;
  // Body drag of a whole-clip caption from b into a: re-anchored, start and dur written.
  let d = retimeText(e, 'b.caption', 20, 90);
  exact(d, 'b.caption', 20, 90, 'b.caption dragged to frame 20');
  expect(p, get(d, 'b.caption').clip === 'a' && get(d, 'b.caption').start === secondsFor(20, 30) && get(d, 'b.caption').dur === 3, `b.caption fields: ${JSON.stringify(get(d, 'b.caption'))}`);
  // Onto the first frame of c (speed 2): no start, the clip is c.
  d = retimeText(e, 'early', 150, 30);
  exact(d, 'early', 150, 30, 'early dragged onto c');
  expect(p, get(d, 'early').clip === 'c' && get(d, 'early').start === undefined, `early fields: ${JSON.stringify(get(d, 'early'))}`);
  // Edges: the left edge keeps the end, the right edge runs past the clip (an overhang).
  const w0 = win(e, 'late')!; // b +2 s for 0.5 s
  d = retimeText(e, 'late', w0.from - 7, w0.len + 7);
  exact(d, 'late', w0.from - 7, w0.len + 7, 'late, left edge 7 frames earlier');
  d = retimeText(e, 'late', w0.from, w0.len + 40);
  exact(d, 'late', w0.from, w0.len + 40, 'late, right edge past the end of b');
  expect(p, get(d, 'late').clip === 'b', 'the right edge re-anchored late');
  const ls = laneSpan(d, get(d, 'late'));
  expect(p, ls.clipEnd === 150 && ls.from + ls.len > 150, `late's overhang: ${JSON.stringify(ls)}`);
  // Title and free texts count from 0:00; the end card only changes length.
  d = retimeText(e, 'title', 12, 40);
  exact(d, 'title', 12, 40, 'title');
  expect(p, get(d, 'title').clip === undefined, 'the title got a clip');
  d = retimeText(e, 'free', 100, 15);
  exact(d, 'free', 100, 15, 'free caption');
  expect(p, get(d, 'free').clip === undefined, 'the free caption got a clip');
  d = retimeText(e, 'end', 0, 45);
  exact(d, 'end', total(e) - 45, 45, 'end card, left edge');
  d = retimeText(e, 'end', 0, 10_000);
  exact(d, 'end', 0, total(e), 'end card longer than the video');
  // A text on a missing clip shows on the lane where it would be, and a drag re-anchors it.
  const m = {...e, texts: [...e.texts, {id: 'ghost', kind: 'caption' as const, clip: 'zz', start: 1, text: 'ghost'}]};
  const g = laneSpan(m, get(m, 'ghost'));
  expect(p, g.missing && g.from === 30 && g.len === 60, `ghost's lane span: ${JSON.stringify(g)}`);
  d = retimeText(m, 'ghost', 70, 10);
  exact(d, 'ghost', 70, 10, 'ghost dragged onto b');
  expect(p, get(d, 'ghost').clip === 'b', 'ghost was not re-anchored');
  // Every clip and every other text stayed put.
  for (const id of e.texts.map((t) => t.id).filter((id) => id !== 'end')) {
    const r = retimeText(e, 'end', 0, 20);
    expect(p, isDeepStrictEqual(win(r, id), win(e, id)), `${id} moved when the end card was retimed`);
  }
  expect(p, isDeepStrictEqual(nonText(retimeText(e, 'b.caption', 20, 90)), nonText(e)), 'a drag changed the clips');
  report('synthetic: lane drags', p, 'body and edge drags land on the exact frames; re-anchor, overhang, title, free, end card');
}
{
  // The lane's rows: no overlaps in a row, as few rows as the busiest moment needs, pinned rows kept.
  const p: string[] = [];
  const items = opsDoc.texts.map((t) => ({id: t.id, ...laneSpan(opsDoc, t)}));
  const rows = laneRows(items);
  const end = (s: {from: number; len: number}) => s.from + Math.max(1, s.len);
  for (const a of items) for (const b of items) if (a.id < b.id && rows.get(a.id) === rows.get(b.id) && a.from < end(b) && b.from < end(a)) p.push(`${a.id} and ${b.id} overlap in row ${rows.get(a.id)}`);
  let depth = 0;
  for (const a of items) depth = Math.max(depth, items.filter((b) => b.from <= a.from && a.from < end(b)).length);
  const used = Math.max(...rows.values()) + 1;
  expect(p, used === depth, `${used} rows for a busiest moment of ${depth}`);
  const pinned = new Map([...rows].map(([id, r]) => [id, r]));
  const moved = items.map((s) => (s.id === 'early' ? {...s, from: s.from + 30} : s));
  const again = laneRows(moved, pinned);
  expect(p, [...rows].every(([id, r]) => again.get(id) === r), 'a pinned row changed during a drag');
  report('synthetic: lane rows', p, `${items.length} texts in ${used} rows, none overlapping; pinned rows hold during a drag`);
}

{
  // Odd ids and names a hand-written doc may hold.
  const p: string[] = [];
  const num = normalizeEdit(synthetic['numeric clip ids']);
  expect(p, num.warnings.length === 0, `numeric clip ids: warnings ${num.warnings.join('; ')}`);
  // Numbered clips read as strings (as the types say), with the texts on them: clip 0 is a clip.
  expect(p, num.edit.clips.every((c) => typeof c.id === 'string') && num.edit.texts.filter((t) => t.kind !== 'title').every((t) => typeof t.clip === 'string'), `numeric clip ids: clips ${JSON.stringify(num.edit.clips.map((c) => c.id))}, texts on ${JSON.stringify(num.edit.texts.map((t) => t.clip))}`);
  try {
    validate(num.edit);
  } catch (e) {
    p.push(`numeric clip ids: the editor can't save the doc: ${(e as Error).message}`);
  }
  // A v2 doc numbering its clips from 0: a caption on clip 0 covers clip 0 (3 s, not a free text's
  // 2 s), goes when it is deleted, and the editor's ops stick texts to it.
  const v2numN = normalizeEdit({version: 2, ...base, clips: [clip(0 as unknown as string, 3), clip(1 as unknown as string, 3)], texts: [{id: 'z', kind: 'caption', clip: 0, text: 'on clip zero'}, {id: 'f', kind: 'caption', start: 1, dur: 1, text: 'free'}]});
  const v2num = v2numN.edit;
  const zero = v2num.clips[0].id;
  expect(p, v2numN.warnings.length === 0, `a v2 doc numbering its clips, with a text on clip 0: warnings ${v2numN.warnings.join('; ')}`);
  expect(p, isDeepStrictEqual(textWindow(v2num, v2num.texts[0]), {from: 0, len: 90}), `a caption on clip 0 shows on frames ${fmt(textWindow(v2num, v2num.texts[0]))}, not 0+90`);
  expect(p, !deleteClip(v2num, zero).texts.some((t) => t.id === 'z'), 'deleting clip 0 left its caption behind');
  const stuck = anchorText(v2num, 'f', zero).texts.find((t) => t.id === 'f')!;
  expect(p, stuck.clip === zero && isDeepStrictEqual(textWindow(v2num, stuck), {from: 30, len: 30}), `sticking a text to clip 0: ${JSON.stringify(stuck)}`);
  const added = addText(v2num, 'caption', 'n', {clip: zero}).texts.find((t) => t.id === 'n')!;
  expect(p, added.clip === zero, `"+ caption" on clip 0: ${JSON.stringify(added)}`);
  // The server saves a clip id only as a string (what normalizeEdit gives): "0" saves, 3 and "" don't.
  const saves = (id: unknown) => {
    try {
      validate({...v2num, clips: [{...v2num.clips[0], id: id as string}]});
      return true;
    } catch {
      return false;
    }
  };
  expect(p, saves('0') && !saves(3) && !saves(''), `saving a clip id: "0" ${saves('0')}, 3 ${saves(3)}, "" ${saves('')}`);
  // describeV1 (the reasons in the migration table) reads a numbered clip id as its string. (The table
  // itself names clips by place: migrate-texts.ts.)
  const numV1 = synthetic['numeric clip ids'];
  const strV1 = {...numV1, clips: numV1.clips.map((c) => ({...c, id: String(c.id)}))};
  const reasons = (d: EditDocV1) => v1Texts(d).map((t) => `${t.id}: ${describeV1(t, d)}`).join(' | ');
  expect(p, reasons(numV1) === reasons(strV1), `describeV1's reasons for numbered clips: ${reasons(numV1)}; with string ids: ${reasons(strV1)}`);
  const odd = normalizeEdit({version: 2, ...base, clips: [clip('a', 3)], texts: [{id: 't', kind: 'caption', clip: 5, text: 'x'}]});
  expect(p, odd.edit.texts[0].clip === '5' && odd.warnings.length === 1, `a number matching no clip: ${JSON.stringify(odd.edit.texts[0])} ${odd.warnings.join('; ')}`);
  // ...also when the doc numbers its clips: only a number that names a clip is read as that clip.
  const oddNum = normalizeEdit({version: 2, ...base, clips: [clip(0 as unknown as string, 3)], texts: [{id: 't', kind: 'caption', clip: 5, text: 'x'}]});
  expect(p, oddNum.edit.texts[0].clip === '5' && oddNum.warnings.length === 1, `a number matching no clip, beside numbered clips: ${JSON.stringify(oddNum.edit.texts[0])} ${oddNum.warnings.join('; ')}`);
  const neg = normalizeEdit(synthetic['negative card lengths']);
  expect(p, neg.warnings.length === 2 && neg.warnings.every((w) => w.includes('negative length')), `negative card lengths: ${neg.warnings.join('; ')}`);
  const noId = normalizeEdit({version: 1, ...base, clips: [clip('a', 3), {src: 'raw/a.mp4', in: 0, out: 3, caption: 'no id here'} as unknown as ClipV1]});
  expect(p, noId.warnings.some((w) => w.includes('clip 2 has no id')), `a clip with no id: ${noId.warnings.join('; ')}`);
  // Names of built-in object properties are no kind, look, font or align: nothing may throw.
  for (const name of ['constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty']) {
    const n = normalizeEdit({version: 2, ...base, style: name, clips: [clip('a', 3)], texts: [{id: 't', kind: name, clip: 'a', text: 'x', font: name}]});
    expect(p, TEXT_KINDS.includes(n.edit.texts[0].kind), `kind "${name}" became ${String(n.edit.texts[0].kind)}`);
    expect(p, lookFor(name as StyleName) === LOOKS.clean, `style "${name}" is not the default look`);
    try {
      expect(p, withFont({fontWeight: 700}, name as FontName).fontFamily === undefined, `font "${name}" changed the family`);
      const pl = placementOf({kind: 'caption', align: name as TextAlign}, LOOKS.clean);
      expect(p, Number.isFinite(pl.x) && pl.align === 'center', `align "${name}": ${JSON.stringify(pl)}`);
    } catch (e) {
      p.push(`"${name}" threw: ${e}`);
    }
  }
  report('synthetic: odd ids and names', p, 'numbered clip ids read as strings and matched (the server saves only strings; describeV1 reads them); a stray number becomes a string; negative cards hidden; an id-less clip warned; built-in names are no kind, look, font or align');
}

{
  // A numbered clip beside a clip whose id is that number's string (or true beside "true"): two clips
  // stay two clips. The number gets the next free id, with a warning; each caption stays on its own
  // clip (v1 drew each clip's words on that clip), and split, delete and save act on one clip.
  // Compared by words: text ids made from clip ids differ from v1Texts' here.
  const p: string[] = [];
  const at = (e: EditDoc, words: string) => {
    const t = e.texts.find((x) => x.text === words);
    return t ? textWindow(e, t) : null;
  };
  for (const [first, second] of [[1, '1'], [0, '0'], [true, 'true']] as [unknown, string][]) {
    const pair = `${JSON.stringify(first)} beside ${JSON.stringify(second)}`;
    const a = clip(first as string, 2);
    const b = clip(second, 3, {src: 'raw/b.mp4'});
    const docs: [string, unknown][] = [
      ['v2', {version: 2, ...base, clips: [a, b], texts: [{id: 'one', kind: 'caption', clip: first, text: 'on the first'}, {id: 'two', kind: 'caption', clip: second, text: 'on the second'}]}],
      ['v1', {version: 1, ...base, clips: [{...a, caption: 'on the first'}, {...b, caption: 'on the second'}]}],
    ];
    for (const [v, doc] of docs) {
      const what = `${v} ${pair}`;
      const n = normalizeEdit(doc as EditDocV1);
      const e = n.edit;
      const ids = e.clips.map((c) => c.id);
      expect(p, new Set(ids).size === 2 && ids.every((id) => typeof id === 'string') && n.warnings.length === 1, `${what}: clip ids ${JSON.stringify(ids)}, warnings ${JSON.stringify(n.warnings)}`);
      expect(p, isDeepStrictEqual(at(e, 'on the first'), {from: 0, len: 60}) && isDeepStrictEqual(at(e, 'on the second'), {from: 60, len: 90}), `${what}: the captions show on frames ${fmt(at(e, 'on the first'))} and ${fmt(at(e, 'on the second'))}, not 0–59 and 60–149`);
      const again = normalizeEdit(e);
      expect(p, isDeepStrictEqual(again.edit, e) && again.warnings.length === 0, `${what}: normalizing again changed the doc or warned (${again.warnings.join('; ')})`);
      // check-texts' own comparison with v1 (what the cut-over runs) passes a right migration.
      if (v === 'v1') for (const q of compareWithV1(doc as EditDocV1, e)) p.push(`${what}: the comparison with v1 says ${q}`);
      const cut = splitClip(e, ids[1], 45, 'cut', (t) => `${t.id}~2`);
      const pieces = cut.clips.map((c) => `${c.src} ${c.in}-${c.out}`);
      expect(p, isDeepStrictEqual(pieces, ['raw/a.mp4 0-2', 'raw/b.mp4 0-1.5', 'raw/b.mp4 1.5-3']), `${what}: splitting the second clip 45 frames in gave ${JSON.stringify(pieces)}`);
      const gone = deleteClip(e, ids[1]);
      expect(p, isDeepStrictEqual(gone.clips.map((c) => c.src), ['raw/a.mp4']) && isDeepStrictEqual(gone.texts.map((t) => t.text), ['on the first']), `${what}: deleting the second clip left clips ${JSON.stringify(gone.clips.map((c) => c.src))} and texts ${JSON.stringify(gone.texts.map((t) => t.text))}`);
      try {
        validate(e);
      } catch (err) {
        p.push(`${what}: the doc can't be saved: ${(err as Error).message}`);
      }
    }
  }
  // A clip id of true with no "true" beside it becomes "true", with the text on it, and saves.
  const yes = normalizeEdit({version: 2, ...base, clips: [clip('a', 2), clip(true as unknown as string, 3)], texts: [{id: 't', kind: 'caption', clip: true, text: 'on true'}]});
  expect(p, yes.edit.clips[1].id === 'true' && yes.warnings.length === 0 && isDeepStrictEqual(at(yes.edit, 'on true'), {from: 60, len: 90}), `a clip id of true: ${JSON.stringify(yes.edit.clips.map((c) => c.id))}, frames ${fmt(at(yes.edit, 'on true'))}, warnings ${yes.warnings.join('; ')}`);
  try {
    validate(yes.edit);
  } catch (err) {
    p.push(`a clip id of true: the doc can't be saved: ${(err as Error).message}`);
  }
  // A new name is never one a text already points at: beside 1 and "1", a text on the missing clip "1-2"
  // stays on a missing clip (shown nowhere, warned about), and the number becomes "1-3".
  const lost = normalizeEdit({version: 2, ...base, clips: [clip(1 as unknown as string, 2), clip('1', 3)], texts: [{id: 'lost', kind: 'caption', clip: '1-2', text: 'on a missing clip'}, {id: 'mine', kind: 'caption', clip: 1, text: 'on the number'}]});
  const lostIds = lost.edit.clips.map((c) => c.id);
  expect(p, !lostIds.includes('1-2') && at(lost.edit, 'on a missing clip') === null && isDeepStrictEqual(at(lost.edit, 'on the number'), {from: 0, len: 60}), `a text on the missing clip "1-2", beside clips 1 and "1": clip ids ${JSON.stringify(lostIds)}, the text shows on ${fmt(at(lost.edit, 'on a missing clip'))}`);
  // ...nor one another clip has: beside 1, "1" and "1-2", the number becomes "1-3".
  const three = normalizeEdit({version: 2, ...base, clips: [clip(1 as unknown as string, 2), clip('1', 3, {src: 'raw/b.mp4'}), clip('1-2', 4, {src: 'raw/c.mp4'})], texts: [{id: 'mine', kind: 'caption', clip: 1, text: 'on the number'}]});
  const threeIds = three.edit.clips.map((c) => c.id);
  expect(p, new Set(threeIds).size === 3 && isDeepStrictEqual(at(three.edit, 'on the number'), {from: 0, len: 60}), `clips 1, "1" and "1-2": clip ids ${JSON.stringify(threeIds)}, the number's caption shows on ${fmt(at(three.edit, 'on the number'))}`);
  report('synthetic: colliding clip ids', p, '1 beside "1", 0 beside "0", true beside "true" (v1 and v2): two clips, one warning, each caption on its own clip, and the comparison with v1 passes; split, delete and save touch one clip; true alone reads as "true"; a new name is never one a text points at or another clip has');
}

{
  // A doc written by hand without a frame rate, or with 0, a string or a fraction for one: the Player
  // and the renderer take only a positive fps and a positive whole width and height (anything else
  // leaves the editor blank), and an fps of 0 hangs the timeline's ruler. A number in a string reads
  // as that number; anything else gets 30 fps, 1080 × 1920, with a warning. A sound doc is untouched.
  const p: string[] = [];
  const want = {fps: 30, width: 1080, height: 1920};
  const cases: [string, Record<string, unknown>, Partial<typeof want>, string[]][] = [
    ['no fps', {fps: undefined}, {}, ['fps was missing; used 30']],
    ['fps 0', {fps: 0}, {}, ['fps was 0; used 30']],
    ['fps null', {fps: null}, {}, ['fps was null; used 30']],
    ['fps -25', {fps: -25}, {}, ['fps was -25; used 30']],
    ['fps "24"', {fps: '24'}, {fps: 24}, ['fps was "24"; read as 24']],
    ['fps "fast"', {fps: 'fast'}, {}, ['fps was "fast"; used 30']],
    ['width 0, height "1350"', {width: 0, height: '1350'}, {height: 1350}, ['width was 0; used 1080', 'height was "1350"; read as 1350']],
    ['width 1080.5, no height', {width: 1080.5, height: undefined}, {}, ['width was 1080.5; used 1080', 'height was missing; used 1920']],
    ['fps 29.97 (sound)', {fps: 29.97}, {fps: 29.97}, []],
  ];
  for (const [what, over, got, warns] of cases) {
    const doc = {version: 2, ...base, ...over, clips: [clip('a', 2)], texts: [{id: 't', kind: 'caption', clip: 'a', text: 'x'}]};
    const n = normalizeEdit(doc);
    const e = n.edit;
    const w = {...want, ...got};
    expect(p, e.fps === w.fps && e.width === w.width && e.height === w.height, `${what}: fps ${JSON.stringify(e.fps)}, width ${JSON.stringify(e.width)}, height ${JSON.stringify(e.height)}`);
    expect(p, isDeepStrictEqual(n.warnings, warns), `${what}: warnings ${JSON.stringify(n.warnings)}`);
    if (!warns.length) expect(p, e === (doc as unknown), `${what}: a sound doc came back as a new object`);
    const again = normalizeEdit(e);
    expect(p, again.edit === e && again.warnings.length === 0, `${what}: normalizing again changed it (${again.warnings.join('; ')})`);
    expect(p, isDeepStrictEqual(textWindow(e, e.texts[0]), {from: 0, len: Math.round(2 * w.fps)}), `${what}: the caption shows on ${fmt(textWindow(e, e.texts[0]))}`);
    try {
      validate(e);
    } catch (err) {
      p.push(`${what}: the doc can't be saved: ${(err as Error).message}`);
    }
  }
  // A v1 doc without fps: its title and captions are timed at 30 fps.
  const v1 = normalizeEdit({version: 1, width: 1080, height: 1920, title: {text: 'hi', seconds: 1}, clips: [{...clip('a', 2), caption: 'one'}]});
  const cap = v1.edit.texts.find((t) => t.id === 'a.caption')!;
  const title = v1.edit.texts.find((t) => t.id === 'title')!;
  expect(p, v1.edit.fps === 30 && isDeepStrictEqual(textWindow(v1.edit, title), {from: 0, len: 30}) && isDeepStrictEqual(textWindow(v1.edit, cap), {from: 30, len: 30}), `a v1 doc without fps: fps ${v1.edit.fps}, title on ${fmt(textWindow(v1.edit, title))}, caption on ${fmt(textWindow(v1.edit, cap))}`);
  report('synthetic: frame rate and size', p, 'no, zero, null, negative or wordy fps → 30; "24" → 24; width 0 or 1080.5 → 1080; no height → 1920; each with a warning; 29.97 untouched (same object); a v1 doc without fps times its texts at 30');
}
{
  // Clip numbers a hand-written doc gets wrong. Each one used to blank the editor (the Timeline calls
  // toFixed on in/out; a null clip broke totalFrames) or left timed blur boxes off (a string in made the
  // clip's time a string). Now: a number written as a string reads as that number; a missing, null or
  // negative in reads as 0; an out that is missing or not a number becomes in + 2 s, and a number not
  // after in gives one frame (at the clip's speed), as in v1; a clip that isn't an object is left out; a speed that is 0, negative or not a number is left out
  // (normal speed). Each with a warning; the doc then saves, and a clean doc stays the same object.
  const p: string[] = [];
  const raw = {version: 2, ...base, texts: [{id: 'a.caption', kind: 'caption', clip: 'a', text: 'on a'}], clips: [
    {id: 'a', src: 'raw/a.mp4', in: '1.5', out: '3', blur: [{x: 0, y: 0, w: 0.5, h: 0.5, from: 2}]},
    null,
    {id: 'b', src: 'raw/a.mp4', in: null, out: 2},
    {id: 'c', src: 'raw/a.mp4', out: 2},
    {id: 'd', src: 'raw/a.mp4', in: 1, out: null},
    {id: 'e', src: 'raw/a.mp4', in: 1, out: 'soon'},
    {id: 'f', src: 'raw/a.mp4', in: 0, out: 2, speed: '1.5'},
    {id: 'g', src: 'raw/a.mp4', in: 0, out: 2, speed: 0},
    {id: 'h', src: 'raw/a.mp4', in: 0, out: 2, speed: -1},
    {id: 'i', src: 'raw/a.mp4', in: 0, out: 2, speed: 'fast'},
    {id: 'j', src: 'raw/a.mp4', in: -1, out: 2},
    {id: 'k', src: 'raw/a.mp4', in: 3, out: 1},
    {id: 'm', src: 'raw/a.mp4', in: 2, out: '2', speed: 2},
    'not a clip',
    {id: 'l', src: 'raw/a.mp4', in: ' 0.25 ', out: '1e0', speed: null},
  ]};
  let n: ReturnType<typeof normalizeEdit> | null = null;
  try {
    n = normalizeEdit(raw);
  } catch (err) {
    p.push(`normalizeEdit threw: ${err}`);
  }
  if (n) {
    const {edit, warnings} = n;
    const got = Object.fromEntries(edit.clips.map((c, i) => [c && typeof c === 'object' ? c.id : `#${i}`, c && typeof c === 'object' ? {in: c.in, out: c.out, ...('speed' in c ? {speed: c.speed} : {})} : c]));
    const want = {
      a: {in: 1.5, out: 3}, b: {in: 0, out: 2}, c: {in: 0, out: 2}, d: {in: 1, out: 3}, e: {in: 1, out: 3},
      f: {in: 0, out: 2, speed: 1.5}, g: {in: 0, out: 2}, h: {in: 0, out: 2}, i: {in: 0, out: 2}, j: {in: 0, out: 2}, k: {in: 3, out: 3.03}, m: {in: 2, out: 2.07, speed: 2}, l: {in: 0.25, out: 1},
    };
    expect(p, isDeepStrictEqual(got, want), `clips: ${JSON.stringify(got)}`);
    expect(p, edit.clips.length === 13 && edit.clips.every((c) => c && typeof c === 'object' && typeof c.in === 'number' && typeof c.out === 'number' && c.out > c.in && c.in >= 0), 'a clip without good numbers survived');
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm']) expect(p, warnings.some((w) => w.startsWith(`clip ${id}:`)), `no warning for clip ${id}: ${warnings.join(' | ')}`);
    // An out that is a number but not after in: one frame, as version 1 drew it (at the clip's speed).
    const k = edit.clips.find((c) => c?.id === 'k');
    const m = edit.clips.find((c) => c?.id === 'm');
    expect(p, !!k && !!m && clipFrames(k, 30) === 1 && clipFrames(m, 30) === 1 && warnings.some((w) => w.startsWith('clip k:') && w.includes('one frame')), `one-frame clips: k ${k && clipFrames(k, 30)}, m ${m && clipFrames(m, 30)} frames; ${warnings.filter((w) => w.startsWith('clip k:'))}`);
    expect(p, warnings.filter((w) => /^clips\[\d+\]/.test(w)).length === 2, `the two non-clips: ${warnings.join(' | ')}`);
    const a = edit.clips.find((c) => c?.id === 'a');
    expect(p, !!a && isDeepStrictEqual(a.blur, (raw.clips[0] as {blur: unknown}).blur) && a.src === 'raw/a.mp4', 'other clip fields changed');
    // The timed blur box on a (from 2 s of source) turns on 15 frames in, as with numbers.
    if (a?.blur) {
      const t = (f: number) => a.in + (f / 30) * clipSpeed(a);
      expect(p, !boxOn(a.blur[0], t(14)) && boxOn(a.blur[0], t(15)), `the timed blur box on a: t(15) = ${JSON.stringify(t(15))}`);
    }
    if (!p.length) {
      expect(p, isDeepStrictEqual(normalizeEdit(edit).edit, edit) && normalizeEdit(edit).warnings.length === 0, `not stable: ${normalizeEdit(edit).warnings}`);
      try {
        validate(edit);
      } catch (err) {
        p.push(`the fixed doc doesn't save: ${err}`);
      }
      expect(p, Number.isFinite(totalFrames(edit)), 'total frames');
    }
  }
  // A version 1 doc gets the same fixes, and its words still time against the fixed clips.
  const v1 = {version: 1, ...base, title: {text: 't', seconds: 1}, clips: [{id: 'a', src: 'raw/a.mp4', in: '0.5', out: '2.5', caption: 'c'}, null, {id: 'b', src: 'raw/a.mp4', in: 0, out: null, label: {time: '1', text: 'b'}}]};
  try {
    const n1 = normalizeEdit(v1);
    expect(p, isDeepStrictEqual(n1.edit.clips.map((c) => [c?.id, c?.in, c?.out]), [['a', 0.5, 2.5], ['b', 0, 2]]), `v1 clips: ${JSON.stringify(n1.edit.clips)}`);
    expect(p, isDeepStrictEqual(win(n1.edit, 'a.caption'), {from: 30, len: 30}) && isDeepStrictEqual(win(n1.edit, 'b.label'), {from: 60, len: 60}), `v1 words: ${fmt(win(n1.edit, 'a.caption')!)} ${fmt(win(n1.edit, 'b.label')!)}`);
  } catch (err) {
    p.push(`v1: normalizeEdit threw: ${err}`);
  }
  // Version 1 drew a clip whose out (a number) isn't after its in as one frame: so does version 2, and
  // the words after it keep their frames.
  const oneFrame = {version: 1, ...base, title: {text: 't', seconds: 0.5}, clips: [clip('a', 1, {caption: 'a'}), {id: 'b', src: 'raw/a.mp4', in: 2, out: 2, caption: 'one'}, {id: 'c', src: 'raw/a.mp4', in: 1, out: 0.5, speed: 2, label: {time: '1', text: 'c'}}, clip('d', 1, {caption: 'd'})]} as EditDocV1;
  try {
    const n2 = normalizeEdit(oneFrame).edit;
    const v1w = Object.fromEntries(v1Texts(oneFrame).map((r) => [r.id, r.len > 0 ? {from: r.from, len: r.len} : null]));
    const v2w = Object.fromEntries(n2.texts.map((t) => [t.id, textWindow(n2, t)]));
    expect(p, isDeepStrictEqual(v1w, v2w) && n2.clips.map((c) => clipFrames(c, 30)).join() === '30,1,1,30', `one-frame clips in v1: ${JSON.stringify(v2w)} vs v1 ${JSON.stringify(v1w)}; frames ${n2.clips.map((c) => clipFrames(c, 30))}`);
  } catch (err) {
    p.push(`one-frame clips: normalizeEdit threw: ${err}`);
  }
  // A doc with good numbers is returned as is.
  const clean = normalizeEdit({version: 2, ...base, texts: [], clips: [clip('a', 2, {speed: 2}), clip('b', 1.5, {in: 0.25})]}).edit;
  expect(p, normalizeEdit(clean).edit === clean, 'a clean doc was copied');
  report('synthetic: clip numbers', p, 'string, null, missing and negative in/out, null and string clips, string, 0, negative and wordy speeds: read as numbers or defaults, each with a warning; an out not after in is one frame, as in v1; the doc saves; v1 the same; a clean doc untouched');
}

{
  // Held needs the same look as well as the same words: each caption here differs from the one before
  // in one look field only, so each pops as new; the last repeats the one before exactly and is held.
  const p: string[] = [];
  const look: Partial<TextItem>[] = [{}, {x: 0.4}, {y: 0.3}, {w: 0.5}, {align: 'left'}, {scale: 1.2}, {font: 'Inter'}, {color: '#FFE14D'}, {highlight: '#00FF88'}, {}];
  let acc: Partial<TextItem> = {};
  const ids = 'abcdefghij'.split('');
  const texts = ids.map((id, i) => {
    acc = {...acc, ...look[i]};
    return {id: `${id}.caption`, kind: 'caption', clip: id, text: 'lunch', ...acc};
  });
  const e = normalizeEdit({version: 2, ...base, clips: ids.map((id) => clip(id, 1)), texts}).edit;
  const held = [...heldTexts(e)].sort().join();
  expect(p, held === 'j.caption', `held: ${held || 'none'}`);
  // A label made bigger on the next clip rises again; repeated at that size, it's held.
  const labels = normalizeEdit({version: 2, ...base, clips: [clip('a', 1), clip('b', 1), clip('c', 1)], texts: [
    {id: 'a.label', kind: 'label', clip: 'a', time: '12:30', text: 'lunch'},
    {id: 'b.label', kind: 'label', clip: 'b', time: '12:30', text: 'lunch', scale: 1.2},
    {id: 'c.label', kind: 'label', clip: 'c', time: '12:30', text: 'lunch', scale: 1.2},
  ]}).edit;
  expect(p, [...heldTexts(labels)].join() === 'c.label', `held labels: ${[...heldTexts(labels)].join() || 'none'}`);
  report('synthetic: held needs the same look', p, 'a repeat with any look field changed (place, width, align, size, font, colour, highlight) pops or rises as new; an exact repeat is held');
}
{
  // A style that isn't one of the looks drew the clean look, and the project list showed it as a React
  // child (an object there blanked the page): it is left out, with a warning. A look's name stays.
  const p: string[] = [];
  for (const style of [{name: 'bold'}, 'Bold', 'fancy', 7, null]) {
    for (const version of [1, 2]) {
      const n = normalizeEdit({version, ...base, style, clips: [clip('a', 1, version === 1 ? {caption: 'c'} : {})], texts: version === 2 ? [] : undefined});
      expect(p, !('style' in n.edit) && n.warnings.some((w) => w.startsWith('style was')), `v${version} style ${JSON.stringify(style)}: kept as ${JSON.stringify(n.edit.style)}; warnings ${n.warnings.join('; ')}`);
    }
  }
  const fine = normalizeEdit({version: 2, ...base, style: 'serif', clips: [clip('a', 1)], texts: []});
  expect(p, fine.edit.style === 'serif' && fine.warnings.length === 0, `style "serif": ${JSON.stringify(fine.edit.style)} ${fine.warnings}`);
  report('synthetic: style', p, 'an object, a wrong name, a number or null is left out with a warning (v1 and v2); a look name stays');
}
{
  // The server refuses a clip that still holds words the old way, popups and clip titles included.
  const p: string[] = [];
  const good = normalizeEdit({version: 2, ...base, clips: [clip('a', 1)], texts: []}).edit;
  for (const k of ['label', 'caption', 'bubble', 'popup', 'title']) {
    let msg = '';
    try {
      validate({...good, clips: [{...good.clips[0], [k]: k === 'caption' || k === 'bubble' ? 'x' : {text: 'x'}}]});
    } catch (err) {
      msg = String(err);
    }
    expect(p, msg.includes('old-style words'), `a clip with "${k}" saved (${msg || 'no error'})`);
  }
  report('synthetic: no old-style words saved', p, 'a clip with label, caption, bubble, popup or title is refused');
}
{
  // A popup or clip title written as plain words (not an object) drew nothing in v1: still nothing, but
  // with a warning that names the words, so they don't leave the doc unseen.
  const p: string[] = [];
  const v1 = normalizeEdit({version: 1, ...base, clips: [clip('a', 2, {popup: 'concert tonight' as never, title: 'act two' as never, caption: 'c'})]});
  expect(p, !v1.edit.texts.some((t) => t.kind === 'popup' || t.kind === 'title'), `v1 texts: ${JSON.stringify(v1.edit.texts)}`);
  expect(p, v1.warnings.some((w) => w.includes('popup') && w.includes('concert tonight')) && v1.warnings.some((w) => w.includes('title') && w.includes('act two')), `v1 warnings: ${v1.warnings.join('; ')}`);
  const v2 = normalizeEdit({version: 2, ...base, clips: [clip('a', 2, {popup: 'concert tonight' as never})], texts: []});
  expect(p, v2.warnings.some((w) => w.includes('popup') && w.includes('concert tonight')) && !('popup' in v2.edit.clips[0]), `v2 warnings: ${v2.warnings.join('; ')}`);
  const v2t = normalizeEdit({version: 2, ...base, clips: [clip('a', 2, {title: 'act two' as never})], texts: []});
  expect(p, v2t.warnings.some((w) => w.includes('title') && w.includes('act two')) && !('title' in v2t.edit.clips[0]) && !v2t.edit.texts.some((t) => t.kind === 'title'), `v2 title: ${JSON.stringify(v2t.edit.texts)}; warnings: ${v2t.warnings.join('; ')}`);
  report('synthetic: popup or title as plain words', p, 'left out as v1 drew nothing, with a warning naming the words (v1, and a stray popup or title in v2)');
}
{
  // A title or end card written the old way into a version 2 doc, with a negative length: hidden (a
  // length of 0), as version 1 drew it, with a warning. Without a number it gets the default.
  const p: string[] = [];
  const neg = normalizeEdit({version: 2, ...base, clips: [clip('a', 3)], texts: [], title: {text: 'x', seconds: -1}, endCard: {text: 'bye', seconds: '-2'}} as never);
  const get = (id: string) => neg.edit.texts.find((t) => t.id === id);
  expect(p, get('title')?.dur === 0 && get('end')?.dur === 0, `stray cards of negative length: ${JSON.stringify(neg.edit.texts)}`);
  expect(p, neg.warnings.filter((w) => w.includes('negative length')).length === 2, `warnings: ${neg.warnings.join('; ')}`);
  const none = normalizeEdit({version: 2, ...base, clips: [clip('a', 3)], texts: [], endCard: {text: 'bye'}} as never);
  expect(p, none.edit.texts.find((t) => t.id === 'end')?.dur === 1.5 && none.warnings.some((w) => w.includes('default')), `stray end card without a length: ${JSON.stringify(none.edit.texts)}; ${none.warnings.join('; ')}`);
  report('synthetic: stray cards of negative length', p, 'a title or end card of negative length in a version 2 doc is hidden with a warning; without a length it gets the default');
}
{
  // Names (the lane, the lists, Claude's context, and what typing deletes): a popup is named by its
  // message, or else by its title bar and button as they show (their default words when unset), so a
  // popup is never "(empty)"; a message of only spaces counts as none.
  const p: string[] = [];
  const pop = (extra: object) => ({id: 'p', kind: 'popup', text: '', ...extra}) as TextItem;
  const cases: [TextItem, string][] = [
    [pop({}), 'A friendly reminder / Thanks!'],
    [pop({text: ' \n', bar: 'Alert'}), 'Alert / Thanks!'],
    [pop({text: '', bar: 'Alert', button: 'OK'}), 'Alert / OK'],
    [pop({text: 'free *pizza*'}), 'free *pizza*'],
    [{id: 'c', kind: 'caption', text: ' '} as TextItem, '(empty)'],
    [{id: 'l', kind: 'label', time: '9:00', text: ''} as TextItem, '9:00'],
  ];
  for (const [t, want] of cases) expect(p, textName(t) === want, `${JSON.stringify(t)} is named ${JSON.stringify(textName(t))}, not ${JSON.stringify(want)}`);
  report('synthetic: names', p, 'a popup without a message is named by its bar and button (defaults when unset), never "(empty)"; other kinds as before');
}

console.log(`check-texts: ${failed ? 'FAILED' : 'passed'}, ${passed}/${passed + failed} checks ok`);
process.exit(failed ? 1 : 0);
