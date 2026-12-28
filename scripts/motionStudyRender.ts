// The authoring CLI cannot open Chromium's macOS Mach ports. Render the
// candidate in a separate, offline workspace with the pinned toolchain.
import {spawn} from 'node:child_process';
import {existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync} from 'node:fs';
import path from 'node:path';
import {browserRevision} from './desktopBuildRuntime.ts';
import {StudyError, type EvalRequest} from './eval/protocol.ts';

export function studyBrowser():string {
  const platform = process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  const executable = path.resolve(import.meta.dirname,'../node_modules/.remotion/chrome-headless-shell',
    browserRevision,platform,'chrome-headless-shell-'+platform,'chrome-headless-shell');
  if (!existsSync(executable)) throw new StudyError('Run npm run build:desktop to stage the pinned browser for this study.');
  return realpathSync(executable);
}

function profile(work:string,shell:string):string {
  const readable = [work,path.dirname(shell),process.execPath,'/usr','/System','/Library/Fonts','/bin','/sbin',
    '/opt/homebrew/bin','/opt/homebrew/Cellar','/opt/homebrew/opt','/private/etc','/dev'];
  const subpath = (file:string) => '(subpath '+JSON.stringify(file)+')';
  return `(version 1)
    (deny default)
    (import "system.sb")
    (allow process-exec process-fork)
    (allow signal (target self) (target same-sandbox) (target children))
    (allow sysctl-read mach-lookup mach-register ipc-posix-shm* ipc-posix-sem* system-socket user-preference-read)
    (allow file-read-metadata)
    (allow file-read* file-map-executable ${readable.map(subpath).join(' ')})
    (allow file-write* ${subpath(work)} (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr"))
    (allow network-bind network-inbound (local ip "localhost:*"))
    (allow network-outbound (remote ip "localhost:*"))`;
}

export async function renderStudyProject(arm:'launch'|'remotion', request:EvalRequest, signal:AbortSignal):Promise<void> {
  signal.throwIfAborted();
  const work = realpathSync(request.workDir);
  if (process.platform!=='darwin' || work !== request.workDir || !/^cue-candidate-/.test(path.basename(work)) ||
      request.output !== path.join(work,request.phase+'.mp4')) throw new StudyError('Use a fresh evaluation workspace.');
  const shell = studyBrowser();
  const temp = mkdtempSync(path.join(work,'.renderer-'));
  try {
    const env = {HOME:temp,TMPDIR:temp,LANG:'en_US.UTF-8',PLAYWRIGHT_BROWSERS_PATH:temp,
      PATH:[path.dirname(process.execPath),'/opt/homebrew/bin','/usr/bin','/bin'].join(path.delimiter)};
    const args:string[] = [];
    if (arm === 'launch') {
      const scripts = path.join(work,'.agents/skills/launch-video/scripts');
      const metadata = path.join(scripts,'node_modules/playwright-core/browsers.json');
      if (!realpathSync(metadata).startsWith(scripts+'/')) throw new StudyError('Unexpected browser metadata location.');
      const {browsers} = JSON.parse(readFileSync(metadata,'utf8'));
      const browser = browsers.find((entry:{name:string})=>entry.name==='chromium-headless-shell');
      if (browser?.browserVersion !== browserRevision || !/^\d+$/.test(browser.revision)) throw new StudyError('Browser version mismatch.');
      const folder = path.join(temp,'chromium_headless_shell-'+browser.revision);
      mkdirSync(folder);
      symlinkSync(path.dirname(shell),path.join(folder,path.basename(path.dirname(shell))));
      args.push(path.join(scripts,'film.mjs'),'render','film','--fps',String(request.fps),'--out',request.output);
    } else {
      args.push('node_modules/@remotion/cli/remotion-cli.js','render','index.tsx','Film',request.output,
        '--browser-executable='+shell,'--chrome-mode=headless-shell','--concurrency=2','--log=error');
    }
    await new Promise<void>((resolve,reject)=>{
      const child = spawn('/usr/bin/sandbox-exec',['-p',profile(work,shell),process.execPath,...args],
        {cwd:work,env,detached:true,stdio:['ignore','pipe','pipe']});
      let log = '';
      let timedOut = false;
      const kill = () => {
        if (!child.pid) return;
        try {process.kill(-child.pid,'SIGKILL');} catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      };
      const timeout = setTimeout(()=>{timedOut=true;kill();},Math.max(1,request.timeoutMs));
      signal.addEventListener('abort',kill,{once:true});
      process.once('exit',kill);
      for (const pipe of [child.stdout,child.stderr]) pipe.on('data',bytes=>{log=(log+String(bytes)).slice(-2000);});
      child.once('error',reject);
      child.once('close',code=>{
        process.off('exit',kill);
        signal.removeEventListener('abort',kill);
        clearTimeout(timeout);
        if (signal.aborted) return reject(signal.reason);
        if (timedOut) return reject(new StudyError('Rendering ran out of time.'));
        if (code!==0 || !existsSync(request.output) || !lstatSync(request.output).isFile()) {
          return reject(new StudyError('Renderer failed ('+code+'). '+log.replaceAll(work,'[project]').trim().slice(-450)));
        }
        resolve();
      });
    });
  } finally {
    rmSync(temp,{force:true,recursive:true});
  }
}
