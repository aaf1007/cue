// Pictures made from a description, by the Codex the creator is signed in to. It gets the description and nothing else, and
// can run nothing. Codex keeps what it makes in a folder of its own, by the thread it made it in.
import {createReadStream} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {SHAPES, type PictureFile, type Shape} from '../shared/cards.ts';
import {runCli} from './assistantProvider.ts';
import {importPicture} from './pictures.ts';

const ASKED: Record<Shape, string> = {square: 'square', tall: 'upright, twice as high as it is wide at most', wide: 'wide, twice as wide as it is high at most'};
const events = (output: string): Record<string, unknown>[] => output.split('\n').flatMap((line) => {
  try {
    return [JSON.parse(line)];
  } catch {
    return []; // not one of its events
  }
});
// The thread a picture was made in. Throws what Codex says when it stopped.
function threadOf(output: string): string {
  const all = events(output);
  const failed = all.findLast(({type}) => type === 'turn.failed') as {error?: {message?: string}} | undefined;
  const said = failed?.error?.message ?? all.findLast(({type}) => type === 'error')?.message;
  if (said && (failed || !all.some(({type}) => type === 'turn.completed'))) throw new Error(String(said));
  return String(all.find(({type}) => type === 'thread.started')?.thread_id ?? '');
}

export async function makePicture(project: string, asked: unknown, shape: unknown, signal: AbortSignal): Promise<PictureFile> {
  const words = String(asked ?? '').trim().slice(0, 1500);
  if (!words) throw new Error('Say what the picture shows.');
  if (typeof shape !== 'string' || !Object.hasOwn(SHAPES, shape)) throw new Error('Choose a shape for the picture.');
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-picture-'));
  try {
    const prompt = `Make exactly one picture with your image generation tool, then stop. Do nothing else, and answer with the word "done".
The picture is ${ASKED[shape as Shape]}. It goes on top of a short vertical video. It has no watermark, no logo and no company name, and no words unless the description asks for them.
What it shows, in the creator's words:
${words}`;
    const output = await runCli('codex', ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--no-subagents', '--sandbox', 'read-only', '--disable', 'shell_tool', '--disable', 'apps',
      '--disable', 'memories', '--disable', 'plugins', '--disable', 'browser_use', '--enable', 'image_generation', '-c', 'web_search="disabled"', '--json', '-'], prompt, {cwd, signal, timeout: 300_000, label: 'Codex', answer: threadOf})
      .catch((error: NodeJS.ErrnoException) => {
        signal.throwIfAborted();
        throw error.code === 'ENOENT' ? new Error('AI pictures are made by Codex, which isn’t on this Mac. Install it and sign in, then try again.') : error;
      });
    const thread = threadOf(output);
    const file = /^[\w-]+$/.test(thread) ? await newest(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'generated_images', thread)) : undefined;
    if (!file) throw new Error('Codex answered without a picture. Describe it another way, then try again.');
    return await importPicture(project, words.split(/\s+/).slice(0, 5).join(' ') + '.png', createReadStream(file));
  } finally {
    await fs.rm(cwd, {recursive: true, force: true});
  }
}

async function newest(dir: string): Promise<string | undefined> {
  const files = (await fs.readdir(dir).catch(() => [])).filter((name) => /\.(png|jpe?g|webp)$/i.test(name)).map((name) => path.join(dir, name));
  const dated = await Promise.all(files.map(async (file) => ({file, at: (await fs.stat(file)).mtimeMs})));
  return dated.sort((a, b) => b.at - a.at)[0]?.file;
}
