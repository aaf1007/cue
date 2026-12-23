// Small programs that let the Mac itself do work Studio can't: read speech, and find a person in a video. Their Swift
// source is in the file that uses them. Each is built the first time it is needed, and again when its source changes.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {STATE} from './paths.ts';

const run = promisify(execFile);
const BIN = path.join(STATE, 'bin');

export type MacTool = {name: string; source: string; needs: string}; // needs: what to have, for when it can't be built
const built = new Map<string, Promise<string>>();

async function build({name, source, needs}: MacTool): Promise<string> {
  if (process.platform !== 'darwin') throw new Error('This works on a Mac only.');
  const file = path.join(BIN, `${name}-${createHash('sha256').update(source).digest('hex').slice(0, 12)}`);
  if (await fs.access(file).then(() => true, () => false)) return file;
  await fs.mkdir(BIN, {recursive: true});
  const dir = await fs.mkdtemp(path.join(BIN, '.build-'));
  try {
    const code = path.join(dir, name + '.swift');
    await fs.writeFile(code, source);
    await run('swiftc', ['-O', '-suppress-warnings', '-parse-as-library', '-o', path.join(dir, name), code], {timeout: 180_000, maxBuffer: 2 ** 24}).catch((error: {stderr?: string; message: string}) => {
      console.error(`Could not build ${name}: ${error.stderr || error.message}`);
      throw new Error(`This needs ${needs} and Apple’s command line tools. To get the tools, run “xcode-select --install” in Terminal, then try again.`);
    });
    await fs.rename(path.join(dir, name), file);
    for (const old of await fs.readdir(BIN)) if (old.startsWith(name + '-') && old !== path.basename(file)) await fs.rm(path.join(BIN, old), {force: true});
    return file;
  } finally {
    await fs.rm(dir, {recursive: true, force: true});
  }
}

// Runs one and gives back what it prints. What it says on stderr as it fails is written for the creator.
export async function macTool(tool: MacTool, args: string[], {timeout = 600_000, onOutput}: {timeout?: number; onOutput?: (text: string) => void} = {}): Promise<string> {
  let file = built.get(tool.source);
  if (!file) {
    built.set(tool.source, (file = build(tool)));
    file.catch(() => built.delete(tool.source)); // tried again next time
  }
  const ready = await file;
  const running = run(ready, args, {timeout, maxBuffer: 2 ** 26});
  if (onOutput) running.child.stdout?.on('data', onOutput);
  const {stdout} = await running.catch((error: {stderr?: string; message: string}) => {
    throw new Error(error.stderr?.trim() || error.message);
  });
  return stdout;
}
