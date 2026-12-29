import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {selectedSampleTimes, stillsPerSheet, type Storyboard} from '../shared/storyboard.ts';
import {referenceGrid} from './finishedReference.ts';
import {SceneError} from '../shared/scene.ts';
import {jpegScale, type Sample} from './assistantProvider.ts';

const run = promisify(execFile);

export async function readStoryboardFrames({file,board,frames,signal}:{
  file:string;board:Storyboard;frames:number[];signal:AbortSignal;
}):Promise<Sample[]> {
  selectedSampleTimes(board,frames);
  if (!frames.length) return [];
  if (frames.some((frame,i)=>i && frame<=frames[i-1])) throw new SceneError('Choose frames in playback order.');
  // Decode once, selecting only approved indices. Bound the depth of each
  // expression so FFmpeg accepts even the largest non-contiguous selection.
  const selections:string[] = [];
  for (let i=0;i<frames.length;i+=16) {
    selections.push('('+frames.slice(i,i+16).map(f=>'eq(n,'+f+')').join('+')+')');
  }
  const filter = referenceGrid(board.fps)+",select='"+selections.join('+')+"',"+jpegScale(512,512);
  const {stdout} = await run('ffmpeg',['-nostdin','-v','error','-xerror','-threads','2','-filter_threads','1',
    '-protocol_whitelist','file,pipe','-i',file,'-map','0:v:0','-an','-sn','-dn','-map_metadata','-1',
    '-vf',filter,'-frames:v',String(frames.length),'-fps_mode','passthrough','-q:v','5','-f','image2pipe','-vcodec','mjpeg','pipe:1'],
    {encoding:'buffer',timeout:120000,maxBuffer:48*1024*1024,signal});
  // This is FFmpeg's metadata-free MJPEG output, never the input bitstream.
  const end = Buffer.from([0xff,0xd9]);
  let start = 0;
  const images:Sample[] = [];
  while (start<stdout.length) {
    const pos = stdout.indexOf(end,start);
    if (pos<0 || stdout[start]!==0xff || stdout[start+1]!==0xd8) throw new SceneError('Could not read the selected frames.');
    images.push({reference:true,description:'Reference still',jpeg:stdout.subarray(start,pos+2)});
    start = pos+2;
  }
  if (images.length!==frames.length) throw new SceneError('One of these stills is unavailable. Choose the frames again.');
  return images;
}

// Make contact sheets only from the exact approved JPEGs. Never seek the
// recording again or fill a partial sheet with additional source frames.
async function sheet(images:Sample[],signal:AbortSignal):Promise<Buffer> {
  const columns = Math.min(3,images.length);
  const grid = columns+'x'+Math.ceil(images.length/columns);
  const task = run('ffmpeg',['-nostdin','-v','error','-xerror','-threads','2','-filter_threads','1',
    '-protocol_whitelist','pipe','-f','image2pipe','-vcodec','mjpeg','-i','pipe:0',
    '-vf','tile='+grid+':nb_frames='+images.length+':padding=4:color=black',
    '-frames:v','1','-q:v','3','-f','image2pipe','-vcodec','mjpeg','pipe:1'],
    {encoding:'buffer',timeout:15000,maxBuffer:4*1024*1024,signal});
  // An aborted encoder can close the pipe before the write finishes.
  task.child.stdin?.on('error',()=>{}).end(Buffer.concat(images.map(item=>item.jpeg)));
  const {stdout} = await task;
  if (!stdout.length) throw new SceneError('Could not arrange the selected reference stills.');
  return stdout;
}

export async function referenceSheets({images,frames,board,timing,signal}:{
  images:Sample[];frames:number[];board:Storyboard;timing:boolean;signal:AbortSignal;
}):Promise<{samples:Sample[];guide:string}> {
  if (images.length!==frames.length || images.some(item=>!item.reference)) {
    throw new SceneError('One of these stills is unavailable. Choose the frames again.');
  }
  const size = frames.length>stillsPerSheet ? stillsPerSheet : 1;
  const samples:Sample[] = [];
  const rows:string[] = [];
  for (let i=0;i<frames.length;i+=size) {
    signal.throwIfAborted();
    const group = images.slice(i,i+size);
    const index = samples.length+1;
    const cells = frames.slice(i,i+size).map(frame=>{
      const shot = board.shots.findLastIndex(item=>item.fromFrame<=frame)+1;
      return 'shot '+shot+(timing?' at '+(frame/board.fps).toFixed(3)+'s':'');
    });
    const label = size===1 ? 'Still '+index : 'Sheet '+index;
    rows.push(label+' · '+cells.join(', '));
    const jpeg = group.length===1 ? group[0].jpeg : await sheet(group,signal);
    samples.push({reference:true,jpeg,...(size>1 && {cells:group.length}),description:size===1 ? rows.at(-1)! :
      label+' · '+group.length+(group.length===1?' still':' stills')});
  }
  const guide = ['Reference images in attachment order. ' + (size>1 ?
    'Read each sheet left to right, top to bottom, up to three columns. Ignore unused black cells and gutters. ' : '')+
    'Multiple views of one shot show motion within that shot.',...rows,''].join('\n');
  return {samples,guide};
}
