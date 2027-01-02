import fs, {constants} from 'node:fs/promises';
import path from 'node:path';
import {readGuidance, type SkillBundle} from './skillImport.ts';
import {manifest, packageFile, SkillImportError, textLimit, type Source} from './skillImportSource.ts';

const links = 'Choose a regular skill folder without links or shared files.';

// The directory comes only from the main process. Discover names here, then
// read just the files the same guidance parser would request from GitHub.
export async function readSkillFolder(directory: string, signal?: AbortSignal): Promise<SkillBundle> {
  return readGuidance(await folderSource(directory,{signal}));
}

export async function folderSource(directory:string, {signal,packaged}: {signal?:AbortSignal;packaged?:boolean}):Promise<Source> {
  signal?.throwIfAborted();
  if (!(await fs.lstat(directory)).isDirectory()) throw new SkillImportError(links);
  const root = await fs.realpath(directory);
  if (/(?:^|\/)\.(?:codex|claude|agents)\/skills(?:\/|$)/i.test(root)) {
    throw new SkillImportError('Choose a standalone copy outside your global skills folder.');
  }
  const source = manifest('Local folder · ' + path.basename(root));
  let extraFolder = false;
  let count = 0;
  async function visit(folder: string): Promise<void> {
    if (await fs.realpath(folder) !== folder) throw new SkillImportError(links);
    const entries = await fs.opendir(folder);
    for await (const entry of entries) {
      signal?.throwIfAborted();
      if (++count > 512) throw new SkillImportError('Choose just the folder containing SKILL.md.');
      const file = path.join(folder, entry.name);
      const info = await fs.lstat(file, {bigint:true});
      if (info.isDirectory()) {
        if (folder !== root || entry.name !== 'references') {
          if (packaged) throw new SkillImportError('Keep only the references folder in a package.');
          extraFolder = true;
        }
        if (!entry.name.startsWith('.') && entry.name !== 'node_modules') await visit(file);
        continue;
      }
      if (!info.isFile() || info.nlink !== 1n) throw new SkillImportError(links);
      source.add(path.relative(root, file), info.mode & 0o111n ? undefined : async () => {
        signal?.throwIfAborted();
        const handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        try {
          const stat = await handle.stat({bigint:true});
          if (stat.dev !== info.dev || stat.ino !== info.ino || stat.nlink !== 1n ||
              stat.ctimeNs !== info.ctimeNs || await fs.realpath(file) !== file) throw new SkillImportError(links);
          if (stat.size > textLimit) throw new SkillImportError('Use guidance files up to 128 KB each.');
          const bytes = Buffer.alloc(Number(stat.size) + 1);
          const {bytesRead} = await handle.read(bytes);
          if (bytesRead !== Number(stat.size) || (await handle.stat({bigint:true})).ctimeNs !== stat.ctimeNs) {
            throw new SkillImportError('A file changed during review. Choose the folder again.');
          }
          return bytes.toString('utf8', 0, bytesRead);
        } finally {
          await handle.close();
        }
      });
    }
  }
  await visit(root);
  if (extraFolder && source.files.has(packageFile)) throw new SkillImportError('Unexpected folder in this package.');
  return source;
}
