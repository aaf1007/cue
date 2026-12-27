// Apple speech recognition in the real Mac editor, on a generated recording and an empty profile.
// This opt-in check requires the en-US model to be installed already.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {rm} from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {exportDesktopCut} from './desktop-motion.mjs';
import {cueRequest, makeCueRoot, pressText, startCue} from './desktop-test.mjs';

const {values:{app, staged}} = parseArgs({options:{app:{type:'string'},staged:{type:'boolean'}}});
assert.ok(!app || !staged, 'Choose either the stage or an app path.');
const installed = execFileSync('/usr/bin/swift', ['-'], {encoding:'utf8', input:`
import Foundation
import Speech
if #available(macOS 26.0, *) {
  let installed = await SpeechTranscriber.installedLocales
  print(installed.contains { $0.identifier.replacingOccurrences(of:"_", with:"-") == "en-US" })
}
`});
assert.equal(installed.trim(), 'true', 'Use a Mac that already has the US English speech model.');
const root = await makeCueRoot();
const ffmpeg = args => execFileSync('node_modules/@seankit/ffmpeg-darwin-arm64/bin/ffmpeg',
  ['-nostdin','-v','error', ...args], {maxBuffer:4*1024**2});

function spokenSample() {
  const voice = path.join(root,'recording.aiff');
  const sample = path.join(root,'Interview.mp4');
  execFileSync('/usr/bin/say',['-o',voice,'First I get a coffee, and then I walk to the office.']);
  ffmpeg(['-f','lavfi','-i','color=c=0x25354d:size=540x960:rate=30','-i',voice,'-af','adelay=1000:all=1,apad',
    '-t','9','-pix_fmt','yuv420p','-c:v','libx264','-c:a','aac',sample]);
  return sample;
}

// The source is a flat dark field. The only bright pixels should belong to the timed captions.
function checkOutput(file) {
  const frames = ffmpeg(['-i',file,'-an','-vf','fps=10,scale=90:160,format=gray','-f','rawvideo','pipe:1']);
  const size = 90*160;
  const ink = [];
  for (let at = 0; at < frames.length; at += size) {
    ink.push(frames.subarray(at,at+size).filter(value => value > 139).length);
  }
  assert.ok(ink.slice(0,10).some(n=>n>5),'No readable letters at the start of the export');
  assert.ok(ink.slice(-5).every(n=>n===0),'Captions continued through the silent tail');
  const audio = ffmpeg(['-i',file,'-vn','-ac','1','-ar','8000','-f','s16le','pipe:1']);
  const samples = new Int16Array(audio.buffer,audio.byteOffset,audio.length/2);
  assert.ok(samples.some(n=>Math.abs(n)>600),'The exported phrase was silent');
  assert.ok(samples.slice(-4000).every(n=>Math.abs(n)<150),'The export lost the silent tail');
}

let page;
const clean = '!__studio.dirty && !__studio.saving';
const editor = '!!window.__studio?.edit && document.querySelector(".cue-desktop")?.dataset.view==="agent"';
const matches = 'document.querySelectorAll(".cm-hit").length === 1';
const phrase = 'coffee';
const outgoing = [];
const transcriptions = [];
async function launch() {
  page = await startCue({root, app, staged});
  await page.send('Network.enable');
  page.on('Network.requestWillBeSent', ({request:{url,method}}) => {
    const {pathname} = new URL(url);
    if (pathname.startsWith('/api/desktop/requests') || pathname.includes('/chat/')) outgoing.push(pathname);
    if (method === 'POST' && pathname.endsWith('/words')) transcriptions.push(pathname);
  });
  await page.viewport(1440,855);
}
async function findPhrase() {
  await page.press('.cm-query input');
  await page.type(phrase);
  await page.waitFor(matches, {what:'one match in the real transcript'});
  await page.press('.cm-hit');
  await page.waitFor('document.querySelector(".cm-audition video")?.readyState >= 2');
}

async function check() {
  const recording = spokenSample();
  await launch();
  await page.choose('.nv-add',recording);
  await page.waitFor('document.querySelector(".nv-page").innerText.includes("Interview.mp4")');
  await page.press('.nv-create');
  await page.waitFor(editor);
  const {videos:[video]} = await cueRequest(page, '/api/desktop/library');
  const endpoint = '/api/desktop/projects/'+video.projectId+'/media';
  const words = () => cueRequest(page, endpoint+'/'+video.mediaIds[0]+'/words').then(result=>result.words);
  assert.deepEqual(await words(),[]);
  await page.waitFor(`fetch('${endpoint}').then(r=>r.json()).then(rows=>!!rows[0]?.proxy)`, {timeout:40000,what:'ready proxy'});
  await page.press('[aria-label="Find a moment"]');
  await page.press('.cm-source');
  await page.press('.cm-speech button');
  await page.waitFor('!document.querySelector(".cm-speech") || !!document.querySelector(".cm-speech [role=status]")',
    {timeout:60000,what:'Apple speech recognition'});
  const heard = await words();
  const word = heard.find(w=>/coffee/i.test(w.text));
  assert.ok(word && word.from>1 && word.to>word.from, JSON.stringify(heard));
  await findPhrase();
  const [start,end] = await page.evaluate('Array.from(document.querySelectorAll(".cm-edges input"),e=>e.valueAsNumber)');
  assert.equal(start,word.from);
  assert.ok(end>heard.at(-1).to+1 && end<=9, 'Expected room to listen past the sentence');
  await page.press('.cm-play button');
  await page.waitFor(`(() => {
    const v = document.querySelector('.cm-audition video');
    return v.paused && Math.abs(v.currentTime - ${end}) < .04 && !v.seeking;
  })()`,{timeout:15000,what:'playback to the suggested out point'});
  console.log('ok    Found the spoken word at',start,'seconds and played through',end,'seconds');
  await page.press('.cm-audition input[type=checkbox]');
  await page.press('.cm-audition .cue-primary');
  await page.waitFor('__studio.edit.clips.length === 1 && '+clean);
  const cut = await page.evaluate('__studio.edit');
  const [clip] = cut.clips;
  assert.ok(Math.abs(clip.in-start) < .034 && Math.abs(clip.out-end) < .034);
  assert.match(cut.texts[0].text,/coffee/i);
  for (const text of cut.texts) {
    assert.ok(text.auto && text.clip === clip.id && text.follow?.type === 'highlight');
    assert.equal(text.follow.at.length,text.text.split(/\s+/).length);
  }
  await page.press('.studio-open');
  await pressText(page,'.edit-studio button','Script');
  await page.waitFor('document.querySelector(".script-lines")?.innerText.toLowerCase().includes("coffee")');
  await page.press('.script-lines button:last-child');
  const line = cut.texts.at(-1);
  const position = Math.round((line.start ?? 0) * cut.fps);
  await page.waitFor('document.querySelector(\'input[aria-label="Script time"]\').valueAsNumber === '+position);
  await pressText(page,'.edit-studio button','Select in editor');
  await page.waitFor('__studio.frame === '+position+' && !document.querySelector(".edit-studio")');
  assert.deepEqual(await page.evaluate('__studio.edit'),cut);
  console.log('ok    Script follows real words and selects the timed phrase in the editor');
  await page.key('z',4);
  await page.waitFor('__studio.edit.clips.length === 0 && __studio.edit.texts.length === 0 && '+clean);
  await page.key('z',12);
  await page.waitFor('__studio.edit.clips.length === 1 && '+clean);
  assert.deepEqual(await page.evaluate('__studio.edit'),cut);
  assert.deepEqual(page.errors,[]);
  await page.close();
  page = undefined;
  await launch();
  await page.waitFor(editor+' && __studio.edit.clips.length === 1');
  assert.deepEqual(await page.evaluate('__studio.edit'),cut);
  assert.deepEqual(await words(),heard);
  await page.press('[aria-label="Find a moment"]');
  await findPhrase();
  await page.press('.cue-moments [aria-label="Close"]');
  console.log('ok    One-step captioned edit, Undo, Redo, restart and cached word search');
  const file = await exportDesktopCut(page,'/api/project/'+video.id,path.join(root,'videos',video.id));
  checkOutput(file);
  assert.deepEqual(transcriptions,[endpoint+'/'+video.mediaIds[0]+'/words']);
  assert.deepEqual(outgoing,[]);
  assert.deepEqual(page.errors,[]);
  console.log('ok    The MP4 has voiced, captioned pictures and a clean ending without an agent request');
}
try {
  await check();
} catch (error) {
  console.error(await page?.evaluate('document.body.innerText.slice(-700)').catch(()=>''));
  throw error;
} finally {
  await page?.close();
  await rm(root,{recursive:true,force:true,maxRetries:5});
}
