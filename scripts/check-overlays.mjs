// The cards and pictures that go on top of the video. Every one, at rest and on its way in, turned, see-through, behind the
// person and across a transition, looks the same in the editor's preview and in the export, and a blur box still hides what
// is under it. A phone's formats come in upright and without what the camera wrote in them. A picture that is gone stops an
// export with a message. One from Wikimedia Commons brings its credit, and one from Codex is found where Codex keeps it (both
// are played here). And they are added, typed on, turned and sized in the editor.
// STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-overlays.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {matteName} from '../server/mattes.ts';
import {makePicture} from '../server/pictureMaker.ts';
import {takePicture} from '../server/pictureSearch.ts';
import {matteKey} from '../shared/backdrop.ts';
import {CARDS} from '../shared/cards.ts';
import {clipSpans} from '../shared/texts.ts';
import {CARD_NAMES, PICTURE_EDGES} from '../shared/types.ts';
import {base, inEditor, makeProject, previewLikeExport, together, withRenderer} from './editor-page.mjs';
import {readRgb, sharpest} from './img.mjs';

const [W, H] = [540, 960]; // the recordings' size, and the one pictures are measured at
const FRAME = {width: 1080, height: 1920};
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args]);
const encode = (file, picture) => ffmpeg('-f', 'lavfi', '-i', `color=c=black:size=${W}x${H}:rate=30`, '-vf', picture, '-t', '2', '-c:v', 'libx264', '-crf', '8', '-pix_fmt', 'yuv420p',
  '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', file);
const inside = `clip((1-hypot((X-${W / 2})/${W * 0.22},(Y-${H * 0.56})/${H * 0.36}))*24+0.5,0,1)`; // the person: 1 on them
const BOX = {x: 0.35, y: 0.5, w: 0.45, h: 0.2}; // over the secret, half of it on the person

async function footage({project, folder}) {
  encode(path.join(folder, 'raw/room.mp4'), `geq=lum='70+90*Y/${H}':cb='110+40*X/${W}':cr=128`);
  const secret = `between(X,${W * BOX.x + 6},${W * (BOX.x + BOX.w) - 7})*between(Y,${H * BOX.y + 6},${H * (BOX.y + BOX.h) - 7})`;
  encode(path.join(folder, 'raw/person.mp4'), `geq=lum='if(${secret},40+170*mod(floor(X/10)+floor(Y/10),2),if(gt(${inside},0.5),170,90))':cb=128:cr='if(gt(${inside},0.5),150,115)'`);
  fs.mkdirSync(path.join(folder, 'mattes'));
  const {stem} = await matteName(project, 'raw/person.mp4', 'raw/person.mp4');
  encode(path.join(folder, 'mattes', stem + '.mp4'), `geq=lum='16+219*${inside}':cb=128:cr=128`);
}

// Pictures as they come: the quarter at the top left is red, the rest is blue, 300 px wide and 200 high.
const quarters = "geq=r='if(lt(X,150)*lt(Y,100),220,30)':g=40:b='if(lt(X,150)*lt(Y,100),30,220)'";
const draw = (file, look = quarters) => ffmpeg('-f', 'lavfi', '-i', 'color=c=black:size=300x200', '-vf', 'format=rgb24,' + look, '-frames:v', '1', '-y', file);
// A photo as a phone writes it: on its side with a note of how to turn it, and the camera's name.
function sideways(from, to) {
  const jpeg = fs.readFileSync(from);
  const tiff = Buffer.alloc(8 + 2 + 24 + 4 + 12);
  tiff.write('II*\0', 'latin1');
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(2, 8);
  [[0x010f, 2, 11, 38], [0x0112, 3, 1, 6]].forEach(([tag, type, count, value], i) => {
    tiff.writeUInt16LE(tag, 10 + i * 12);
    tiff.writeUInt16LE(type, 12 + i * 12);
    tiff.writeUInt32LE(count, 14 + i * 12);
    tiff.writeUInt32LE(value, 18 + i * 12);
  });
  tiff.write('SECRETCAM', 38, 'latin1');
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const size = Buffer.alloc(2);
  size.writeUInt16BE(body.length + 2);
  fs.writeFileSync(to, Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), size, body, jpeg.subarray(2)]));
}
async function add({api}, file, name = path.basename(file)) {
  const answer = await fetch(`${api}/pictures?name=${encodeURIComponent(name)}`, {method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: fs.readFileSync(file)});
  return {ok: answer.ok, ...await answer.json()};
}
const source = (made, name) => path.join(made.folder, 'raw', '..', name);

// Commons and Codex, played: what each is asked, and what of its answer is kept.
async function checkSources(made, photo) {
  const signal = AbortSignal.timeout(30_000);
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('wikimedia.org')) return real(url, options);
    asked.push([new URL(url).host, options.redirect]);
    return String(url).includes('api.php') ? Response.json({query: {pages: [{pageid: 7, title: 'File:Miso soup.jpg', imageinfo: [{
      width: 300, height: 200, thumburl: 'https://upload.wikimedia.org/miso.jpg', descriptionurl: 'https://commons.wikimedia.org/wiki/File:Miso_soup.jpg', extmetadata: {Artist: {value: '<i>Kim</i>'}, LicenseShortName: {value: 'CC0'}},
    }]}]}}) : new Response(fs.readFileSync(photo));
  };
  try {
    const found = await takePicture(made.project, 7, signal);
    assert.match(found.src, /^pictures\/miso-soup-/);
    assert.equal(found.credit, '“Miso soup” by Kim, CC0, commons.wikimedia.org/wiki/File:Miso_soup.jpg');
    assert.deepEqual(asked, [['commons.wikimedia.org', 'error'], ['upload.wikimedia.org', 'error']]);
  } finally {
    globalThis.fetch = real;
  }

  const home = source(made, 'codex-home');
  const bin = source(made, 'bin');
  const {PATH, CODEX_HOME} = process.env;
  fs.mkdirSync(bin);
  const play = (body) => fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nprintf '%s\\n' "$*" > "${home}.args"\ncat > "${home}.words"\npwd > "${home}.cwd"\n${body}\n`, {mode: 0o755});
  const say = (event) => `echo '${JSON.stringify(event)}'`;
  const thread = 'a1-b2';
  Object.assign(process.env, {PATH: bin + ':' + PATH, CODEX_HOME: home});
  try {
    play([`mkdir -p "$CODEX_HOME/generated_images/${thread}"`, `cp "${photo}" "$CODEX_HOME/generated_images/${thread}/exec-1.png"`, say({type: 'thread.started', thread_id: thread}), say({type: 'turn.completed'})].join('\n'));
    const picture = await makePicture(made.project, 'a bowl of soup on a blue table; rm -rf ~', 'tall', signal);
    assert.match(picture.src, /^pictures\/a-bowl-of-soup-on-[\da-f]{8}\.jpg$/);
    assert.match(fs.readFileSync(home + '.words', 'utf8'), /upright[^]*a bowl of soup on a blue table; rm -rf ~\n$/);
    const args = fs.readFileSync(home + '.args', 'utf8');
    assert.ok(/--sandbox read-only --disable shell_tool/.test(args) && !args.includes('soup'), 'it can run nothing, and the words are not in its command');
    assert.ok(!fs.existsSync(fs.readFileSync(home + '.cwd', 'utf8').trim()), 'the folder it worked in is gone');
    play(say({type: 'thread.started', thread_id: 'none'}) + '\n' + say({type: 'turn.completed'}));
    await assert.rejects(makePicture(made.project, 'soup', 'wide', signal), /answered without a picture/);
    play(say({type: 'thread.started', thread_id: '../../..'}) + '\n' + say({type: 'turn.completed'}));
    await assert.rejects(makePicture(made.project, 'soup', 'wide', signal), /answered without a picture/);
    play([say({type: 'thread.started', thread_id: 'x'}), say({type: 'error', message: 'You hit your usage limit.'}), say({type: 'turn.failed', error: {message: 'You hit your usage limit.'}}), 'exit 1'].join('\n'));
    await assert.rejects(makePicture(made.project, 'soup', 'wide', signal), /^Error: Codex stopped\. You hit your usage limit\.$/);
    process.env.PATH = '/usr/bin:/bin';
    await assert.rejects(makePicture(made.project, 'soup', 'wide', signal), /isn’t on this Mac/);
    for (const [words, shape] of [['', 'wide'], ['soup', 'round'], ['soup', 'toString']]) await assert.rejects(makePicture(made.project, words, shape, signal), /Say what|Choose a shape/);
  } finally {
    process.env.PATH = PATH;
    if (CODEX_HOME === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = CODEX_HOME;
  }
  console.log('Sources passed · a picture from Commons with its credit, and one from Codex, or what it said when it stopped');
}

async function checkImport(made) {
  const file = (name) => source(made, name);
  draw(file('plain.png'));
  draw(file('Lunch Photo.jpg'));
  execFileSync('sips', ['-s', 'format', 'heic', file('plain.png'), '--out', file('phone.heic')], {stdio: 'ignore'});
  sideways(file('Lunch Photo.jpg'), file('sideways.jpg'));
  ffmpeg('-f', 'lavfi', '-i', 'color=c=red:size=300x200', '-vf', "format=rgba,geq=r=220:g=40:b=30:a='if(lt(hypot(X-150,Y-100),90),255,0)'", '-frames:v', '1', '-y', file('disc.png'));
  const color = (src, x, y) => [...execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', path.join(made.folder, src), '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-'])];
  const red = ([r, , b]) => r > 150 && b < 100;
  for (const [name, wide, ext] of [['plain.png', true, 'jpg'], ['Lunch Photo.jpg', true, 'jpg'], ['phone.heic', true, 'jpg'], ['sideways.jpg', false, 'jpg'], ['disc.png', true, 'png']]) {
    const got = await add(made, file(name));
    assert.ok(got.ok, name + ': ' + got.error);
    assert.match(got.src, new RegExp(`^pictures/${name.split('.')[0].toLowerCase().replace(' ', '-')}-[\\da-f]{8}\\.${ext}$`));
    assert.equal(got.ratio, wide ? 1.5 : 0.6667, name + ' is the right way up');
    if (name === 'sideways.jpg') {
      assert.ok(red(color(got.src, 150, 50)) && !red(color(got.src, 50, 50)) && !red(color(got.src, 150, 250)), 'turned a quarter to the right');
      assert.ok(!fs.readFileSync(path.join(made.folder, got.src)).includes('SECRETCAM'), 'the camera’s own notes are left out');
    } else if (name !== 'disc.png') assert.ok(red(color(got.src, 50, 50)) && !red(color(got.src, 250, 150)), name);
  }
  fs.writeFileSync(file('drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>1</script></svg>');
  for (const name of ['drawing.svg', 'drawing.png']) {
    const refused = await add(made, file('drawing.svg'), name);
    assert.deepEqual([refused.ok, /not a picture Studio can read/.test(refused.error)], [false, true], name);
  }
  const listed = (await fetch(made.api + '/pictures').then((r) => r.json())).pictures;
  assert.equal(listed.length, 5);
  assert.deepEqual(fs.readdirSync(path.join(made.folder, 'pictures')).filter((name) => name.startsWith('.')), [], 'nothing is left behind');

  await checkSources(made, file('Lunch Photo.jpg'));

  const flat = listed.find(({src}) => src.includes('/plain-')).src;
  const outside = await fetch(`${made.api}/cut-out?src=${encodeURIComponent('raw/../edit.json')}`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'});
  assert.ok(!outside.ok, 'only the project’s own pictures are cut out');

  // Gone from the folder: an export stops and says which one. Hidden or past the end, it isn't needed.
  await footage(made);
  const clips = [{id: 'a', src: 'raw/room.mp4', in: 0, out: 1}];
  const shown = (extra = {}) => [{id: 'p', kind: 'picture', text: '', src: flat, ratio: 1.5, clip: 'a', ...extra}];
  fs.rmSync(path.join(made.folder, flat));
  const exported = async (texts) => {
    made.save({...FRAME, clips, texts});
    const start = await fetch(made.api + '/render', {method: 'POST'}).then((r) => r.json());
    if (!start.started) return start.error;
    for (;;) {
      const job = await fetch(made.api + '/render').then((r) => r.json());
      if (job.stage === 'done') return 'done';
      if (job.stage === 'error') return job.error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };
  assert.match(await exported(shown()), /The picture “plain” is missing or can’t be read/);
  assert.equal(await exported(shown({hidden: true})), 'done');
  console.log('Import passed · a phone’s formats upright and without its notes, drawings refused, and a missing picture stops the export');
}

async function checkPicture(project) {
  await footage(project);
  const file = (name) => source(project, name);
  draw(file('plain.png'), "geq=r='mod(X,60)*4':g='mod(Y,40)*6':b=120");
  ffmpeg('-f', 'lavfi', '-i', 'color=c=red:size=300x360', '-vf', "format=rgba,geq=r='mod(X,60)*4':g=90:b='mod(Y,50)*5':a='clip((150-hypot(X-150,(Y-180)*0.8))*20,0,255)'", '-frames:v', '1', '-y', file('disc.png'));
  const [plain, disc] = [await add(project, file('plain.png')), await add(project, file('disc.png'))];
  const media = (await fetch(project.api).then((r) => r.json())).media;
  const extra = {...Object.fromEntries(media.filter((m) => m.matte).map((m) => [matteKey(m.src), `${base}/media/${project.project}/${m.matte}`])), ...Object.fromEntries([plain, disc].map(({src}) => [src, `${base}/media/${project.project}/${src}`]))};
  assert.equal(Object.keys(extra).length, 3, 'the drawn matte is the one the server looks for');
  const made = {...project, urls: (edit) => ({...project.urls(edit), ...extra})};

  const picture = (id, of, look = {}) => ({id: 'x-' + id, kind: 'picture', text: '', src: of.src, ratio: of.ratio, clip: id, ...look});
  const card = (id, name, look = {}) => ({id: 'x-' + id, kind: 'card', card: name, clip: id, ...CARDS[name].start, ...look});
  const shot = (id, look = {}) => ({id, src: 'raw/room.mp4', in: 0, out: 0.8, ...look});
  const texts = [
    ...CARD_NAMES.map((name) => card(name, name)),
    ...PICTURE_EDGES.map((edge) => picture('edge-' + edge, edge === 'sticker' ? disc : plain, {edge, ...(edge === 'instant' ? {text: 'tuesday lunch'} : {})})),
    picture('clear', disc, {w: 0.8, turn: 33}),
    picture('spins', disc, {enter: 'spin', shake: true}),
    picture('drops', plain, {enter: 'fall', exit: 'zoom', edge: 'print', turn: -9}),
    card('turned', 'receipt', {turn: 21, scale: 1.3, fill: '#1F3A5F', x: 0.3, y: 0.4, enter: 'words'}),
    card('restyled', 'quote', {fill: '#FFFFFF', highlight: '#D01257', font: 'Playfair Display', align: 'left', x: 0.05, w: 0.8, enter: 'blur'}),
    picture('person', plain, {w: 0.9, x: 0.5, y: 0.2, align: 'center', behind: true}),
    card('across', 'comment', {start: 0.4, dur: 1.4, enter: 'slide', behind: true}),
  ];
  const person = {src: 'raw/person.mp4', blur: [BOX]};
  const edit = made.save({...FRAME, texts, clips: [...texts.map(({clip}) => shot(clip, clip === 'person' || clip === 'across' ? person : {})), shot('after', {transition: {type: 'push-left', dur: 0.4}})]});
  const spans = new Map(clipSpans(edit).map((span) => [span.clip.id, span]));
  const moments = [...spans].flatMap(([id, {from}]) => [2, 15].map((at) => ({frame: from + at, name: `${id} at its frame ${at}`})));
  console.log(`Preview passed · ${await previewLikeExport(made, edit, moments, 0.004)}`);

  await withRenderer(made, edit, async (still) => {
    const half = path.join(made.folder, 'half.png');
    const drawn = async (cut, id) => ffmpeg('-y', '-i', await still(cut, spans.get(id).from + 15, path.join(made.folder, 'still.png')), '-vf', `scale=${W}:${H}:flags=area`, half);
    const look = async (cut, id) => (await drawn(cut, id), readRgb(half));
    const without = (id) => ({...edit, texts: edit.texts.filter((text) => text.clip !== id)});
    const changed = (a, b, test) => {
      let [n, off] = [0, 0];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (!test(Math.hypot((x - W / 2) / (W * 0.22), (y - H * 0.56) / (H * 0.36)))) continue;
        n++;
        if (Math.abs(a.data[(y * W + x) * 3] - b.data[(y * W + x) * 3]) > 8) off++;
      }
      return off / n;
    };
    // Every card and picture is there, and one behind the person is not on them.
    for (const {clip} of texts) assert.ok(changed(await look(edit, clip), await look(without(clip), clip), () => true) > 0.003, clip + ' shows');
    const open = (cut) => ({...cut, clips: cut.clips.map((clip) => ({...clip, blur: undefined}))}); // a blur box mixes what is beside them into them
    const [behind, bare] = [await look(open(edit), 'person'), await look(open(without('person')), 'person')];
    assert.ok(changed(behind, bare, (r) => r < 0.93) < 0.002, 'a picture behind the person shows on them');
    assert.ok(changed(behind, bare, (r) => r > 1.1) > 0.1);
    // The secret under the blur box, with the picture up and out of the way.
    const up = (blur) => ({...edit, texts: [{...texts.find(({clip}) => clip === 'person'), y: 0.02, w: 0.3}], clips: edit.clips.map((clip) => (clip.id === 'person' ? {...clip, blur} : clip))});
    const sharp = async (blur) => {
      const out = path.join(made.folder, 'secret.png');
      await drawn(up(blur), 'person');
      ffmpeg('-y', '-i', half, '-vf', `crop=${Math.round(W * BOX.w) - 48}:${Math.round(H * BOX.h) - 48}:${Math.round(W * BOX.x) + 24}:${Math.round(H * BOX.y) + 24}`, out);
      return sharpest(out);
    };
    const [bared, hidden] = [await sharp([]), await sharp([BOX])];
    assert.ok(bared > 25 && hidden < 9, `under the blur box: ${hidden}, ${bared} without it`);
  });
  console.log('Layers passed · each one shows, behind the person when asked, and a blur box still hides what is under it');
}

// The editor's own requests for a search and for a picture from it or from AI, answered in the page.
const played = (src) => `{
  const real = window.fetch;
  const answer = (body) => Response.json(body);
  window.__asked = [];
  window.__kept = [];
  window.fetch = async (url, options) => {
    const {pathname, searchParams} = new URL(url, location.href);
    if (pathname === '/api/pictures/search') {
      window.__asked.push(['search', searchParams.get('q')]);
      return answer({found: [{id: 7, name: 'Ramen', by: 'Kim', license: 'CC0', ratio: 1.5, thumb: 'data:image/gif;base64,R0lGODlhAQABAAAAACw='}]});
    }
    const [, part] = /pictures\\/(found|made)$/.exec(pathname) ?? [];
    if (/pictures$/.test(pathname)) {
      const {pictures} = await (await real(url, options)).json();
      return answer({pictures: [...window.__kept, ...pictures]});
    }
    if (!part) return real(url, options);
    window.__asked.push([part, JSON.parse(options.body)]);
    if (part === 'made') await new Promise((resolve) => setTimeout(resolve, 600));
    setTimeout(() => {window.__made = part === 'made';}, 50);
    const picture = {src: ${JSON.stringify(src)}.replace(/-[^-]+$/, part === 'made' ? '-00000001.jpg' : '-00000002.jpg'), ratio: 1.5, credit: 'by Kim'};
    window.__kept.unshift(picture);
    return answer(picture);
  };
}`;

async function checkEditor(made) {
  await footage(made);
  draw(source(made, 'plain.png'));
  const {src} = await add(made, source(made, 'plain.png'));
  made.save({...FRAME, clips: [{id: 'one', src: 'raw/room.mp4', in: 0, out: 2}]});
  await inEditor(made, 'overlays', async ({page, q, at, click, seek}) => {
    const texts = () => page.evaluate('window.__studio.edit.texts');
    const field = async (name, value) => page.evaluate(`{const el = ${q(`[data-field="${name}"]`)}; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', {bubbles: true}));}`);
    const drag = async (from, to) => {
      const mouse = (type, [x, y], buttons) => page.send('Input.dispatchMouseEvent', {type, x, y, button: 'left', buttons, clickCount: 1});
      await mouse('mousePressed', from, 1);
      for (const step of [0.3, 0.7, 1]) await mouse('mouseMoved', from.map((n, i) => n + (to[i] - n) * step), 1);
      await mouse('mouseReleased', to, 0);
    };
    await seek(15);
    await click('[data-card="note"]');
    let [note] = await texts();
    assert.deepEqual([note.kind, note.card, note.clip, note.turn], ['card', 'note', 'one', -4]);
    await field('text', 'less *sugar*');
    assert.equal((await texts())[0].text, 'less *sugar*');

    assert.equal(await page.evaluate('window.__studio.frame'), 23, 'the playhead goes on to where it shows');

    // Turned by its handle, which hangs under it: dragged to its left, it lies on its side.
    const middle = await page.evaluate(`(() => {const r = [...document.querySelectorAll('[data-text-id="${note.id}"] [data-text-box]')].at(-1).getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2};})()`);
    const knob = await at('[data-handle="turn"]');
    await drag([knob.x, knob.y], [middle.x - 80, middle.y]);
    [note] = await texts();
    assert.ok(Math.abs(note.turn - 90) <= 4, 'turned to ' + note.turn);
    await page.key('z', 4);
    assert.equal((await texts())[0].turn, -4, 'one undo takes the whole turn back');
    await page.key('Escape');

    // A list is typed in the panel.
    await click('[data-card="checklist"]');
    await field('text', '[x] gym\nship it');
    const list = (await texts()).at(-1);
    assert.deepEqual([list.card, list.text], ['checklist', '[x] gym\nship it']);
    assert.equal(list.start, note.start, 'another one starts with the first');
    await field('card', 'steps');
    assert.equal((await texts()).at(-1).card, 'steps');
    await page.key('Escape');

    // A picture: from its tile, given a border, sized by a corner, taken off.
    await click('[data-tab="images"]');
    await click(`[data-picture="${src}"]`);
    let picture = (await texts()).at(-1);
    assert.deepEqual([picture.kind, picture.src, picture.ratio], ['picture', src, 1.5]);
    await field('edge', 'print');
    assert.equal((await texts()).at(-1).edge, 'print');
    const corner = await at('[data-handle="se"]');
    await drag([corner.x, corner.y], [corner.x + 40, corner.y + 30]);
    const wider = (await texts()).at(-1);
    assert.ok(wider.w > 0.52 && !('scale' in wider), 'the corner makes it wider: ' + wider.w);
    await page.key('Delete');
    assert.equal((await texts()).length, 2);
    picture = await page.evaluate(`document.querySelectorAll('[data-picture]').length`);
    assert.equal(picture, 1, 'and the project keeps the picture');

    // One that is searched for goes on the video. One made with AI while the creator is elsewhere is kept, and stays off it.
    await click('.images .seg button:nth-child(2)');
    await click('.picture-search input');
    await page.type('ramen');
    await page.key('Enter');
    await click('[data-found="7"]');
    await page.waitFor(`window.__studio.edit.texts.length === 3`, {what: 'the picture that was found'});
    assert.equal((await texts()).at(-1).credit, 'by Kim');
    await click('.images .seg button:nth-child(3)');
    await click('.picture-make textarea');
    await page.type('a bowl of soup');
    await click('.picture-make .big-add');
    await click('[data-tab="text"]');
    await page.waitFor('window.__made === true', {what: 'the picture that is made'});
    await click('[data-tab="images"]');
    await click('.images .seg button:nth-child(1)');
    await page.waitFor(`document.querySelectorAll('[data-picture]').length === 3`, {what: 'it among the project’s'});
    assert.equal((await texts()).length, 3);
    assert.deepEqual(await page.evaluate('window.__asked'), [['search', 'ramen'], ['found', {id: 7}], ['made', {words: 'a bowl of soup', shape: 'square'}]]);
  }, {script: played(src)});
  console.log('Editor passed · a note typed on and turned, a list, and a picture with a border');
}

const projects = await Promise.all(['overlays-import', 'overlays-picture', 'overlays-editor'].map((name) => makeProject(name, () => {})));
await together(projects, [checkImport(projects[0]), checkPicture(projects[1]), checkEditor(projects[2])]);
