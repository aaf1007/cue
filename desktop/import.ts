import path from 'node:path';
import type {OpenDialogReturnValue, SaveDialogOptions} from 'electron';

type ChooserRequest = {type:'choose-browser-project' | 'choose-skill-folder'; id:string};
type ChooserReply = {type:'browser-project'; id:string; directory?:string | null};

export function isChooserRequest(message: unknown): message is ChooserRequest {
  return !!message && typeof message === 'object' && Object.keys(message).length === 2 &&
    'type' in message && (message.type === 'choose-browser-project' || message.type === 'choose-skill-folder') && 'id' in message &&
    typeof message.id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(message.id);
}

export function isSelectedDirectory(directory: unknown): directory is string {
  return typeof directory === 'string' && directory.length <= 4096 && !directory.includes('\0') &&
    path.isAbsolute(directory) && path.resolve(directory) === directory && directory !== path.parse(directory).root;
}

export async function chooseBrowserProject(
  id: string, open: () => Promise<OpenDialogReturnValue>, isCurrent: () => boolean,
): Promise<ChooserReply> {
  const reply: ChooserReply = {type:'browser-project', id};
  if (!isCurrent()) return reply;
  try {
    const {canceled, filePaths} = await open();
    if (!isCurrent()) return reply;
    if (canceled) return {...reply, directory:null};
    if (canceled === false && Array.isArray(filePaths) && filePaths.length === 1 && isSelectedDirectory(filePaths[0])) {
      return {...reply, directory:filePaths[0]};
    }
  } catch {
    // Native errors can include the selected path. Report only that the chooser failed.
  }
  return reply;
}

export function saveCopyOptions(filename: string): SaveDialogOptions | undefined {
  const extension = path.extname(filename).slice(1).toLowerCase();
  if (extension !== 'mp4' && extension !== 'mov' && extension !== 'png') return;
  const name = {mp4:'MP4 video', mov:'QuickTime movie', png:'PNG image'}[extension];
  return {
    title:'Save a Copy', buttonLabel:'Save',
    filters:[{name, extensions:[extension]}],
  };
}
