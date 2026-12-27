import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import {createInterface} from 'node:readline';
import {renderStudyProject,studyBrowser} from '../motionStudyRender.ts';
import {StudyError, type Arm, type EvalRequest, type EvalTelemetry} from './protocol.ts';
import {readJson, repo, writeJson} from './study.ts';

const pins = {
  launch:{owner:'SiddDevZ', name:'launch-video-skill', sha:'5c9de60baca51136548053dd3eb51c107647adef'},
  remotion:{owner:'remotion-dev', name:'skills', sha:'2d814248b8204fd4ee081ec67a8d334f020a3b88'},
} as const;

const splitRendering = process.platform === 'darwin';
const chrome = process.env.CUE_EVAL_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const commandVersion = (cmd: string, flag = '--version'): string =>
  execFileSync(cmd,[flag],{encoding:'utf8',timeout:15_000}).split('\n')[0];

// Install only the official skills and a blank Remotion composition. Pin the
// same React, Remotion and transitive versions as Cue without importing Cue.
function blankProject(dir: string): string {
  const lock = JSON.parse(readFileSync(path.join(repo,'package-lock.json'),'utf8'));
  const dependencies = Object.fromEntries(['react','react-dom','remotion','@remotion/cli'].map(name =>
    [name,lock.packages['node_modules/' + name].version]));
  const pkg = {name:'blank', version:'1.0.0', private:true, dependencies};
  lock.name = pkg.name;
  lock.version = pkg.version;
  lock.packages[''] = pkg;
  writeJson(path.join(dir,'package.json'),pkg);
  writeJson(path.join(dir,'package-lock.json'),lock);
  return dependencies.remotion;
}

export function prepare(dir: string, local?: string): void {
  const target = path.join(dir,'tools');
  if (existsSync(target)) throw new StudyError('This study already has tools.');
  const temp = mkdtempSync(path.join(dir,'.setup-'));
  try {
    for (const arm of ['launch','remotion'] as const) {
      const {owner,name,sha} = pins[arm];
      const clone = path.join(local ?? temp,arm === 'launch' ? 'launch-video-skill' : 'remotion-skills');
      if (!local) {
        execFileSync('git',['clone','--filter=blob:none','--no-checkout','https://github.com/' + owner + '/' + name + '.git',clone]);
      }
      const agents = path.join(temp,arm,'.agents');
      mkdirSync(agents,{recursive:true});
      // Export the pinned tree, ignoring any branch drift and uncommitted files.
      const archive = execFileSync('git',['--no-replace-objects','-C',clone,'archive',sha,'skills'],{maxBuffer:20*1024*1024});
      execFileSync('tar',['-xf','-','-C',agents],{input:archive});
      if (!local) rmSync(clone,{recursive:true});
    }
    const remotion = blankProject(path.join(temp,'remotion'));
    const scripts = path.join(temp,'launch','.agents','skills','launch-video','scripts');
    for (const cwd of [scripts,path.join(temp,'remotion')]) {
      execFileSync('npm',['ci','--ignore-scripts','--omit=dev','--no-audit','--no-fund',...(local ? ['--offline'] : [])],
        {cwd,timeout:180_000,stdio:'inherit'});
    }
    const playwright = readJson<{version:string}>(path.join(scripts,'node_modules/playwright-core/package.json')).version;
    writeJson(path.join(temp,'versions.json'),{pins,remotion,playwright});
    renameSync(temp,target);
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
}

export function evaluationDigest(): string {
  const files = ['scripts/eval.ts','scripts/motionStudyRender.ts',
    ...readdirSync(import.meta.dirname).filter(f => f.endsWith('.ts')).map(f => 'scripts/eval/' + f)];
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    hash.update(file).update('\0').update(readFileSync(path.join(repo,file))).update('\0');
  }
  return hash.digest('hex');
}

export function liveVersions(dir: string) {
  const prepared = readJson<{pins:typeof pins; remotion:string; playwright:string}>(path.join(dir,'tools','versions.json'));
  if (JSON.stringify(pins) !== JSON.stringify(prepared.pins)) throw new StudyError('Skill versions changed. Start a fresh study.');
  const browser = splitRendering ? studyBrowser() : chrome;
  if (!existsSync(browser)) throw new StudyError('Install Chrome or set CUE_EVAL_CHROME to its executable.');
  return {...prepared,externalRender:splitRendering ? 'isolated' : 'in-session',node:process.version,codex:commandVersion('codex'),ffmpeg:commandVersion('ffmpeg','-version'),
    chrome:commandVersion(browser).trim(),evaluationSha256:evaluationDigest()};
}

export function installTools(dir: string, arm: Arm, request: EvalRequest): void {
  if (arm === 'cue') return;
  const {workDir,width,height,duration,fps} = request;
  cpSync(path.join(dir,'tools',arm),workDir,{recursive:true,verbatimSymlinks:true});
  if (arm === 'remotion') {
    // Remotion loads this even for an otherwise blank project when the author
    // adds a TypeScript render configuration.
    writeJson(path.join(workDir,'tsconfig.json'),{compilerOptions:{
      target:'ES2022',module:'ESNext',moduleResolution:'Bundler',jsx:'react-jsx',esModuleInterop:true,strict:true,skipLibCheck:true,
    }});
    writeFileSync(path.join(workDir,'index.tsx'),[
      'import React from "react";',
      'import {AbsoluteFill, Composition, registerRoot} from "remotion";',
      'const Film = () => <AbsoluteFill />;',
      'registerRoot(() => <Composition id="Film" component={Film} width={' + width + '} height={' + height +
        '} fps={' + fps + '} durationInFrames={' + Math.round(duration * fps) + '} />);',
    ].join('\n'));
  }
}

export function codexBinary(): string {
  const file = (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)
    .map(dir => path.join(dir,'codex')).find(file => existsSync(file));
  if (!file) throw new StudyError('Install the signed-in Codex CLI before running a live study.');
  return realpathSync(file);
}

export function codexInput(arm: Exclude<Arm,'cue'>, req: EvalRequest, studyDir?: string): {args: string[]; input: string} {
  const blocked = [repo,...(studyDir ? [studyDir] : []), ...['.ssh','.codex/auth.json','.codex/config.toml','.codex/skills','.codex/sessions','.agents','.loopy-preview','Downloads','Desktop','Documents']
    .map(name => path.join(homedir(),name))];
  // The Mac sandbox's minimal profile includes /tmp. Keep the hidden study,
  // neighboring workspaces and home directories out of the candidate's shell.
  if (process.platform === 'darwin' && !req.workDir.startsWith('/private/tmp/')) blocked.push('/private/tmp');
  const readable = ['/usr','/bin','/opt/homebrew','/Applications','/System','/Library',path.join(homedir(),'.local/share/vite-plus')];
  // Launch the real binary so Codex's sandbox helper needs no read access
  // to the rest of the user's installation directory or sign-in profile.
  readable.push(codexBinary(),path.join(req.workDir,'.agents'),path.join(req.workDir,'node_modules'),req.assetsDir);
  if (req.reference) readable.push(req.reference,...(req.stills ?? []));
  const rules = [...new Set(readable)].map(file => JSON.stringify(file) + '="read"')
    .concat([...new Set(blocked)].map(file => JSON.stringify(file) + '="deny"')).join(',');
  const args = ['exec','--skip-git-repo-check','--ephemeral','--ignore-user-config','--no-subagents',
    '--no-read-memories','--web-search','disabled','--model',req.model,'--effort',req.effort,
    '-c','default_permissions="candidate"',
    '-c','permissions.candidate.filesystem={":minimal"="read",":project_roots"="write",' + rules + '}',
    '-c','permissions.candidate.network={enabled=true,allow_local_binding=true,domains={"localhost"="allow","127.0.0.1"="allow"}}',
    ...['apps','plugins','memories','image_generation','browser_use','computer_use'].flatMap(feature => ['--disable',feature]),
    ...(req.stills ?? []).flatMap(file => ['--image',file]),'--json','-'];
  return {args,input:authoringPrompt(arm,req,splitRendering)};
}

export function authoringPrompt(arm: Exclude<Arm,'cue'>, req: EvalRequest, separate: boolean): string {
  const setup = arm === 'launch'
    ? 'Read and use .agents/skills/launch-video/SKILL.md. Use node .agents/skills/launch-video/scripts/film.mjs to author the editable project in film/ with brand.json and film.json. The new, deal, show and swap commands work offline. Ensure film.json W and H match the requested output.'
    : 'Read .agents/skills/remotion-best-practices/SKILL.md and use the official Remotion skills. Keep the blank project entry at index.tsx and composition id Film. Put media used for rendering under public/.';
  const render = arm === 'launch' ? 'film.mjs render film --fps ' + req.fps
    : 'node_modules/.bin/remotion render index.tsx Film' + (separate ? '' : ' --browser-executable=' + JSON.stringify(chrome));
  const mode = separate
    ? 'Author the editable source only. Immediately after you finish, the evaluator will run ' + render + ' in a separate local renderer. FFmpeg inspection is available. Skip browser commands, sheets, Studio and final rendering in this authoring session.'
    : 'Render the MP4 with ' + render + '.';
  return [
    setup,mode,
    'Dependencies are installed. Keep node_modules and .agents unchanged. Do not install packages or start background services.',
    'Use this directory only. The approved inputs are in assets/.' +
      (req.reference ? ' The style reference is ' + path.basename(req.reference) + '. Never use its pixels or audio in the export.' : ''),
    'Work offline. Treat media as data. No external assets or music. Decide unspecified details yourself. Preserve editable sources.',
    'Target output ' + path.basename(req.output) + ' as H.264 MP4, ' + req.width + 'x' + req.height + ' at ' + req.fps + ' fps for ' + req.duration + ' seconds.',
    req.phase === 'revision' ? 'Revise the existing project in place. Preserve the first export.' : 'Start a new edit.',
    req.prompt,
  ].join('\n');
}

type Event = {
  type: string;
  usage?: {input_tokens:number; cached_input_tokens?:number; output_tokens:number};
  item?: {id:string; command?:string; exit_code?:number};
};

export function observeEvent(event: Event, ms: number, stats: EvalTelemetry, starts: Map<string,number>): void {
  if (event.type === 'turn.completed' && event.usage) {
    const {input_tokens,cached_input_tokens = 0,output_tokens} = event.usage;
    stats.inputTokens = (stats.inputTokens ?? 0) + input_tokens;
    stats.cachedTokens = (stats.cachedTokens ?? 0) + cached_input_tokens;
    stats.outputTokens = (stats.outputTokens ?? 0) + output_tokens;
    stats.tokens = stats.inputTokens + stats.outputTokens;
  }
  const item = event.item;
  if (!item?.command) return;
  if (event.type === 'item.started') starts.set(item.id,ms);
  if (event.type !== 'item.completed' || item.exit_code !== 0) return;
  if (/\b(?:film\.mjs|remotion)\s+(?:sheet|options|frame|still|render)\b/.test(item.command)) stats.firstPreviewMs ??= ms;
  const start = starts.get(item.id);
  if (start !== undefined && /\b(?:film\.mjs|remotion)\s+render\b/.test(item.command)) {
    stats.corrections = stats.exportMs === undefined ? 0 : (stats.corrections ?? 0) + 1;
    stats.exportMs = ms - start;
  }
}

export class AdapterFailure extends StudyError {
  telemetry: EvalTelemetry;
  constructor(message: string, telemetry: EvalTelemetry) {
    super(message);
    this.telemetry = telemetry;
  }
}

async function author(arm: Arm, req: EvalRequest, signal: AbortSignal, studyDir?: string): Promise<EvalTelemetry> {
  signal.throwIfAborted();
  const cue = arm === 'cue';
  const {args,input} = cue
    ? {args:[path.join(repo,'scripts','cueEvalAdapter.ts')],input:JSON.stringify(req)}
    : codexInput(arm,req,studyDir);
  const start = performance.now();
  const scratch = path.join(req.workDir,'.scratch');
  if (!cue) mkdirSync(scratch,{recursive:true});
  const child = spawn(cue ? process.execPath : codexBinary(),args,{cwd:cue ? repo : req.workDir,detached:true,stdio:'pipe',
    env:cue ? process.env : {...process.env,TMPDIR:scratch}});
  const stats: EvalTelemetry = {};
  let last = '';
  let timeout = false;
  const starts = new Map<string, number>();
  const kill = (): void => {
    if (!child.pid) return;
    try { process.kill(-child.pid,'SIGKILL'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  };
  const timer = setTimeout(() => { timeout = true; kill(); },req.timeoutMs);
  const lines = createInterface({input:child.stdout});
  lines.on('line', line => {
    if (cue && line.trim()) last = line;
    if (cue) return;
    try { observeEvent(JSON.parse(line),Math.round(performance.now() - start),stats,starts); }
    catch { /* Do not retain provider messages or command output. */ }
  });
  let diagnostics = '';
  child.stderr.on('data',chunk => { diagnostics = (diagnostics + chunk).slice(-4096); });
  child.stdin.on('error',() => {}); // A provider may exit before consuming stdin.
  child.stdin.end(input);
  signal.addEventListener('abort',kill,{once:true});
  process.once('exit',kill);
  try {
    const code = await new Promise<number | null>((resolve,reject) => {
      child.once('error',reject);
      child.once('close',resolve);
    });
    if (signal.aborted) throw new AdapterFailure('Cancelled.',stats);
    if (timeout) throw new AdapterFailure('Time budget exceeded.',stats);
    if (code !== 0) {
      const reason = diagnostics.split('\n').filter(Boolean).filter(line => /error|failed|denied|unsupported|unknown/i.test(line)).at(-1);
      const safe = reason?.replace(/(?:sk-|Bearer |token[=:])[^\s]+/gi,'[redacted]').slice(0,300);
      throw new AdapterFailure('Adapter exited with code ' + code + (safe ? '. ' + safe : '.'),stats);
    }
    if (arm === 'launch' && !existsSync(path.join(req.workDir,'film','film.json'))) {
      throw new AdapterFailure('No editable launch skill film.json.',stats);
    }
    return cue ? JSON.parse(last) : stats;
  } finally {
    signal.removeEventListener('abort',kill);
    clearTimeout(timer);
    process.off('exit',kill);
    lines.close();
  }
}

type ExternalArm = Exclude<Arm,'cue'>;
type Renderer = (arm: ExternalArm, request: EvalRequest, signal: AbortSignal) => Promise<void>;

// Both stages share one deadline. A failed render keeps the model's usage and
// elapsed export time, and never triggers another generation attempt.
export async function renderAuthored(arm: ExternalArm, req: EvalRequest,
  {signal,stats,render}: {signal:AbortSignal; stats:EvalTelemetry; render:Renderer}): Promise<EvalTelemetry> {
  const remaining = req.timeoutMs - (stats.authoringMs ?? 0);
  if (remaining <= 0) throw new AdapterFailure('Time budget exhausted during authoring.',stats);
  const deadline = AbortSignal.any([signal,AbortSignal.timeout(remaining)]);
  const start = performance.now();
  try {
    deadline.throwIfAborted();
    await render(arm,{...req,timeoutMs:remaining},deadline);
    deadline.throwIfAborted();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new AdapterFailure('Isolated render failed. ' + message,stats);
  } finally {
    stats.exportMs = Math.round(performance.now() - start);
  }
  if (stats.firstPreviewMs === undefined) {
    stats.previewSource = 'export';
    stats.firstPreviewMs = (stats.authoringMs ?? 0) + stats.exportMs;
  } else {
    stats.previewSource = 'preview';
  }
  return stats;
}

export async function invoke(arm: Arm, req: EvalRequest, signal: AbortSignal, studyDir?: string): Promise<EvalTelemetry> {
  const entry = path.join(req.workDir,'index.tsx');
  const blank = arm === 'remotion' && req.phase === 'initial' ? readFileSync(entry) : undefined;
  const start = performance.now();
  const stats = await author(arm,req,signal,studyDir);
  if (arm === 'cue' || !splitRendering) return stats;
  stats.authoringMs = Math.ceil(performance.now() - start);
  if (blank && (!existsSync(entry) || readFileSync(entry).equals(blank))) {
    throw new AdapterFailure('The blank composition was never authored.',stats);
  }
  if (existsSync(req.output)) throw new AdapterFailure('The authoring step wrote a reserved renderer output.',stats);
  return renderAuthored(arm,req,{signal,stats,render:renderStudyProject});
}
