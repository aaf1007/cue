import {createHash} from 'node:crypto';
import {describeEngine} from './graphicsPlugin.ts';
import type {SkillBundle} from './skillImport.ts';
import {licenseFile, packageFile, packageLimit, SkillImportError, type Source} from './skillImportSource.ts';

export type Publisher = {publisher:string; version:string};
const hash = (text:string) => createHash('sha256').update(text).digest('hex');
const reference = /^references\/[A-Za-z0-9][A-Za-z0-9_-]{0,79}\.(md|txt)$/;
const mismatch = 'The files or engine requirements do not match cue-package.json. Get a fresh copy.';

function identity(text:string): Publisher {
  try {
    const {publisher,version} = JSON.parse(text);
    return {publisher,version};
  } catch {
    throw new SkillImportError('Invalid cue-package.json.');
  }
}

// Read a single, bounded copy. Review, permission checks, hashes and export
// must all see the very same text even if the source directory changes.
export async function snapshot(input:Source, author?:Publisher) {
  const declared = input.files.get(packageFile);
  if (author && input.files.has(packageFile)) throw new SkillImportError('Review the source folder. Use the previous export for comparison only.');
  if (!author && !declared) throw new SkillImportError('Expected a readable cue-package.json.');
  const receipt = await declared?.();
  const {publisher,version} = author ?? identity(receipt!);
  if (typeof publisher !== 'string' || publisher !== publisher.trim() || !/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._'-]{0,79}$/u.test(publisher)) {
    throw new SkillImportError('Use a publisher name of 1 to 80 characters.');
  }
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(version)) {
    throw new SkillImportError('Use a package version such as 1.0.0.');
  }
  const source:Source = {...input,files:new Map()};
  const files:{path:string;text:string}[] = [];
  for (const path of [...input.files.keys()].sort()) {
    if (path === packageFile) continue;
    const read = input.files.get(path);
    if (!read || !(path === 'SKILL.md' || path === 'cue-engine.json' || licenseFile.test(path) || reference.test(path))) {
      throw new SkillImportError('Keep only SKILL.md, referenced guides in references/, a licence and an optional cue-engine.json in the package.');
    }
    const text = await read();
    if (!text.trim() || text.startsWith('\uFEFF') || /[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(text)) {
      throw new SkillImportError('Remove empty files or hidden control characters before sharing.');
    }
    files.push({path,text});
    source.files.set(path, async () => text);
  }
  return {publisher,version,source,files,receipt};
}

export function assemble(bundle:SkillBundle, {publisher,version,files,receipt,source}:Awaited<ReturnType<typeof snapshot>>) {
  if (!bundle.license) throw new SkillImportError('Declare the licence for this package.');
  if (bundle.engineUnavailable || bundle.omitted.some(path=>path!=='cue-engine.json')) {
    throw new SkillImportError('Remove unused files, unsupported dependencies or incompatible engines before sharing.');
  }
  const engine = bundle.runtime ? describeEngine(bundle.runtime) : null;
  const declaration = {format:1,id:bundle.id,publisher,version,engine,
    files:files.map(({path,text})=>({path,sha256:hash(text)}))};
  const text = JSON.stringify(declaration,null,2)+'\n';
  if (receipt !== undefined && text !== receipt) throw new SkillImportError(mismatch);
  if (files.reduce((total,file)=>total+Buffer.byteLength(file.text),Buffer.byteLength(text))>packageLimit) {
    throw new SkillImportError('Keep the whole package including its declaration under 512 KB.');
  }
  // Hashes verify the reviewed contents. The publisher is a self-declaration.
  const release = {publisher,version,digest:hash(text)};
  const skill = {...bundle,release,version:source.commit ?? release.digest,files:[...bundle.files,packageFile]};
  return {skill,files:[{path:packageFile,text},...files]};
}
