import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {StudyError, type Study} from './protocol.ts';
import {runStudy} from './run.ts';
import {makeReview} from './review.ts';
import {opening,template,writeJson} from './study.ts';

export function practiceStudy(): Study {
  const study = template();
  return {...study,seed:927879,briefs:[{
    id:'practice',scope:'launch',heldOut:false,width:192,height:108,duration:7,fps:30,assets:[],
    prompt:'Make a fast color montage around a fixed pink square. Add a click on each early cut.',
    revision:'Change only shot seven’s background to blue.',
    expected:{...study.briefs[0].expected,logoColor:'#ff00ff'},
  }]};
}

// Disposable signals with exact cut frames and a single changed shot.
export function makeClip(file: string, options: {revision?:boolean; moveMark?:boolean; mute?:boolean}): void {
  const starts = [0,...opening,40,63,96,152];
  const colors = ['black','white','red','lime','yellow','gray',options.revision ? 'blue' : 'orange',
    'black','white','red','yellow','blue','black'];
  const video = ['color=c=black:s=192x108:r=30:d=7',
    ...starts.map((f,i) => 'drawbox=c=' + colors[i] + ":t=fill:enable='gte(n," + f + ")'"),
    'drawbox=x=' + (options.moveMark ? 104 : 84) + ':y=42:w=24:h=24:c=magenta:t=fill',
  ].join(',');
  const audio = Buffer.alloc(7 * 48000 * 2);
  for (const frame of opening) {
    for (let i = 0; i < 240; i++) audio.writeInt16LE((i%2 ? -1 : 1) * (240-i) * 100,(frame*1600+i)*2);
  }
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i',video,
    ...(options.mute ? [] : ['-f','s16le','-ar','48000','-ac','1','-i','pipe:0','-c:a','aac']),
    '-c:v','libx264','-threads','2','-g','1','-crf','0','-pix_fmt','yuv420p',
    '-metadata','title=Private fixture','-metadata:s:v:0','handler_name=Private encoder',file],{input:options.mute ? undefined : audio,timeout:60_000});
}

export async function demo(dir: string): Promise<string[]> {
  mkdirSync(dir,{mode:0o700});
  const study = practiceStudy();
  writeJson(path.join(dir,'study.json'),study);
  const temp = mkdtempSync(path.join(tmpdir(),'cue-eval-fixtures-'));
  try {
    makeClip(path.join(temp,'initial.mp4'),{});
    makeClip(path.join(temp,'revision.mp4'),{revision:true});
    let revision = 0;
    await runStudy(dir,study,{signal:new AbortController().signal,fixture:async (_,req) => {
      if (req.phase === 'revision' && ++revision === 1) throw new StudyError('Intentional demo failure.');
      copyFileSync(path.join(temp,req.phase + '.mp4'),req.output);
      return {};
    }});
    return makeReview(dir);
  } finally {
    rmSync(temp,{force:true,recursive:true});
  }
}
