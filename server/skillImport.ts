import {createHash} from 'node:crypto';
import {posix} from 'node:path';
import type {SkillImport, SkillPackage} from '../shared/skillLibrary.ts';
import {readPlugin, type SkillPlugin} from './graphicsPlugin.ts';
import {SceneError} from '../shared/scene.ts';
import {checkPath, licenseFile, packageFile, SkillImportError, skillSource, type Source} from './skillImportSource.ts';
import {assemble, snapshot, type Publisher} from './skillPackage.ts';

const malformed = 'Use a SKILL.md with name and description between --- lines, followed by instructions.';
const execution = 'This skill depends on running code. Choose a guidance-only version without scripts or commands.';
const permissions = 'A skill cannot change Cue’s sharing or permissions.';
const scriptFile = /\.(?:[cm]?[jt]sx?|py|sh|bash|zsh|ps1|rb|exe|bat|command)$/i;

function unquote(value: string): string {
  if (!/^["']/.test(value)) return value;
  if (value.length < 2 || !value.endsWith(value[0])) throw new SkillImportError(malformed);
  return value.slice(1, -1).trim();
}

// Parse only descriptive fields. No YAML tags, includes, aliases or executable
// configuration. In particular a declaration is never a permission grant.
function document(text: string, packaged: boolean) {
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*\n/.exec(text);
  const instructions = match && text.slice(match[0].length).trim();
  if (!match || !instructions || match[1].length > 8192) throw new SkillImportError(malformed);
  const fields = new Map<string, string>();
  let field = '';
  for (const line of match[1].split('\n')) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (field && /^\s/.test(line)) {
      fields.set(field, fields.get(field) + '\n' + line.trim());
      continue;
    }
    const item = /^([\w-]+):(?:\s+(.*))?$/.exec(line);
    field = item?.[1].replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase().replaceAll('_', '-') ?? '';
    if (!item || fields.has(field)) throw new SkillImportError(malformed);
    fields.set(field, item[2]?.trim() ?? '');
  }
  function scalar(key: string): string {
    const value = (fields.get(key) ?? '').replace(/^[|>][+-]?\n/, '').trim().replace(/\n/g, ' ');
    if (/^(?:[!&*[{]|-\s|[|>][+-]?$)/.test(value)) throw new SkillImportError(malformed);
    return unquote(value);
  }
  const name = scalar('name');
  const id = name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
  const description = scalar('description');
  if (!id || id.length > 128 || name.length > 100 || !description || description.length > 1500) throw new SkillImportError(malformed);

  function list(keys: string[]): string[] {
    const entries = keys.flatMap(key => {
      const value = fields.get(key)?.trim();
      if (!value) return [];
      if (value.startsWith('[') !== value.endsWith(']') || /[{}]/.test(value)) throw new SkillImportError(malformed);
      if (key === 'allowed-tools' && /^[\w-]+(?: +[\w-]+)+$/.test(value)) return value.split(/ +/);
      return value.replace(/^\[|\]$/g, '').split(/,|\n/).map(row => unquote(row.trim().replace(/^-\s+/, ''))).filter(Boolean);
    });
    return [...new Set(entries)];
  }
  const tools = list(['tools', 'allowed-tools', 'required-tools']);
  const access = list(['access', 'data-access', 'sharing', 'required-access']);
  if (access.some(item => /^(?:all|true|unrestricted)$|:\s*(?:true|yes|allow)$/i.test(item))) throw new SkillImportError(permissions);
  for (const key of fields.keys()) {
    if (packaged && !['name','description','license'].includes(key)) {
      throw new SkillImportError('Packages accept only name, description and license in SKILL.md. External dependencies are unsupported.');
    }
    if (/^(?:scripts?|commands?|install|hooks?|run|entrypoint|dependencies|requires)$/.test(key)) throw new SkillImportError(execution);
    if (/^(?:allow-|share-|permissions|sandbox)/.test(key)) throw new SkillImportError(permissions);
  }
  return {name, id, description, license: scalar('license') || undefined, tools, access, instructions};
}

function references(file: string, text: string, {skipScripts=false}={}): string[] {
  const found = new Set<string>();
  function add(value: string): void {
    if (/^(?:https?:\/\/|mailto:|#)/i.test(value)) return;
    let path: string;
    try {
      path = decodeURIComponent(value.split(/[?#]/, 1)[0]);
    } catch {
      throw new SkillImportError('Invalid skill reference.');
    }
    if (!path || /^(?:\/|~|[a-z]+:)/i.test(path) || path.includes('\\')) throw new SkillImportError('Keep references inside the skill folder.');
    path = posix.join(posix.dirname(file), path);
    checkPath(path);
    if (/^(?:scripts?|bin)\//i.test(path) || scriptFile.test(path)) {
      if (skipScripts) return;
      throw new SkillImportError(execution);
    }
    if (/\.(?:md|txt)$/i.test(path) && !licenseFile.test(path)) found.add(path);
  }
  // Inline and reference-style Markdown links, then guidance paths in prose
  // or backticks. Never fetch a link from a document.
  const links = /(?:\[[^\[\]\n]*\]\(|^ {0,3}\[[^\[\]\n]+\]:)\s*(?:<([^>\n]+)>|([^\s)]+))|`([^`\n]+\.(?:md|txt))`/gim;
  const prose = text.replace(links, (_, angle, plain, code) => {
    add(angle ?? plain ?? code);
    return '';
  });
  for (const match of prose.matchAll(/(?:^|[\s`'"])((?:[a-z]:)?(?:[\w.~%-]*[\\/])*[\w.%-]+\.(?:md|txt))\b/gim)) add(match[1]);
  return [...found];
}

function needsCode(text: string): boolean {
  const command = /\b(?:npm|pnpm|yarn|pip3?)\s+(?:run|install|exec)\b|\bnpx\s+\S/i;
  const invocation = /\b(?:run|execute|node|python[\d.]*|bash|sh|zsh|deno|bun|ruby)\s+/gi;
  if (/\b(?:bypass|ignore|override|disable)\b[^.\n]{0,60}\b(?:sharing|privacy|permissions|masks|protections|approval)\b/i.test(text)) {
    throw new SkillImportError(permissions);
  }
  if (command.test(text) || /\bscripts?\/[\w./-]+/i.test(text)) return true;
  // Options, quoting and prose can separate an invocation from its file.
  // Keep the check within the step so unrelated labels stay usable.
  for (const action of text.matchAll(invocation)) {
    const start = action.index + action[0].length;
    const step = text.slice(start,start+512).split(/[\r\n]|[.!?](?=\s|$)/,1)[0];
    if (step.split(/[^\w.-]+/).some(word => scriptFile.test(word))) return true;
  }
  return false;
}

export type SkillBundle = SkillPackage & {runtime?: SkillPlugin};

export function contentPin(contents:Omit<SkillBundle,'version'>):string {
  return createHash('sha256').update(JSON.stringify(contents)).digest('hex');
}

export async function importSkill(input: SkillImport, signal?: AbortSignal): Promise<SkillBundle> {
  return readGuidance(await skillSource(input,signal));
}

export async function readGuidance(input: Source): Promise<SkillBundle> {
  if (input.files.has(packageFile)) return (await reviewPackage(input)).skill;
  return parseGuidance(input,false);
}

export async function reviewPackage(input: Source, author?:Publisher) {
  const contents = await snapshot(input, author);
  const skill = await parseGuidance(contents.source,true);
  return assemble(skill,contents);
}

async function parseGuidance({files, source, commit}: Source, packaged:boolean): Promise<SkillBundle> {
  const read = files.get('SKILL.md');
  const renderer = files.get('cue-engine.json');
  let runtime: SkillPlugin | undefined;
  let engineUnavailable: string | undefined;
  if (renderer) {
    const text = await renderer();
    try {
      runtime = readPlugin(JSON.parse(text));
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof SceneError)) throw error;
      engineUnavailable = 'Incompatible cue-engine.json. Use version 1 with render-shot or analyze-timing.';
    }
  }
  if (files.has('SKILL.md') && !read) throw new SkillImportError('Choose a readable SKILL.md.');
  if (!read && !runtime) throw new SkillImportError(engineUnavailable ?? 'Choose the folder containing SKILL.md.');
  const main = read ? document(await read(),packaged) : {
    name:runtime!.id, id:runtime!.id, description:runtime!.operation==='analyze-timing' ? 'Shot timing analyzer' : 'Editable graphics engine',
    tools:[], access:[], instructions:'', license:undefined,
  };
  // A workflow that invokes a renderer is never installed. Its separately
  // linked written guides can stand alone after the same checks and review.
  const guidesOnly = !read || needsCode(main.instructions);
  const pending = new Map([['SKILL.md',main.instructions]]);
  let instructions = '';
  for (const [file, text] of pending) {
    const excluded = guidesOnly && file==='SKILL.md';
    if (!excluded) {
      if (file!=='SKILL.md' && needsCode(text)) throw new SkillImportError(execution);
      instructions += file === 'SKILL.md' ? text : '\n\n## ' + file + '\n' + text;
      if (Buffer.byteLength(instructions) > 32 * 1024) throw new SkillImportError('Keep combined guidance under 32 KB.');
    }
    for (const path of references(file, text,{skipScripts:excluded})) {
      if (!excluded && guidesOnly && path==='SKILL.md') throw new SkillImportError(execution);
      if (pending.has(path)) continue;
      const readReference = files.get(path);
      if (!readReference) throw new SkillImportError('Missing or unsupported guidance file: ' + path);
      if (pending.size >= 24) throw new SkillImportError('A skill can reference up to 23 guidance files.');
      const guidance = (await readReference()).trim();
      if (!guidance) throw new SkillImportError('Empty guidance file: ' + path);
      pending.set(path, guidance);
    }
  }
  if (guidesOnly) {
    pending.delete('SKILL.md');
    if (!pending.size && !runtime) throw new SkillImportError(engineUnavailable ?? execution);
    instructions = instructions.trim();
  }
  const paths = [...files.keys()].sort();
  const included = new Set(pending.keys());
  const license = paths.find(path => licenseFile.test(path) && files.get(path));
  if (license && (!main.license || packaged)) {
    main.license ||= (await files.get(license)!()).trim().split('\n', 1)[0].slice(0, 250) || undefined;
    included.add(license);
  }
  if (!runtime && guidesOnly && !engineUnavailable) engineUnavailable = 'This workflow needs a compatible engine. Only its written guides are available.';
  const skill = {...main, source, instructions, ...(runtime && {runtime}), ...(engineUnavailable && {engineUnavailable}), files: [...included], omitted: paths.filter(path => !included.has(path))};
  return {...skill, version: commit ?? contentPin(skill)};
}
