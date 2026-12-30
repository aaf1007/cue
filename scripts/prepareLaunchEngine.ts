// Package a local checkout. Only the reviewed modules are bundled. No upstream
// programs run during preparation, including install scripts and build configs.
import {createHash} from 'node:crypto';
import {constants, promises as fs} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

export const launchPin = '5c9de60baca51136548053dd3eb51c107647adef';
const checksums = {
  'engine/color.js':'542899651b70816bd2abfbd563ebc386c1f0b40e9335a244562aba8fb74d2191',
  'engine/core.js':'7b62b6ea499fcdf6eb18731e23d49eeb76f8e5aa46ef196c9454f7a814abdb7b',
  'engine/scenes2.js':'0111ca8246524d1c3fa41cde017f357edeb71033a4cbc2c3234bc93f85c694ae',
  'SKILL.md':'9ce93f3d16ed8e1b5a82586d505150c23f78cc3de751c31421ab19df97d6c4b2',
  'references/art.md':'94583334a14f2a208eb42792a381e2e34f1d68956c0462c43a3da42c3b9eaaea',
  'references/brand.md':'17ee6e42b2e2b17105e49a3f2c9d91a3f7cbbc544a7749f22c787fadba0b040c',
  'references/interview.md':'e74cbbbd17dbc930a41a2ff8a56c486c975e228149ae1e6cd27efbe4120e67b3',
  'references/scenes.md':'9289c440853646b518dd496284a61da8bf1fcf847fb317f854ea00a7ff47ff61',
  'references/taste.md':'7eafeb47609a0078b588f3f7c3636baf2eb724b8298a5907dd921ec4dbd636fc',
  'references/worlds.md':'327829237ca0fb2dc9896e602e61997d97835ac422e7f9aca21996ba8580e18a',
  'LICENSE':'f51991651aadbdac5c4d24dde548092af83b1b55deb13efa8394e604babe433a',
};

async function verified(root:string, name:string, digest:string):Promise<string> {
  const file = name==='LICENSE' ? path.join(root,name) : path.join(root,'skills/launch-video',name);
  if (await fs.realpath(file)!==file) throw new Error('Choose a checkout without links.');
  const handle = await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size>128*1024) throw new Error('Unexpected launch file.');
    const bytes = await handle.readFile();
    if (createHash('sha256').update(bytes).digest('hex')!==digest) {
      throw new Error('Expected '+name+' from launch-video at '+launchPin+'.');
    }
    return bytes.toString('utf8');
  } finally {
    await handle.close();
  }
}

// Guest-side bridge for four stock scene builders. Only their drawing calls
// and animation callbacks cross into the native layer representation.
const bridge = String.raw`
import {SCENES,rng,C} from './core.js';
import './scenes2.js';
export default function draw({width:W,height:H,frames,fps,shot,count,seed,brand,copy,accent,pictures}) {
  const cx=W/2, cy=H/2, u=Math.min(W,H)/1080, size=152*u;
  const r=rng(seed+shot), dark='#152436', light='#fff9ec';
  const colours=[accent,'#ffc951','#fd8369','#74cbba','#7186ef'];
  const g=colours[(shot+seed)%colours.length];
  const layers=[], updates=[], elements=[];
  const scene=shot===count && count>1 ? 'front-page' : ['bars','film-strip','card'][(shot-1)%3];
  const S={W,H,u,cx,cy,r,g,hand:{shape:'soft'},M:{w:size,h:size},B:{name:brand,lines:[copy||brand]},
    P:{main:accent,dark,light,deep:C.mix(dark,accent,.4),others:colours.slice(1),colours},
    things:pictures.filter(id=>id!=='logo').map(id=>({id,img:{naturalWidth:1,naturalHeight:1}})),
    on:fn=>updates.push(fn),markOn:color=>S.seat=color,
    layer:({transformOrigin,transform}={})=>{
      const [x,y]=(transformOrigin||'0 0').split(' ').map(parseFloat);
      return add({type:'group',layers:[],x,y,rotate:transform?parseFloat(transform.slice(7)):0});
    },
    box:(left,top,width,height,fill,rx=0,{border}={})=>add({type:'rect',x:left+width/2,y:top+height/2,
      width,height,rx,fill,...(border&&{strokeWidth:parseFloat(border),stroke:border.split(' ').pop()})}),
    text:(text,{x,cy,base,size,color,max})=>{
      if (max) size=Math.min(size,max/(.7*text.length));
      return add({type:'text',text,x,y:cy??base-.35*size,size:Math.max(1,size),fill:color,weight:700});
    },
    place:(thing,width,x,y)=>add({type:'image',src:thing.id,width,height:width,x,y}),
  };
  function add(layer) {
    const parent=S.into?.layer;
    if (parent) {layer.x-=parent.x;layer.y-=parent.y;}
    layer.id='launch-'+elements.length;
    (parent?.layers??layers).push(layer);
    const element={layer,style:{}};
    elements.push(element);
    return element;
  }
  SCENES[scene].build(S);
  const steps=Math.min(frames,48);
  for(let i=0;i<steps;i++){
    const frame=steps===1?0:Math.round(i*(frames-1)/(steps-1));
    for(const fn of updates) fn(frame/fps,frame,frame/frames);
    for(const {style:{transform},layer} of elements){
      if(!transform) continue;
      if(transform==='rotate(180deg)') {layer.rotate=180;continue;}
      if(!transform.startsWith('translateY(')) throw Error();
      const y=layer.y+parseFloat(transform.slice(11));
      (layer.keys??=[]).push({at:frame/Math.max(1,frames-1),y:Math.round(y*100)/100});
    }
  }
  const mark={id:'mark',x:cx,y:cy};
  layers.push(pictures.includes('logo') ? {...mark,type:'image',src:'logo',width:size,height:size}
    : {...mark,type:'text',text:[...brand][0],size,weight:800,fill:C.lum(S.seat)>.3?dark:light});
  return {name:'Launch / '+scene,background:g,layers};
}
`;

export async function launchFiles(checkout:string):Promise<Map<string,string>> {
  const root = await fs.realpath(checkout);
  const files = new Map<string,string>();
  const modules = new Map<string,string>();
  for (const [name,digest] of Object.entries(checksums)) {
    const text = await verified(root,name,digest);
    if (name.startsWith('engine/')) modules.set('./'+path.basename(name),text);
    else files.set(name,text);
  }
  const result = await build({stdin:{contents:bridge},bundle:true,format:'iife',globalName:'launch',
    minify:true,write:false,platform:'neutral',plugins:[{name:'pinned-modules',setup(builder) {
      builder.onResolve({filter:/.*/},({path})=>{
        if (!modules.has(path)) throw new Error('Unexpected launch module.');
        return {path,namespace:'pinned'};
      });
      builder.onLoad({filter:/.*/,namespace:'pinned'},({path})=>({contents:modules.get(path)!}));
    }}]});
  const notice = '/* launch-video @ '+launchPin+'\n'+files.get('LICENSE')+'*/\n';
  const source = notice+'input=>{'+result.outputFiles[0].text+'\nreturn launch.default(input)}';
  const engine = {id:'launch-stock',api:1,version:'1.0.0',permissions:['brand','pictures'],operation:'render-shot',source};
  files.set('cue-engine.json',JSON.stringify(engine));
  return files;
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const [checkout,destination] = process.argv.slice(2);
  if (!checkout || !destination) throw new Error('Provide a pinned checkout and a new output folder.');
  const files = await launchFiles(checkout);
  await fs.mkdir(destination,{mode:0o700});
  await fs.mkdir(path.join(destination,'references'),{mode:0o700});
  for (const [name,text] of files) await fs.writeFile(path.join(destination,name),text,{flag:'wx',mode:0o600});
}
