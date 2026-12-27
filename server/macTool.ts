// Desktop ships these helpers prebuilt. The browser workflow compiles each
// helper into its private cache the first time a particular source is used.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {desktopResource} from './desktopResource.ts';
import {DESKTOP, STATE} from './paths.ts';

const run = promisify(execFile);
const BIN = path.join(STATE, 'bin');

export type MacTool = {name: string; source: string; needs: string};
const built = new Map<string, Promise<string>>();

// Build beside the destination so only a finished executable appears there.
export async function compileMacTool(
  {name, source, needs}: MacTool, {output, target}: {output: string; target?: string},
): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('This works on a Mac only.');
  const parent = path.dirname(output);
  await fs.mkdir(parent, {recursive: true});
  const dir = await fs.mkdtemp(path.join(parent, '.build-'));
  try {
    const code = path.join(dir, name + '.swift');
    const binary = path.join(dir, name);
    await fs.writeFile(code, source);
    const args = ['-O', '-suppress-warnings', '-parse-as-library', ...(target ? ['-target', target] : []), '-o', binary, code];
    await run('swiftc', args, {timeout: 180_000, maxBuffer: 2 ** 24}).catch((error: {stderr?: string; message: string}) => {
      console.error(`Could not build ${name}: ${error.stderr || error.message}`);
      throw new Error(`This needs ${needs} and Apple’s command line tools. To get the tools, run “xcode-select --install” in Terminal, then try again.`, {cause: error});
    });
    await fs.rename(binary, output);
  } finally {
    await fs.rm(dir, {recursive: true, force: true});
  }
}

async function build(tool: MacTool): Promise<string> {
  const {name, source} = tool;
  const file = path.join(BIN, `${name}-${createHash('sha256').update(source).digest('hex').slice(0, 12)}`);
  if (await fs.access(file).then(() => true, () => false)) return file;
  await compileMacTool(tool, {output: file});
  for (const old of await fs.readdir(BIN)) if (old.startsWith(name + '-') && old !== path.basename(file)) await fs.rm(path.join(BIN, old), {force: true});
  return file;
}

function developmentTool(tool: MacTool): Promise<string> {
  let file = built.get(tool.source);
  if (!file) {
    built.set(tool.source, (file = build(tool)));
    file.catch(() => built.delete(tool.source)); // tried again next time
  }
  return file;
}

// Runs one and gives back what it prints. What it says on stderr as it fails is written for the creator.
type Options = {timeout?: number; onOutput?: (text: string) => void; signal?: AbortSignal};
export async function macTool(tool: MacTool, args: string[], {timeout = 600_000, onOutput, signal}: Options = {}): Promise<string> {
  signal?.throwIfAborted();
  const ready = process.env.CUE_PREBUILT_TOOLS === '1' || DESKTOP
    ? desktopResource(`tools/mac/${tool.name}`, 'executable')
    : await developmentTool(tool);
  const running = run(ready, args, {timeout, maxBuffer: 2 ** 26, signal});
  if (onOutput) running.child.stdout?.on('data', onOutput);
  const {stdout} = await running.catch((error: {stderr?: string; message: string}) => {
    throw new Error(error.stderr?.trim() || error.message);
  });
  return stdout;
}
