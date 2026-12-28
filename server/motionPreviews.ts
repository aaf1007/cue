import {randomUUID} from 'node:crypto';
import type {DesktopRequest} from '../shared/desktopAgent.ts';
import type {EditDoc} from '../shared/types.ts';
import {SceneError} from '../shared/scene.ts';

// Keep the exact JSON the renderer received. Each revision gets a private
// copy so a retry or undo can still branch from any earlier preview.
type Draft = {after:EditDoc; locks?:string[]};
type Entry = {scope:string; speech:boolean; data:Buffer; expiresAt:number; timer:NodeJS.Timeout};
const previews = new Map<string,Entry>();
const lifetime = 30 * 60_000;
const maxBytes = 32 * 1024 * 1024;
const maxEntries = 32;
let bytes = 0;

function forget(id:string):void {
  const entry = previews.get(id);
  if (!entry) return;
  clearTimeout(entry.timer);
  bytes -= entry.data.length;
  previews.delete(id);
}

// A follow-up need not repeat the phrase that anchored the original overlay.
// Stay bound to the speech cache without storing the phrase or sending it.
export function usesMotionSpeech({motion,motionPreview}:DesktopRequest):boolean {
  return motionPreview ? !!previews.get(motionPreview)?.speech : !!motion?.word;
}

export function saveMotionPreview({scope,speech,...draft}:Draft & {scope:string; speech:boolean}):string {
  const data = Buffer.from(JSON.stringify(draft));
  if (data.length > maxBytes) throw new SceneError('This draft is too large to revise. Try a shorter animation.');
  while (previews.size >= maxEntries || bytes + data.length > maxBytes) {
    forget(previews.keys().next().value!);
  }
  const id = randomUUID();
  const timer = setTimeout(() => forget(id), lifetime).unref();
  previews.set(id,{scope,speech,data,expiresAt:Date.now()+lifetime,timer});
  bytes += data.length;
  return id;
}

export function readMotionPreview(id:string, scope:string):Draft|undefined {
  const entry = previews.get(id);
  if (!entry || entry.scope !== scope) return;
  if (Date.now() >= entry.expiresAt) {
    forget(id);
    return;
  }
  // Keep the parent of a freshly issued revision available for its apply check.
  previews.delete(id);
  previews.set(id,entry);
  return JSON.parse(entry.data.toString('utf8'));
}
