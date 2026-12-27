import {lstatSync} from 'node:fs';
import path from 'node:path';
import {compileMacTool} from '../server/macTool.ts';
import {FIND} from '../server/mattes.ts';
import {READ} from '../server/pictures.ts';
import {CAPTION_LAYOUT} from '../server/referenceCaption.ts';
import {QR} from '../server/share.ts';
import {LISTEN} from '../server/speech.ts';
import {DesktopBuildError} from './desktopBuild.ts';

// Compile only the shipped sources. The developer's cached tools can
// include stale builds and test programs, and must never enter the app.
export async function buildMacTools(outputDir: string): Promise<void> {
  const tools = [FIND, READ, QR, LISTEN, CAPTION_LAYOUT];
  if (tools.some(tool => !tool.source)) throw new DesktopBuildError('Missing Swift source for the Mac helpers.');
  for (const directory of [path.dirname(outputDir), outputDir]) {
    const entry = lstatSync(directory, {throwIfNoEntry: false});
    if (entry && !entry.isDirectory()) throw new DesktopBuildError(`Unsafe Mac helper output: ${directory}`);
  }
  for (const tool of tools) {
    await compileMacTool(tool, {output: path.join(outputDir, tool.name), target: 'arm64-apple-macosx26.0'});
  }
}
