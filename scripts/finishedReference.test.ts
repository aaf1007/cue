import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {analyzeFinishedVideo, sampleTimes} from '../server/finishedReference.ts';
import {readStoryboardFrames, referenceSheets} from '../server/referenceSheets.ts';
import {repeatedCaption, typeRegions} from '../server/referenceCaption.ts';
import {referenceSummary} from '../server/assistantStyle.ts';
import {planEdit} from '../server/assistantPlan.ts';
import {emptyEdit, type EditDoc} from '../shared/types.ts';
import {correctBoundaries, InvalidStoryboard, maxReferenceStills, selectedSampleTimes, storyboardStills, toStoryboard} from '../shared/storyboard.ts';

async function fixture(t: TestContext, filter: string, duration: number, sound?:string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-finished-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const file = path.join(root, 'Private source name.mp4');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', filter,
    ...(sound ? ['-f','lavfi','-i',sound,'-c:a','aac'] : []), '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-metadata', 'title=Private Title', file]);
  return {file, duration, signal:new AbortController().signal};
}

const ramp = 'color=c=0xb07b55:s=144x256:d=0.5:r=30[a];color=c=0x4478b0:s=144x256:d=1.5:r=30[b];' +
  'color=c=gray:s=144x256:d=1:r=30[c];[a][b][c]concat=n=3:v=1:a=0';

for (const matrix of ['bt709','smpte170m']) test('reference JPEGs and sheets preserve the measured '+matrix+' colors',async t=>{
  const input = await fixture(t,'color=c=0x10a65f:s=160x90:r=30:d=1,scale=in_color_matrix=bt601:out_color_matrix='+
    matrix+',format=yuv420p,setparams=colorspace='+matrix,1);
  const board = await analyzeFinishedVideo(input);
  const frames = Array.from({length:10},(_,i)=>i);
  const images = await readStoryboardFrames({...input,board,frames});
  const {samples} = await referenceSheets({...input,images,frames,board,timing:false});
  const measured = Buffer.from(board.shots[0].palette[0].slice(1),'hex');
  assert.equal(samples.length,2);
  for (const {jpeg} of [images[0],...samples]) {
    const rgb = execFileSync('ffmpeg',['-v','error','-i','pipe:0','-vf','format=rgb24,crop=1:1:32:32',
      '-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{input:jpeg});
    assert.equal(rgb.length,3);
    assert.ok(rgb.every((c,i)=>Math.abs(c-measured[i])<6),rgb.toString('hex')+' vs '+measured.toString('hex'));
  }
});

for (const rate of ['24','25','30000/1001','60000/1001']) test('stills stay on the chosen side of a cut and include EOF at '+rate,async t=>{
  const segments = ['red','blue'].map((color,i)=>'color='+color+':s=160x90:r='+rate+':d=1.5[v'+i+']');
  const input = await fixture(t,segments.join(';')+';[v0][v1]concat=n=2:v=1:a=0',3);
  const board = await analyzeFinishedVideo(input);
  assert.equal(board.shots.length,2);
  const [,second] = board.shots;
  const frames = [second.fromFrame-1,second.fromFrame,second.fromFrame+second.frames-1];
  const stills = await readStoryboardFrames({...input,board,frames});
  const rgb = execFileSync('ffmpeg',['-v','error','-f','image2pipe','-vcodec','mjpeg','-i','pipe:0',
    '-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{input:Buffer.concat(stills.map(s=>s.jpeg))});
  assert.deepEqual([...rgb].map(c=>c>180),[true,false,false,false,false,true,false,false,true]);
});

// This timing is public. The actual reference stays outside the test tree.
const opening = [0, 4, 7, 10, 13, 16, 19, 23, 27];
for (const fps of [24, 30, 60]) test('the rapid opening preserves all nine shots at ' + fps + ' fps', async t => {
  const colors = ['blue','white','red','black','yellow','cyan','purple','lime','orange'];
  const frame = (i:number) => Math.round((opening[i] ?? 32) * fps / 30);
  const parts = colors.map((color,i) => 'color=c=' + color + ':s=320x180:r=' + fps +
    ',trim=end_frame=' + (frame(i+1) - frame(i)) + ',setpts=PTS-STARTPTS[v' + i + ']');
  const filter = parts.join(';') + ';' + colors.map((_,i) => '[v' + i + ']').join('') +
    'concat=n=9:v=1:a=0,noise=alls=6:allf=t,drawbox=x=146:y=76:w=28:h=28:c=black:t=fill';
  const result = await analyzeFinishedVideo(await fixture(t, filter, frame(9) / fps));
  assert.equal(result.shots.length, opening.length);
  result.shots.forEach(({fromFrame},i) => assert.ok(Math.abs(fromFrame - opening[i]) <= 1));
  const frames = result.shots.map(shot => shot.sampleFrame);
  assert.equal(selectedSampleTimes(result,frames).length,9);
  assert.equal(sampleTimes(result).length,6);
  assert.deepEqual(storyboardStills(result,'shots'),frames);
});

test('the annotated launch reference has exactly eight cuts in its first second',
  {skip:!process.env.CUE_DUSK}, async () => {
    const reference = await analyzeFinishedVideo({file:process.env.CUE_DUSK!,duration:422/60,signal:AbortSignal.timeout(15000)});
    assert.deepEqual(reference.shots.map(shot => shot.fromFrame).filter(frame => frame < 30), opening);
  });

for (const rate of [10, 15, 24, 60]) test('a fast reversing pan at ' + rate + ' fps is one shot', async t => {
  const filter = "testsrc2=s=960x540:r=1:d=1,zoompan=z=2:x='(iw-iw/zoom)*(sin(on/2)*.5+.5)':y=50:d=" +
    (rate * 2) + ':s=320x180:fps=' + rate;
  const result = await analyzeFinishedVideo(await fixture(t, filter, 2));
  assert.equal(result.shots.length, 1);
});

for (const rate of [8,10]) test('held frames during a diagonal pan at ' + rate + ' fps are one shot', async t => {
  const filter = "testsrc2=s=960x540:r=1:d=1,zoompan=z=2:x='(iw-iw/zoom)*(sin(on/2)*.5+.5)':" +
    "y='(ih-ih/zoom)*(cos(on/2)*.5+.5)':d=" + rate*2 + ':s=320x180:fps=' + rate;
  const {shots} = await analyzeFinishedVideo(await fixture(t,filter,2));
  assert.equal(shots.length,1);
});

test('a doubled or tripled intermediate frame in a 10 fps dissolve is not a flash cut', async t => {
  const filter = 'testsrc2=size=384x216:rate=10:duration=1[a];smptehdbars=size=384x216:rate=10:duration=1[b];' +
    '[a][b]xfade=transition=fade:duration=0.2:offset=0.8,format=yuv420p';
  const {shots} = await analyzeFinishedVideo(await fixture(t,filter,1.8));
  assert.equal(shots.filter(shot => !shot.transition).length,1);
});

const browserChrome = "drawbox=x=0:y=0:w=iw:h=20:c=0x434343:t=fill," +
  "drawbox=x=0:y=7:w=iw:h=8:c=0xe1e1e1:t=fill," +
  [30,62,128,178,248,270].map(x => 'drawbox=x='+x+':y=3:w=12:h=14:c=0x121212:t=fill').join(',');
const windowGrid = 'color=0x22262c:s=240x240:r=30:d=2,drawgrid=w=30:h=20:t=2:c=0x646c75';
const fields = (rows:number[]) => rows.map((y,i) =>
  "drawbox=x="+(10+i%4*55)+":y="+y+":w=38:h=7:c=0xdedede:t=fill:enable='gte(n,30)'").join(',');
const palePages = (when = 'gte(n,30)') => 'color=0xf6f6f6:s=240x240:r=30:d=2,' +
  Array.from({length:12},(_,i) =>
    "drawbox=x="+(i%2 ? 10 : 140)+":y="+(i*20+2)+":w=30:h=5:c=0x888888:t=fill:enable='not("+when+")'," +
    "drawbox=x="+(i%3 ? 96 : 24)+":y="+(i*20+12)+":w=120:h=5:c=0xbababa:t=fill:enable='"+when+"'").join(',');
const tableCut = windowGrid + ',' + fields([3,25,45,65,85,105,125,145,165,185,205,228]);
const menu = 'drawbox=x=0:y=0:w=iw:h=6:c=black:t=fill,' + Array.from({length:12},
  (_,i) => 'drawbox=x='+i*20+':y=0:w=10:h=6:c=white:t=fill').join(',');
const scrollTable = 'color=0x22262c:s=240x320:r=30:d=2,drawgrid=w=30:h=20:t=2:c=0x646c75,' +
  Array.from({length:16},(_,i) =>
    'drawbox=x='+(10+i%4*55)+':y='+(20*i+5)+':w=38:h=7:c=0x707070:t=fill').join(',');
const terminal = (jump:number) => 'nullsrc=s=240x360:r=30:d=2,' +
  "geq=lum='224-78*lt(mod((floor(X/10)+7)*(floor(Y/10)+3),13),3)':cb=128:cr=128," +
  "crop=240:240:x=0:y='if(lt(n,30),0,"+jump+")'";
const documentScroll = 'nullsrc=s=240x480:r=30:d=2,' +
  "geq=lum='204-48*lt(mod((floor(X/10)+7)*(floor(Y/10)+3),13),3)':cb=128:cr=128," +
  "crop=240:240:x=0:y='max(0,n-30)*8'";
const newDocument = "nullsrc=s=240x240:r=30:d=1," +
  "geq=lum='218-48*lt(mod((floor(X/10)+3)*(floor(Y/10)+7),17),4)':cb=128:cr=128[a];" +
  documentScroll+",trim=start_frame=30,setpts=PTS-STARTPTS[b];[a][b]concat=n=2:v=1:a=0";
const pages = 'nullsrc=s=480x240:r=30:d=2,' +
  "geq=lum='45+mod(floor(X/12)*floor(Y/10),31)+70*lt(X,160)*gte(Y,100)':cb=128:cr=128";
const pageSlide = pages+",crop=240:240:x='if(lt(n,30),0,if(lt(n,32),160,240))':y=0";
const textured = 'nullsrc=s=192x192:r=30:d=2,' +
  "geq=lum='75+40*mod(floor(X/12)+floor(Y/12),2)+2*mod(N,2)':cb=128:cr=128";
for (const [label,filter,starts] of [
  ['a page slides left in two steps', pageSlide, [0]],
  ['a page slides right with side padding', pageSlide+',pad=320:240:40:0,hflip', [0]],
  ['one abrupt horizontal reframing still counts as a cut',
    pages+",crop=240:240:x='if(lt(n,30),0,160)':y=0", [0,30]],
  ['a jump directly to the next page still counts as a cut',
    pages+",crop=240:240:x='if(lt(n,30),0,240)':y=0,pad=320:240:40:0", [0,30]],
  ['two light documents replace detail across the same size viewport', palePages(), [0,30]],
  ['two dark documents replace detail across the same size viewport', palePages()+',negate', [0,30]],
  ['a different document flashes for three frames', palePages('between(n,30,32)'), [0]],
  ['a small pane replaces its contents', palePages()+',crop=120:120:60:60,pad=240:240:60:60:color=0xf6f6f6', [0]],
  ['a full document changes below a fixed menu', palePages()+','+menu, [0]],
  ['a scrollbar appears when the rows in the middle of a table change',
    windowGrid+','+fields([30,45,65,85,105,125,145,165,185,201])+
      ",drawbox=x=230:y=0:w=5:h=240:c=0xaaaaaa:t=fill:enable='gte(n,30)'" +
      ",drawbox=x=235:y=0:w=5:h=240:c=0x777777:t=fill:enable='gte(n,30)'", [0]],
  ['a jump between dark tables changes the header, rows and footer', tableCut, [0,30]],
  ['a jump between light tables changes the header, rows and footer', tableCut+',negate', [0,30]],
  ['rows update below the same header and above the same footer',
    windowGrid+','+fields([30,45,65,85,105,125,145,165,185,201]), [0]],
  ['a full page update keeps a fixed system menu', tableCut+','+menu, [0]],
  ['a full page update keeps a fixed system dock', tableCut+','+menu+',vflip', [0]],
  ['a table redraws in two steps', tableCut+
    ",drawbox=x=24:y=144:w=100:h=10:c=white:t=fill:enable='gte(n,33)'", [0]],
  ['a low-contrast table scrolls one row in a single step',
    scrollTable+",crop=240:240:x=0:y='if(lt(n,30),0,20)'", [0]],
  ['a terminal scrolls a couple of lines at once',terminal(20),[0]],
  ['a terminal scrolls by nearly half a page',terminal(100),[0]],
  ['a terminal scrolls back up',terminal(60)+',reverse',[0]],
  ['a cut from a still document to a scrolling page',newDocument,[0,30]],
  ['a cut from a scrolling page to a still document',newDocument+',reverse',[0,30]],
  ['a still document begins scrolling continuously',documentScroll,[0]],
  ['a subject changes pose in a fixed room', 'nullsrc=s=192x192:r=30:d=2,' +
    "geq=lum='52+36*mod(floor(X/12)+floor(Y/12),2)+6*mod(N,2)':cb=128:cr=128," +
    "drawbox=x=52:y=52:w=88:h=88:c=0xfdfdfd:t=fill:enable='gte(n,30)'",[0,30]],
  ['a cut during continuous fast movement', 'nullsrc=s=192x192:r=30:d=2,' +
    "geq=lum='36+60*gte(N,30)+60*mod(floor((X+N*6)/12)+floor(Y/12),2)':cb=128:cr=128",[0,30]],
  ['a dark frame between two textured views', textured +
    ",drawbox=c=black:t=fill:enable='eq(n,29)',negate=enable='gte(n,30)'",[0,30]],
  ['a dark frame followed by the original view', textured +
    ",drawbox=c=black:t=fill:enable='eq(n,29)'",[0]],
  ['two trailing black frames at the end of the file', textured +
    ",drawbox=c=black:t=fill:enable='gte(n,58)'",[0]],
  ['moving a highlight between adjacent controls on a padded bar','color=black:s=320x180:r=30:d=2,' +
    'drawbox=x=0:y=45:w=320:h=90:c=0xececec:t=fill,' +
    "drawbox=x=112:y=45:w=108:h=90:c=0xd8d8d8:t=fill:enable='lt(n,28)'," +
    "drawbox=x=220:y=45:w=100:h=90:c=0xc42632:t=fill:enable='gte(n,28)'," +
    'drawbox=x=150:y=79:w=22:h=22:c=0x333333:t=3,drawbox=x=42:y=90:w=20:h=3:c=0x333333:t=fill',[0]],
  ['a new canvas and a separate change in a panel title','smptebars=s=320x180:r=30:d=2,' +
    'drawbox=x=72:y=0:w=176:h=180:c=0x243044:t=fill,' +
    "drawbox=x=72:y=24:w=176:h=122:c=white:t=fill:enable='gte(n,25)'," +
    "drawbox=x=4:y=0:w=50:h=8:c=0x595959:t=fill:enable='gte(n,25)'",[0]],
  ['switching tabs below a persistent system menu','color=0xafafaf:s=320x180:r=30:d=2,' +
    "drawbox=c=0x929292:t=fill:enable='gte(n,30)',drawbox=x=0:y=4:w=320:h=12:c=gray:t=fill," +
    "drawbox=x=12:y=4:w=64:h=12:c=white:t=fill:enable='lt(n,30)'," +
    "drawbox=x=76:y=4:w=64:h=12:c=white:t=fill:enable='gte(n,30)'," +
    'drawbox=x=0:y=0:w=320:h=4:c=gray:t=fill,' +
    [50,83,124,172,219,246].map(x => 'drawbox=x='+x+':y=0:w=12:h=4:c=black:t=fill').join(','),[0]],
  ['a dim color cut with a bright patch on one side','color=0x636363:s=320x180:r=30:d=2,' +
    "drawbox=c=0x777777:t=fill:enable='gte(n,20)',drawbox=x=220:y=48:w=100:h=90:c=white:t=fill:enable='gte(n,20)'",[0,20]],
  ['a real cut on a matte while a small corner logo changes','color=black:s=320x180:r=30:d=2,' +
    'drawbox=x=60:y=36:w=200:h=112:c=yellow:t=fill,' +
    "drawbox=x=60:y=36:w=200:h=112:c=blue:t=fill:enable='gte(n,30)'," +
    "drawbox=x=0:y=0:w=34:h=12:c=red:t=fill:enable='gte(n,30)'",[0,30]],
  ['a gameplay cut under a fixed corner HUD','testsrc2=s=320x180:r=30:d=1[a];' +
    'smptebars=s=320x180:r=30:d=1[b];[a][b]concat=n=2:v=1:a=0,' +
    'drawbox=x=0:y=0:w=64:h=18:c=black:t=fill,drawbox=x=8:y=4:w=44:h=8:c=lime:t=fill',[0,30]],
  ['a real cut under a thin HUD across the display','color=0x909090:s=320x180:r=30:d=2,' +
    "drawbox=c=0xadadad:t=fill:enable='gte(n,22)',drawbox=x=0:y=0:w=320:h=4:c=black:t=fill," +
    [50,80,110,140,170,200,230,260].map(x => 'drawbox=x='+x+':y=0:w=8:h=4:c=lime:t=fill').join(','),[0,22]],
  ['a real inset cut with a fixed watermark and a changing corner badge','color=black:s=320x180:r=30:d=2,' +
    'drawbox=c=yellow:x=55:y=30:w=210:h=120:t=fill,drawbox=x=132:y=0:w=50:h=18:c=white:t=fill,' +
    "drawbox=c=blue:x=55:y=30:w=210:h=120:t=fill:enable='gte(n,28)'," +
    "drawbox=x=0:y=0:w=28:h=14:c=lime:t=fill:enable='gte(n,28)'",[0,28]],
  ['a dim off-center cut between two solid graphics','color=0x202020:s=320x180:r=30:d=2,' +
    "drawbox=c=0x373737:x=114:y=30:w=206:h=122:t=fill:enable='gte(n,15)'," +
    "drawbox=x=160:y=30:w=150:h=122:c=0x646464:t=fill:enable='gte(n,15)'",[0,15]],
  ['a window opens over a smooth gradient wallpaper','nullsrc=s=320x180:r=30:d=2,' +
    "geq=lum='30+X*0.32+Y*0.12':cb=128:cr=128,drawbox=x=55:y=30:w=210:h=120:c=white:t=fill:enable='gte(n,30)'",[0]],
  ['a real cut in a two-tone letterbox','color=black:s=320x180:r=30:d=2,' +
    'drawbox=c=white:x=0:y=0:w=320:h=17:t=fill,drawbox=c=yellow:x=48:y=26:w=224:h=130:t=fill,' +
    "drawbox=c=blue:x=48:y=26:w=224:h=130:t=fill:enable='gte(n,30)'",[0,30]],
  ['two unrelated pale forms with both highlights and shadows','color=0xf0f0f0:s=320x180:r=30:d=2,' +
    "drawgrid=w=46:h=22:t=6:c=0xd3d3d3:enable='lt(n,30)'," +
    "drawgrid=w=38:h=28:t=8:c=0xcccccc:enable='gte(n,30)'," +
    "drawbox=x=18:y=14:w=264:h=8:c=0x707070:t=fill:enable='gte(n,30)'",[0,30]],
  ['a real cut between padded windows with a brightness reversal in the middle','color=0x616161:s=288x180:r=30:d=2,' +
    "drawbox=x=90:y=50:w=108:h=65:c=white:t=fill,drawbox=c=0xf4f4f4:t=fill:enable='gte(n,30)'," +
    "drawbox=x=70:y=54:w=142:h=72:c=0x525252:t=fill:enable='gte(n,30)',pad=320:180:16:0",[0,30]],
  ['a dialog over a textured page still counts as one padded window','color=0xf3f3f3:s=288x180:r=30:d=2,' +
    "drawgrid=w=49:h=14:t=3:c=0xaaaaaa,drawbox=c=black@.36:t=fill:enable='gte(n,14)'," +
    "drawbox=x=89:y=62:w=110:h=54:c=white:t=fill:enable='gte(n,14)',pad=320:180:16:0",[0]],
  ['a dialog dims only the page area in a desktop browser','color=0xf9f9f9:s=320x180:r=30:d=2,' +
    "drawgrid=w=59:h=13:t=2:c=0xaaaaaa,drawbox=c=black@.36:t=fill:enable='gte(n,20)'," +
    "drawbox=x=60:y=42:w=200:h=115:c=0xececec:t=fill:enable='gte(n,20)',"+browserChrome,[0]],
  ['a tab changes inside the same browser','color=0xf7f7f7:s=320x180:r=30:d=2,' +
    "drawgrid=w=45:h=11:t=2:c=0x909090,drawbox=c=0xe5e5e5:t=fill:enable='gte(n,20)'," +
    "drawbox=x=25:y=39:w=125:h=100:c=0xa0a0a0:t=fill:enable='gte(n,20)',"+browserChrome,[0]],
  ['a cut changes the browser toolbar','color=0xf7f7f7:s=320x180:r=30:d=2,' +
    "drawgrid=w=45:h=11:t=2:c=0x909090,"+browserChrome+",drawbox=c=0x404040:t=fill:enable='gte(n,20)'",[0,20]],
  ['a real cut keeps a small watermark above the picture','color=0xf0f0f0:s=320x180:r=30:d=2,' +
    "drawbox=c=blue:t=fill:enable='gte(n,20)',drawbox=y=0:w=iw:h=20:c=black:t=fill," +
    "drawbox=x=140:y=0:w=40:h=18:c=white:t=fill",[0,20]],
  ['a new window over a textured desktop', 'smptebars=s=320x180:r=30:d=2,' +
    "drawbox=x=48:y=20:w=208:h=130:c=white:t=fill:enable='gte(n,23)'",[0]],
  ['a dialog dims the page until a new view replaces it','color=0xf3f3f3:s=320x180:r=30:d=2,' +
    "drawgrid=w=49:h=14:t=3:c=0xaaaaaa,drawbox=c=black@.36:t=fill:enable='gte(n,14)'," +
    "drawbox=x=105:y=62:w=110:h=54:c=white:t=fill:enable='gte(n,14)',drawbox=c=blue:t=fill:enable='gte(n,48)'",[0,48]],
  ['real inset cuts inside a matte', 'color=black:s=320x180:r=30:d=2,' +
    "drawbox=x=48:y=20:w=208:h=130:c=yellow:t=fill,drawbox=x=48:y=20:w=208:h=130:c=blue:t=fill:enable='gte(n,30)'",[0,30]],
  ['a loading dialog dimming a page for eight frames','color=0xf1f1f1:s=320x180:r=30:d=2,' +
    "drawbox=c=black@.28:t=fill:enable='between(n,25,32)',drawbox=x=125:y=80:w=70:h=26:c=white:t=fill:enable='between(n,25,32)'",[0]],
  ['a real cut away and back after eight frames','color=0xf1f1f1:s=320x180:r=30:d=2,' +
    "drawbox=c=0x999999:t=fill:enable='between(n,25,32)'",[0,25,33]],
  ['a side menu opening over a desktop','color=0x456490:s=320x180:r=30:d=2,' +
    "drawbox=x=0:y=18:w=112:h=162:c=0xcababa:t=fill:enable='gte(n,30)'",[0]],
  ['a light browser loading a mostly white form','color=0xd4d4d4:s=320x180:r=30:d=2,' +
    "drawbox=c=0xf3f3f3:t=fill:enable='gte(n,30)',drawbox=x=115:y=40:w=90:h=10:c=black:t=fill:enable='gte(n,30)'",[0]],
  ['a dark view loading its toolbar','color=0x292929:s=320x180:r=30:d=2,' +
    "drawbox=c=0x101010:t=fill:enable='gte(n,30)',drawbox=x=40:y=20:w=17:h=25:c=white:t=fill:enable='gte(n,30)'",[0]],
  ['an actual cut between light solid backgrounds','color=0xd4d4d4:s=320x180:r=30:d=2,' +
    "drawbox=c=0xf3f3f3:t=fill:enable='gte(n,30)'",[0,30]],
] as const) test(label,async t => {
  const {shots} = await analyzeFinishedVideo(await fixture(t,filter,2));
  assert.deepEqual(shots.map(shot => shot.fromFrame),starts);
});

for (const [label,colors,starts] of [
  ['a color montage before a revision',['lime','yellow','gray','orange','black'],[0,8,11,14,18]],
  ['a deliberate gray hold between complementary colors',['lime','yellow','gray','blue','black'],[0,8,11,14,18]],
  ['a stepped fade through the same gray',['0x101010','0x454545','0x808080','0xb0b0b0','0xefefef'],[0]],
] as const) test(label,async t => {
  const filter = ['color=black:s=192x108:r=30:d=1',...colors.map((color,i) =>
    'drawbox=c=' + color + ":t=fill:enable='gte(n," + [0,8,11,14,18][i] + ")'"),
    'drawbox=x=78:y=38:w=28:h=28:c=magenta:t=fill'].join(',');
  const {shots} = await analyzeFinishedVideo(await fixture(t,filter,1));
  assert.deepEqual(shots.map(shot => shot.fromFrame),starts);
});

for (const length of [1,2,3,4]) test('a flash over moving footage lasting ' + length + ' frames is one shot', async t => {
  const filter = "testsrc2=s=320x180:r=30:d=2,drawbox=w=iw:h=ih:c=white:t=fill:enable='between(n,24," + (23 + length) + ")'";
  const result = await analyzeFinishedVideo(await fixture(t, filter, 2));
  assert.equal(result.shots.length, 1);
});

for (const [label,middle,last,starts] of [
  ['a staged reveal settles into the new picture','501010','508c10',[0,30]],
  ['a short blend is not a hard cut','262626','505050',[0]],
  ['a flash returns to the previous image','505050','101010',[0]],
  ['two distinct abrupt changes survive','ffffff','ff0000',[0,30,32]],
] as const) test(label,async t => {
  const filter = 'color=0x101010:s=320x180:r=30:d=2,drawbox=w=iw:h=ih:c=0x' + middle +
    ":t=fill:enable='between(n,30,31)',drawbox=w=iw:h=ih:c=0x" + last + ":t=fill:enable='gte(n,32)'";
  const {shots} = await analyzeFinishedVideo(await fixture(t,filter,2));
  assert.deepEqual(shots.map(shot => shot.fromFrame),starts);
});

test('the local storyboard covers every shot while approved stills are exact and bounded', async t => {
  const reference = await analyzeFinishedVideo(await fixture(t,ramp,3));
  const storyboard = toStoryboard(reference);
  assert.equal(storyboard.audio,'silent');
  assert.deepEqual(storyboard.onsets,[]);
  assert.deepEqual(storyboard.shots.map(shot => shot.sampleFrame),[7,37,75]);
  assert.ok(storyboard.shots.every(shot => shot.palette.length && shot.confidence > 0 && shot.confidence <= 1));
  assert.notEqual(storyboard.shots[0].palette[0],storyboard.shots[1].palette[0]);
  assert.deepEqual(selectedSampleTimes(storyboard,[]),[]);
  assert.deepEqual(selectedSampleTimes(storyboard,[75,7]),[75/30,7/30]);
  assert.deepEqual(selectedSampleTimes(storyboard,[0,74,89]),[0,74/30,89/30]);
  for (const frames of [[7,7],[90],[-1],[.5],[NaN],new Array<number>(1)]) {
    assert.throws(() => selectedSampleTimes(storyboard,frames),InvalidStoryboard);
  }
});

test('motion coverage respects short shots and spends the remaining frames on longer movements',()=>{
  const board = (lengths:number[])=>{
    let end=0;
    return toStoryboard({fps:30,shots:lengths.map(frames=>({
      fromFrame:(end+=frames)-frames,frames,brightness:0,chroma:0,warmth:0,motion:0,
    }))});
  };
  const short = board([1,2,3]);
  assert.deepEqual(storyboardStills(short,'motion'),[0,1,2,3,4,5]);
  const film = board([...Array(15).fill(3),200]);
  const selection = storyboardStills(film,'motion');
  assert.equal(selectedSampleTimes(film,selection).length,maxReferenceStills);
  assert.ok(selection.every((frame,i)=>!i || frame>selection[i-1]));
  for (const shot of film.shots) {
    assert.ok([shot.fromFrame,shot.sampleFrame,shot.fromFrame+shot.frames-1].every(f=>selection.includes(f)));
  }
  const long = board(Array(200).fill(1));
  const spread = storyboardStills(long,'shots');
  assert.equal(spread.length,maxReferenceStills);
  assert.equal(spread[0],0);
  assert.equal(spread.at(-1),199);
  assert.throws(()=>selectedSampleTimes(long,[...spread,2]),InvalidStoryboard);
});

test('corrected boundaries remeasure both sides and leave the original result intact', async t => {
  const input = await fixture(t,ramp,3);
  const original = await analyzeFinishedVideo(input);
  const merged = await analyzeFinishedVideo({...input,starts:correctBoundaries(original,{type:'merge',fromFrame:15})});
  assert.deepEqual(merged.shots.map(shot => shot.frames),[60,30]);
  assert.notEqual(merged.shots[0].warmth,original.shots[0].warmth);
  assert.deepEqual(merged.shots[1],original.shots[2]);
  const split = await analyzeFinishedVideo({...input,starts:correctBoundaries(merged,{type:'split',frame:15})});
  assert.deepEqual(split,original);
  assert.deepEqual(correctBoundaries(split,{type:'move',fromFrame:15,frame:59}),[0,59,60]);
  assert.deepEqual(original.shots.map(shot => shot.fromFrame),[0,15,60]);
  for (const frame of [NaN,-1,0,.9,15,60,90]) {
    assert.throws(() => correctBoundaries(original,{type:'split',frame}),InvalidStoryboard);
  }
  for (const frame of [0,60,61,90]) {
    assert.throws(() => correctBoundaries(original,{type:'move',fromFrame:15,frame}),InvalidStoryboard);
  }
  assert.throws(() => correctBoundaries(original,{type:'merge',fromFrame:0}),InvalidStoryboard);
  await assert.rejects(analyzeFinishedVideo({...input,starts:[0,61,60]}),InvalidStoryboard);
});

for (const [name,sound] of [
  ['silence', 'anullsrc=r=48000:cl=mono:d=2'],
  ['sustained tone', 'sine=frequency=1200:sample_rate=48000:duration=2'],
] as const) test('no spurious beats in ' + name, async t => {
  const reference = await analyzeFinishedVideo(await fixture(t,'color=blue:s=320x180:r=30:d=2',2,sound));
  assert.equal(reference.audio,name === 'silence' ? 'silent' : 'present');
  assert.deepEqual(reference.onsets.filter(frame => frame > 0),[]);
});

test('the audio envelope returns only the timing of the eight opening ticks', async t => {
  const windows = opening.slice(1).map(frame => 'between(t,' + frame + '/30,' + frame + '/30+0.012)').join('+');
  const sound = "aevalsrc='0.4*sin(2*PI*1800*t)*(" + windows + ")':s=48000:d=1.1";
  const reference = await analyzeFinishedVideo(await fixture(t,'color=blue:s=320x180:r=30:d=1.1',1.1,sound));
  assert.equal(reference.audio,'present');
  assert.equal(reference.onsets.length,8);
  assert.ok(reference.onsets.every((frame,i) => Math.abs(frame-opening[i+1]) <= 1));
  assert.doesNotMatch(JSON.stringify(reference),/Private|\.mp4|pcm|waveform|metadata|subtitle/i);
});

for (const [easing,expression] of [
  ['linear','t*30/29'],
  ['ease-in','pow(t*30/29,2)'],
  ['ease-out','1-pow(1-t*30/29,2)'],
  ['ease-in-out','pow(t*30/29,2)*(3-2*t*30/29)'],
] as const) test('measure ' + easing + ' subject movement separately from the camera', async t => {
  const filter = 'color=0x181818:s=384x216:r=30:d=1[bg];color=yellow:s=48x36:r=30:d=1[fg];' +
    "[bg][fg]overlay=x='24+220*(" + expression + ")':y=90";
  const {shots} = await analyzeFinishedVideo(await fixture(t,filter,1));
  assert.equal(shots.length,1);
  assert.equal(shots[0].camera,undefined);
  const track = shots[0].subjects[0].track!;
  assert.equal(track.easing,easing);
  assert.equal(track.poses[0].frame,0);
  assert.equal(track.poses.at(-1)!.frame,29);
  for (const pose of track.poses) {
    const t = pose.frame / 29;
    const progress = {'linear':t, 'ease-in':t*t, 'ease-out':t*(2-t), 'ease-in-out':t*t*(3-2*t)}[easing];
    assert.ok(Math.abs(pose.x-(48+220*progress)/384) < .03);
    assert.ok(Math.abs(pose.y-.5) < .03);
    assert.ok(Math.abs(pose.scale-1) < .12);
  }
});

test('an expanding shape is distinct from a camera push', async t => {
  const filter = "nullsrc=s=384x384:r=30:d=1,geq=lum='if(lte(max(abs(X-192),abs(Y-192)),40+N),235,16)':cb=128:cr=128";
  const {shots} = await analyzeFinishedVideo(await fixture(t,filter,1));
  const shape = shots[0].subjects[0];
  assert.equal(shots.length,1);
  assert.equal(shots[0].camera,undefined);
  assert.ok(shape.track);
  for (const pose of shape.track.poses) {
    assert.ok(Math.abs(pose.scale-(40+pose.frame)/40) < .15);
    assert.ok(Math.abs(pose.x-.5)<.03 && Math.abs(pose.y-.5)<.03);
  }
});

for (const [curve,formula] of [
  ['linear','on/44'],
  ['ease-in','pow(on/44,2)'],
  ['ease-out','1-pow(1-on/44,2)'],
  ['ease-in-out','pow(on/44,2)*(3-2*on/44)'],
] as const) test('a fixed mark stays centered during a ' + curve + ' pan', async t => {
  const filter = 'testsrc2=size=576x864:rate=1:duration=1,drawgrid=w=82:h=75:t=4:c=white@0.7,' +
    "zoompan=z=1.16:x='(iw-iw/zoom)*(" + formula + ")':y='ih/2-ih/zoom/2':d=45:s=288x432:fps=30," +
    'drawbox=x=120:y=192:w=48:h=48:c=0xf78312:t=fill';
  const {shots} = await analyzeFinishedVideo(await fixture(t,filter,1.5));
  const shot = shots[0];
  assert.ok(shot.camera);
  assert.equal(shot.camera.easing,curve);
  assert.ok(shot.camera.poses.at(-1)!.x < shot.camera.poses[0].x-.1);
  const mark = shot.subjects.find(({x,y,width,height}) => Math.abs(x+width/2-.5)<.03 && Math.abs(y+height/2-.5)<.03);
  assert.equal(mark?.track?.easing,'still');
  assert.ok(mark?.track?.poses.every(pose => Math.abs(pose.x-.5)<.03 && Math.abs(pose.y-.5)<.03));
});

test('a flattened MP4 yields ordered shot timing and estimated grades without filenames or metadata', async t => {
  const input = await fixture(t, ramp, 3);
  const result = await analyzeFinishedVideo(input);
  assert.equal(result.kind, 'file');
  assert.deepEqual(result.shots.map(shot => shot.frames / result.fps), [.5, 1.5, 1]);
  assert.deepEqual(result.shots.map(shot => shot.effects?.look?.type), ['warm', 'cool', 'mono']);
  const times = sampleTimes(result);
  assert.ok(times.length > 2 && times.length <= 6);
  assert.deepEqual([...new Set(times)].sort((a, b) => a - b), times);
  assert.ok(times[0] < .5 && times.at(-1)! > 2 && times.at(-1)! < 3);
  assert.doesNotMatch(JSON.stringify(referenceSummary(result)), /private|mp4|file:|\.mov|src"|metadata|path"/i);

  const before: EditDoc = {...emptyEdit(), style:'pixel', fps:30, texts:[
    {id:'quote', kind:'caption', clip:'clip2', font:'Caveat', text:'Original words', follow:{type:'highlight', at:[0,.7]}},
  ], clips:[0,1,2].map(i => ({id:'clip' + i, src:'raw/me.mov', in:1, out:5, speed:2, volume:.7,
    effects:{move:{type:'push-in'}, over:[{type:'grain'}]} }))};
  const proposal = (parts?: string[]) => planEdit({before, reference:result, media:[], selection:null,
    operations:[{op:'matchReference', parts}], policy:'Hybrid'})!;
  const appearance = proposal();
  assert.deepEqual(appearance.after.clips.map(clip => clip.out), [5,5,5]);
  assert.equal(appearance.after.style, before.style);
  assert.deepEqual(appearance.after.texts, before.texts);
  assert.equal(appearance.automatic, false);
  const matched = proposal(['shots','pacing']).after;
  assert.deepEqual(matched.clips.map(clip => clip.out), [2,4,5]);
  assert.deepEqual(matched.clips.map(clip => clip.effects?.look?.type), ['warm','cool','mono']);
  matched.clips.forEach((clip, i) => assert.deepEqual(clip, {...before.clips[i], out:clip.out,
    effects:{...before.clips[i].effects, look:result.shots[i].effects?.look}}));
  assert.deepEqual(matched.texts, before.texts);
  assert.deepEqual(proposal(['pacing']).after.clips.map(clip => clip.effects), before.clips.map(clip => clip.effects));
});

for (const [label, filter] of [
  ['one-frame flash', 'color=c=0xb07b55:s=144x256:d=2:r=30,drawbox=w=iw:h=ih:c=white:t=fill:enable=eq(n\\,24)'],
  ['three-frame flash', 'color=c=0xb07b55:s=144x256:d=2:r=30,drawbox=w=iw:h=ih:c=white:t=fill:enable=between(n\\,24\\,26)'],
  ['caption-sized overlay', 'color=c=blue:s=144x256:d=2:r=30,drawbox=x=12:y=180:w=120:h=24:c=white:t=fill:enable=between(t\\,.4\\,1.4)'],
  ['steady motion', 'testsrc2=s=144x256:d=2:r=30'],
  ['fade from black', 'color=c=white:s=144x256:d=2:r=30,fade=in:d=1'],
  ['fade to black', 'testsrc2=s=144x256:d=2:r=30,fade=out:st=1.6:d=0.4'],
  ['fade into the same scene', 'color=c=0x3879af:s=144x256:d=1:r=30,fade=out:st=0.8:d=0.2[a];' +
    'color=c=0x3879af:s=144x256:d=1:r=30,fade=in:d=0.2[b];[a][b]concat=n=2:v=1:a=0'],
] as const) test(label + ' does not create false hard cuts', async t => {
  const result = await analyzeFinishedVideo(await fixture(t, filter, 2));
  assert.equal(result.shots.length, 1);
  assert.equal(result.shots[0].frames, result.fps * 2);
  assert.equal(result.shots[0].effects?.move, undefined);
});

for (const [label, filter] of [
  ['moving subject', 'color=gray:s=288x432:d=2:r=30[bg];testsrc2=s=120x90:d=2:r=30[subject];[bg][subject]overlay=x=30+t*60:y=150'],
  ['grain', 'color=gray:s=288x432:d=2:r=30,noise=alls=80:allf=t'],
  ['fluctuating exposure', 'testsrc2=s=288x432:d=2:r=30,eq=brightness=.08*sin(t*4):eval=frame'],
  ['jump in framing', 'testsrc2=s=576x864:r=1:d=1,zoompan=z=1.16:x=if(lt(on\\,31)\\,0\\,50):y=50:d=60:s=288x432:fps=30'],
] as const) test(label + ' is insufficient evidence for a smooth camera move', async t => {
  const result = await analyzeFinishedVideo(await fixture(t, filter, 2));
  assert.ok(result.shots.every(shot => !shot.effects?.move));
});

for (const [filterName, type] of [
  ['fadeblack','dip-black'], ['fadewhite','dip-white'], ['fade','dissolve'],
] as const) {
  test('recognize ' + type + ' between different shots and apply it only where requested', async t => {
    const filter = 'testsrc2=size=288x512:rate=30:duration=2[a];testsrc2=size=288x512:rate=30:duration=2,hflip[b];' +
      '[a][b]xfade=transition=' + filterName + ':duration=0.4:offset=1.6,format=yuv420p';
    const reference = await analyzeFinishedVideo(await fixture(t, filter, 3.6));
    assert.equal(reference.shots.length, 2);
    const incoming = reference.shots[1];
    assert.ok(Math.abs(incoming.fromFrame - 48) <= 1);
    assert.equal(incoming.transition?.type, type);
    assert.ok(Math.abs(incoming.transition!.dur! - .4) <= 1 / 30);
    assert.ok(sampleTimes(reference).every(time => time < 1.6 || time >= 2));
    const clips = ['first','next','last'].map(id => ({id, src:'raw/other.mp4', in:0, out:2}));
    const before = {...emptyEdit(), clips, texts:[]};
    const propose = (parts: string[]) => planEdit({before, reference, media:[], selection:null, policy:'Hybrid',
      operations:[{op:'matchReference', parts}]});
    assert.deepEqual(propose(['transitions'])!.after.clips, [clips[0], {...clips[1], transition:incoming.transition}, clips[2]]);
    assert.ok(!propose(['shots'])?.after.clips.some(clip => clip.transition));
  });
}

test('an interrupted or unreadable file produces no partial style', async t => {
  const input = await fixture(t, ramp, 3);
  await assert.rejects(analyzeFinishedVideo({...input, signal:AbortSignal.abort()}), {name:'AbortError'});
  const controller = new AbortController();
  const pending = analyzeFinishedVideo({...input,signal:controller.signal});
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal((await analyzeFinishedVideo(input)).shots.length,3);
  await fs.truncate(input.file, 10);
  await assert.rejects(analyzeFinishedVideo(input));
});

test('off-center type positions retain geometry alone and reject invalid boxes', () => {
  const detection = {x:.0731,y:.29,width:.25,height:.03,confidence:.84,ink:[7,8,9],count:12,text:'Private words'};
  const boxes = typeRegions([detection,{...detection,x:NaN},{...detection,y:1},{...detection,width:-.2}]);
  assert.deepEqual(boxes,[{x:.073,y:.29,width:.25,height:.03,confidence:.84}]);
});

test('a recurring caption band yields only geometry and consistent ink, never one-off or conflicting detections', () => {
  const row = {y:.56, height:.03, ink:[245,250,245], text:'Private words'};
  const heading = {...row,y:.27};
  assert.equal(repeatedCaption([[row, row], [heading], [], []]), undefined);
  assert.equal(repeatedCaption([[row], [row], [], [], [], []]), undefined);
  assert.deepEqual(repeatedCaption([[heading,row],[],[{...row, y:.561}],[row]]), {height:.03,y:.556,color:'#f5faf5'});
  assert.deepEqual(repeatedCaption([[row],[{...row,ink:[0,0,0]}]]), {height:.03,y:.556});
});

test('word fragments can corroborate full centered lines on busy footage without setting their color or placement', () => {
  const line = {y:.546, height:.029, ink:[251,252,251]};
  const fragment = {y:.546, height:.023, partial:true, ink:[0,0,0]};
  const frames = [[{y:.52, height:.08}], [line], [fragment], [{...line,height:.023}], [fragment]];
  assert.deepEqual(repeatedCaption(frames), {y:.542, height:.029, color:'#fbfcfb'});
  assert.equal(repeatedCaption([[line], [fragment], [fragment], [fragment]]), undefined);
  assert.equal(repeatedCaption([[line], [line], [{...fragment, y:.37}], [], []]), undefined);
});

for (const [type, z, x, y] of [
  ['pan-right', '1.16', '(iw-iw/zoom)*on/44', 'ih/2-ih/zoom/2'],
  ['pan-left', '1.16', '(iw-iw/zoom)*(1-on/44)', 'ih/2-ih/zoom/2'],
  ['pan-up', '1.16', 'iw/2-iw/zoom/2', '(ih-ih/zoom)*(1-on/44)'],
  ['pan-down', '1.16', 'iw/2-iw/zoom/2', '(ih-ih/zoom)*on/44'],
  ['push-in', '1+0.16*on/44', 'iw/2-iw/zoom/2', 'ih/2-ih/zoom/2'],
  ['pull-out', '1.16-0.16*on/44', 'iw/2-iw/zoom/2', 'ih/2-ih/zoom/2'],
] as const) {
  test('a smooth ' + type + ' in a rendered file can be matched independently of its color', async t => {
    const filter = 'testsrc2=size=576x864:rate=1:duration=1,drawgrid=w=82:h=75:t=4:c=white@0.7,' +
      `zoompan=z='${z}':x='${x}':y='${y}':d=45:s=288x432:fps=30,drawbox=x=75:y=320:w=138:h=16:c=white:t=fill`;
    const reference = await analyzeFinishedVideo(await fixture(t, filter, 1.5));
    assert.equal(reference.shots.length, 1);
    const move = reference.shots[0].effects?.move;
    assert.equal(move?.type, type);
    assert.ok(move && (move.amount ?? 1) >= .75);
    const clip = {id:'one', src:'raw/other.mp4', in:0, out:3, effects:{look:{type:'warm'}, move:{type:'handheld'}}} as const;
    const before = {...emptyEdit(), clips:[clip], texts:[]};
    const proposal = planEdit({before, reference, media:[], selection:null, policy:'Hybrid',
      operations:[{op:'matchReference',parts:['motion']}]})!;
    assert.equal(proposal.automatic, false);
    assert.deepEqual(proposal.after.clips, [{...clip, effects:{...clip.effects, move}}]);
  });
}

for (const rate of ['15','25','30000/1001','50']) {
  test('noisy landscape montage at ' + rate + ' fps keeps every hard cut within one analysis frame', async t => {
    const fps = rate === '30000/1001' ? 30000 / 1001 : Number(rate);
    const segments: [string, number, string?][] = [
      ['smptehdbars',.77], ['rgbtestsrc',1.47], ['gradients',.55,':c0=0x65baaf:c1=0x18304e:speed=.08:seed=1'],
      ['testsrc',1.22], ['smptebars',.45], ['gradients',1.63,':c0=0x61212b:c1=0xb99594:speed=.04:seed=2'],
      ['testsrc2',1.07], ['rgbtestsrc',.92],
    ];
    const starts: number[] = [];
    let total = 0;
    const sources = segments.map(([name, seconds, options = ''], i) => {
      starts.push(total / fps);
      const frames = Math.round(seconds * fps);
      total += frames;
      return name + '=s=384x216:r=' + rate + options + ',trim=end_frame=' + frames +
        ',setpts=PTS-STARTPTS,setsar=1,format=yuv420p[v' + i + ']';
    });
    const filter = sources.join(';') + ';' + sources.map((_,i) => '[v' + i + ']').join('') +
      'concat=n=8:v=1:a=0,noise=alls=6:allf=t,drawbox=x=92:y=152:w=184:h=14:c=white:t=fill:enable=between(t\\,1.85\\,3.12)';
    const result = await analyzeFinishedVideo(await fixture(t, filter, total / fps));
    assert.equal(result.shots.length, starts.length);
    assert.ok(result.shots.every(shot => !shot.effects?.move));
    result.shots.forEach((shot, i) => assert.ok(Math.abs(shot.fromFrame - starts[i] * result.fps) <= 1 + 1e-6));
  });
}
