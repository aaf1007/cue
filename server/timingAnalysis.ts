import {timingFlags, timingLimit, type TimingInput, type TimingNote} from '../shared/timingAnalysis.ts';
import {SceneError} from '../shared/scene.ts';
import {readPlugin, type TimingEngine} from './graphicsPlugin.ts';
import {runGraphicsWorker} from './sceneCompiler.ts';

export function timingInput(value:unknown):TimingInput {
  const input=value as TimingInput;
  if (!input || typeof input!=='object' || Object.keys(input).some(k=>k!=='fps' && k!=='frames') ||
    !Number.isInteger(input.fps) || input.fps<1 || input.fps>120 ||
    !Array.isArray(input.frames) || !input.frames.length || input.frames.length>timingLimit ||
    !input.frames.every(n=>Number.isSafeInteger(n) && n>=1 && n<=input.fps*86400)) {
    throw new SceneError('Review a range of up to '+timingLimit+' shots with valid frame counts.');
  }
  return {fps:input.fps,frames:[...input.frames]};
}

// Only allow one known flag per relative shot. All copy, links to the
// timeline and controls are supplied by Cue, never by the guest.
export async function analyzeTiming(engine:TimingEngine,value:TimingInput,signal:AbortSignal):Promise<TimingNote[]> {
  signal.throwIfAborted();
  if (readPlugin(engine).operation!=='analyze-timing') throw new SceneError('Choose a timing analyzer.');
  const input=timingInput(value);
  const raw=await runGraphicsWorker('engine',JSON.stringify({source:engine.source,input}),{signal});
  signal.throwIfAborted();
  const invalid=new SceneError('The analyzer returned invalid shot notes.');
  let notes:TimingNote[];
  try { notes=JSON.parse(raw); } catch { throw invalid; }
  if (!Array.isArray(notes) || notes.length>input.frames.length) throw invalid;
  const seen=new Set<number>();
  for (const note of notes) {
    if (!note || Object.keys(note).some(k=>k!=='shot' && k!=='flag') ||
      !Number.isInteger(note.shot) || note.shot<1 || note.shot>input.frames.length || seen.has(note.shot) ||
      !timingFlags.includes(note.flag)) throw invalid;
    seen.add(note.shot);
  }
  return notes.sort((a,b)=>a.shot-b.shot);
}
