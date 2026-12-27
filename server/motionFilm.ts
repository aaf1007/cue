import {backgroundRequest, isLaunchFilm, motionSize, resolveTarget, type MotionBrief, type MotionProposal} from '../shared/motionBrief.ts';
import {allLayers, requireLocks, sceneSpans, updateLayer, validateTimeline} from '../shared/motionTimeline.ts';
import {SceneError, solidFill, type MotionScene, type SceneKey, type SceneLayer} from '../shared/scene.ts';
import type {Storyboard, StoryboardShot} from '../shared/storyboard.ts';
import {clipAtFrame, secondsFor} from '../shared/timing.ts';
import {timelineFrames, type EditDoc, type Sound} from '../shared/types.ts';

export type FilmInput = {edit:EditDoc; brief:MotionBrief; storyboard?:Storyboard; ratios?:Record<string,number>};
export type FilmShot = Pick<MotionScene,'id'|'from'|'frames'|'clip'|'height'|'width'> & {
  start:number; index:number; reference?:StoryboardShot;
};

const colors:Record<string,string> = {
  blue:'#2563eb',red:'#dc2626',orange:'#f97316',pink:'#ec4899',green:'#16a34a',teal:'#0d9488',yellow:'#facc15',
  white:'#ffffff',black:'#000000',cream:'#f7edd4',violet:'#6d28d9',purple:'#9333ea',navy:'#131f47',
};
const contrast = (color:string):string => {
  const [r,g,b] = color.slice(1).match(/../g)?.map(value=>parseInt(value,16)) ?? [];
  return r*.299 + g*.587 + b*.114 > 145 ? '#14161c' : '#fffaf0';
};

const locked = () => {throw new SceneError('Unlock this shot or layer before changing it.');};
const many = (n:number, fn:(i:number)=>SceneLayer):SceneLayer[] => Array.from({length:n},(_,i)=>fn(i));
const center = (scene:MotionScene) => ({x:(scene.width ?? 1920)/2,y:(scene.height ?? 1080)/2});

function launchStarts(length:number):number[] {
  const starts = [0];
  let step = Math.max(3,Math.round(length/55));
  while (starts.at(-1)! + step < length * .8 && starts.length < 25) {
    starts.push(starts.at(-1)! + step);
    if (starts.length > 6) step = Math.ceil(step*1.15);
  }
  return starts;
}

export function shotIds(edit:EditDoc):()=>string {
  const used = new Set(edit.scenes?.map(scene=>scene.id));
  let serial = 1;
  return ()=>{
    while (used.has('shot-'+serial)) serial++;
    return 'shot-'+serial++;
  };
}

// The shot schedule belongs to Cue. The model designs within the approved duration.
export function filmShots({edit,brief,storyboard}:FilmInput):FilmShot[] {
  const {fps} = edit;
  const {width,height} = motionSize(edit,brief);
  const launch = isLaunchFilm(brief);
  const end = timelineFrames(edit);
  const overlay = brief.mode === 'overlay';
  const anchor = overlay && clipAtFrame(edit,brief.at);
  if (overlay && (!end || brief.at >= end)) throw new SceneError('Choose a moment in the video for this overlay.');
  const start = overlay ? brief.at : end;
  const frames = Math.min(Math.round(brief.seconds * fps),overlay ? (anchor ? anchor.len - anchor.offset : end - start) : Infinity);
  if (frames < 1) throw new SceneError('Choose a longer moment.');
  const match = storyboard?.shots.length && brief.parts.includes('timing');
  let offsets = [0];
  if (storyboard && match) {
    const last = storyboard.shots.at(-1)!;
    const length = last.fromFrame + last.frames;
    const ratio = Math.abs(frames/fps - length/storyboard.fps) < .1 ? fps/storyboard.fps : frames/length;
    offsets = [...new Set(storyboard.shots.map(shot=>Math.round(shot.fromFrame*ratio)))].filter(at=>at<frames);
  } else if (launch) offsets = launchStarts(frames);
  if (launch) offsets = offsets.filter(at=>at===0 || at<=frames-Math.ceil(fps*.6));
  if (offsets.length > 128) throw new SceneError('Use a shorter section of the reference or merge a few shots.');
  const nextId = shotIds(edit);
  return offsets.map((at,index)=>{
    const reference = storyboard?.shots[match ? index : Math.floor(index*storyboard.shots.length/offsets.length)];
    return {id:nextId(),width,height,index,reference,start:start+at,from:(anchor ? anchor.offset : start)+at,
      frames:(offsets[index+1] ?? frames)-at,...(anchor && {clip:anchor.clip.id})};
  });
}

function canvas(shot:FilmShot, name:string):MotionScene {
  const {reference:_,index,start,...timing} = shot;
  return {...timing,version:1,name,seed:index+1,layers:[]};
}

function logo(brief:MotionBrief, size:number, ratios?:Record<string,number>):SceneLayer {
  if (brief.logo) {
    const ratio = ratios?.[brief.logo] || 1;
    return {type:'image',id:'mark',name:'Mark',src:brief.logo,width:size*Math.min(1,ratio),height:size/Math.max(1,ratio)};
  }
  if (brief.brand.toLowerCase() === 'cue') return {type:'logo',id:'mark',name:'Mark',size};
  return {type:'text',id:'mark',name:'Mark',size:size*.86,weight:800,text:Array.from(brief.brand)[0]};
}

function wordmark(input:FilmInput,shot:FilmShot):MotionScene {
  const {brief,ratios} = input;
  const scene = canvas(shot,'End title');
  const {x,y} = center(scene);
  const unit = Math.min(x,y)*2;
  const size = Math.min(unit*.174,1.46*x/Math.max(2,brief.brand.length*.65));
  const region = brief.parts.includes('typography') && shot.reference?.typeRegions[0];
  const shift = region && region.confidence>.7 ? Math.max(-.1,Math.min(.1,region.y+region.height*.5-.5)) * unit : 0;
  const base = y + shift;
  const dark = '#12151b';
  const enter:SceneKey[] = [{at:0,scale:.9,easing:'out'},{at:.18,scale:1}];
  scene.background = dark;
  const mark = {...logo(brief,unit*.153,ratios),x,y:base-unit*.18,fill:brief.accent,keys:enter};
  scene.layers = [mark,{id:'title',type:'text',name:'Brand',text:brief.brand,x,y:base+size*.19,size,weight:700,spacing:-size*.047,fill:'#fffaf1'}];
  if (brief.copy) scene.layers.push({id:'copy',type:'text',name:'Closing line',text:brief.copy,x,y:base+unit*.196,
    size:Math.min(unit*.045,x*2.25/brief.copy.length),fill:'#e2dfd8',weight:500});
  return scene;
}

const places = ['The cut','Sound levels','Frame advance','Focus','Color wheel','Clip stack','Scrub','Reel','Playback','Shutter','Select','Trim'];
function launchShot(input:FilmInput,shot:FilmShot):MotionScene {
  const {brief,ratios} = input;
  const {index,reference} = shot;
  const scene = canvas(shot,places[index%places.length]);
  const {x,y} = center(scene);
  const unit = Math.min(x,y)*2;
  const accent = brief.accent;
  const palette = ['#171923','#f5efdb',accent,'#263ca8','#c8e2cf','#352138','#fed456','#e9dbe9','#0d3235','#eb552f','#132441','#eee8dc'];
  const paint = brief.parts.includes('palette') && reference?.palette.find(color=>/^#[0-9a-f]{6}$/i.test(color));
  const bg = paint || palette[(index + Math.floor(index/places.length)*3)%palette.length];
  const ink = contrast(bg);
  const paper = ink === '#14161c' ? '#fffaf1' : '#222531';
  const highlight = bg.toLowerCase() === accent.toLowerCase() ? ink : accent;
  const side = index%2 ? 1 : -1;
  const size = unit*(.196+index%4*.009);
  const texture = (id:string,layers:SceneLayer[], keys:SceneKey[]):SceneLayer => ({id,type:'group',x,y,layers,keys});
  const rect = (id:string,x:number,y:number,w:number,h:number,fill:string,rx=0):SceneLayer =>
    ({id,type:'rect',x,y,width:w,height:h,fill,rx});
  const ring = (id:string,r:number,stroke:string,strokeWidth:number):SceneLayer =>
    ({id,type:'circle',r,stroke,strokeWidth,fill:'none'});
  const base = (id:string,r:number,fill:string):SceneLayer=>({id,type:'circle',x,y,r,fill});
  const spin:SceneKey[] = [{at:0,rotate:side*-10,easing:'out'},{at:1,rotate:side*12}];
  const drift:SceneKey[] = [{at:0,x:x-unit*.08*side},{at:1,x:x+unit*.08*side}];
  const zoom:SceneKey[] = [{at:0,scale:1.13,easing:'out'},{at:1,scale:1}];
  const layers = scene.layers;
  scene.background = bg;
  const picture = brief.pictures[Math.floor(index/4)%brief.pictures.length];
  if (picture && index%4===2) {
    const ratio = ratios?.[picture] ?? 16/9;
    const width = Math.min(x*1.85,ratio*y*1.7);
    layers.push({id:'screen',name:'Product screen',type:'image',src:picture,x,y,width,height:width/ratio,keys:zoom});
    layers.push(base('disc',size*.81,bg));
  } else switch (index%places.length) {
    case 0: case 11: {
      const clips = many(14,i => rect('clip-'+i,(i%7-3)*unit*.39,(i<7?-1:1)*unit*.09,unit*.37,unit*.155,
        i===3 || i===10 ? highlight : i%3===0 ? '#a5c7e3' : ink,unit*.016));
      layers.push(texture('timeline',clips,drift),rect('playhead',x,y,unit*.008,unit*.88,highlight),base('hub',size*.76,bg));
      break;
    }
    case 1: case 6: {
      const n = 47;
      layers.push(texture('levels',many(n,i=>{
        const factor = .12+.88*Math.abs(Math.sin(i*4.6+index)*Math.cos(i*.46));
        return {...rect('level-'+i,(i/(n-1)-.5)*x*2.1,0,x*.026,unit*.82*factor,i%5 ? ink : highlight,unit*.02),
          keys:[{at:0,scaleY:.3+.65*Math.sin(i*.2)**2},{at:1,scaleY:1}]};
      }),drift),base('disc',size*.86,bg));
      break;
    }
    case 2: case 5: {
      layers.push(texture('contacts',many(13,i=>{
        const h=unit*(.52-Math.abs(i-6)*.034);
        return {...rect('frame-'+i,(i-6)*unit*.137,0,unit*.31,h,i===6 ? paper : i%2 ? '#90b8d8' : '#e7c896',unit*.018),
          rotate:(i-6)*4,stroke:bg,strokeWidth:unit*.005};
      }),spin));
      layers.push(base('button',size*.77,bg));
      break;
    }
    case 3: case 10: {
      layers.push(texture('finder',many(4,i=>({id:'edge-'+i,type:'path',
        d:'M -230 -118 V -230 H -118',stroke:ink,strokeWidth:11,rotate:i*90,scale:unit/900})),zoom));
      layers.push({...ring('focus',unit*.339,highlight,unit*.012),x,y,keys:[{at:0,draw:.7},{at:1,draw:1}]});
      break;
    }
    case 4: case 9: {
      layers.push(texture('iris',many(32,i=>({type:'group',id:'ray-'+i,rotate:i*11.25,layers:[
        rect('stripe-'+i,0,-unit*.4,unit*.046,unit*(.31+.1*Math.sin(i*1.3)),i%4?ink:highlight,unit*.022)]})),spin));
      break;
    }
    default: {
      layers.push(texture('wheel',[ring('edge',unit*.367,ink,unit*.006),ring('tape',unit*.324,ink,unit*.052),
        ...many(12,i=>({id:'slot-'+i,type:'circle',x:Math.sin(i*Math.PI/6)*unit*.236,y:Math.cos(i*Math.PI/6)*unit*.236,
          r:unit*.047,fill:i%3===0?highlight:ink}))],spin));
    }
  }
  const camera = brief.parts.includes('movement') && reference?.camera;
  if (camera && camera.confidence >= .6 && camera.poses.length>1 && camera.easing !== 'still') {
    const poses = camera.poses;
    const background = texture('camera',layers.splice(0),poses.map((pose,i)=>({
      at:i/(poses.length-1),x:(pose.x-.5)*unit,y:(pose.y-.5)*unit,scale:Math.max(.5,Math.min(2,pose.scale)),
      easing:camera.easing === 'ease-in'?'in':camera.easing==='ease-out'?'out':'linear',
    })));
    layers.push({...background,x:0,y:0});
  }
  const mark = logo(brief,size,ratios);
  if (brief.logo) layers.push(base('paper',size*.716,contrast(accent)));
  layers.push({...mark,x,y,fill:ink,keys:[{at:0,scale:.955,easing:'out'},{at:1,scale:1}]});
  return scene;
}

function waveform(input:FilmInput, shot:FilmShot):MotionScene {
  const scene = canvas(shot,'Waveform to skyline');
  const {x,y} = center(scene);
  const {brief} = input;
  const unit = 2*Math.min(x,y);
  if (!shot.clip && brief.mode !== 'overlay') scene.background = '#131926';
  const step = x*1.77/37;
  scene.layers = many(37,i=>{
    const dx = (i-18)*step;
    const amplitude = .1+.77*Math.abs(Math.sin(i*.32)*Math.sin(i*1.6+.6));
    const height = .18+Math.sin((i+7)*42)**2*.52;
    return {type:'rect',id:'bar-'+i,x:x+dx,y,width:step*.73,height:unit*.66,rx:Math.min(step*.36,12),
      fill:i%5===0?'#ffeac4':brief.accent,keys:[
        {at:0,x:x+dx*.3,scaleX:i>16 && i<20?1.4:0,scaleY:i===18?.36:.22,easing:'inOut'},
        {at:.3,x:x+dx,scaleX:1,scaleY:amplitude,easing:'inOut'},
        {at:.53,scaleY:.68-Math.sin(i*1.21)**2*.56,y,easing:'inOut'},
        {at:.88,scaleY:height,y:y+unit*(.21-.33*height)},
      ]};
  });
  return scene;
}

function route(input:FilmInput, shot:FilmShot):MotionScene {
  const scene = canvas(shot,'Route');
  const {x,y} = center(scene);
  const w = Math.min(1.45*x,1.65*y);
  const d = 'M '+(-w/2)+' '+(w*.21)+' C '+[-w*.44,-w*.43,-w*.11,w*.52,w*.07,0,w*.2,-w*.45,w*.25,w*.05,w*.5,-w*.21].join(' ');
  scene.layers = [
    {id:'shadow',type:'path',d,x,y,stroke:'#171829',strokeWidth:w*.025,keys:[{at:0,draw:0},{at:.84,draw:1}]},
    {id:'route',type:'path',d,x,y,stroke:input.brief.accent,strokeWidth:w*.014,keys:[{at:0,draw:0},{at:.84,draw:1}]},
    {id:'origin',type:'circle',x:x-w/2,y:y+w*.21,r:w*.023,fill:'#fff',stroke:'#171829',strokeWidth:w*.01},
    {id:'destination',type:'circle',x:x+w/2,y:y-w*.21,r:w*.036,fill:input.brief.accent,stroke:'#fff',strokeWidth:w*.012,
      keys:[{at:.8,scale:0,easing:'out'},{at:.93,scale:1.3},{at:1,scale:1}]},
  ];
  return scene;
}

function reframe(input:FilmInput,shot:FilmShot):MotionScene {
  const {brief,ratios} = input;
  const scene = canvas(shot,'Moving mark');
  const {x,y} = center(scene);
  const unit = Math.min(x,y)*2;
  const {reference} = shot;
  const subject = reference?.subjects[0];
  const movement = brief.parts.includes('movement') && subject?.track;
  const layout = brief.parts.includes('layout') && subject && subject.confidence >= .45 ? subject : undefined;
  const mark = logo(brief,unit*.22,ratios);
  const cx = layout ? layout.x + layout.width/2 : .5;
  const cy = layout ? layout.y + layout.height/2 : .5;
  const keys:SceneKey[] = movement && movement.poses.length>1 && movement.confidence>=.45 ?
    movement.poses.map((pose,i)=>({
      at:i/(movement.poses.length-1),
      x:2*x*(cx+pose.x-movement.poses[0].x),y:2*y*(cy+pose.y-movement.poses[0].y),
      scale:Math.max(.1,Math.min(3,pose.scale)),
      easing:movement.easing==='ease-in'?'in':movement.easing==='ease-out'?'out':movement.easing==='ease-in-out'?'inOut':'linear',
    })) : [{at:0,scale:.68,rotate:-12,easing:'out'},{at:1,scale:1.08,rotate:4}];
  if (brief.mode === 'compose') scene.background = (brief.parts.includes('palette') && reference?.palette[0]) || '#171b2a';
  scene.layers = [{...mark,x:x*cx*2,y:y*cy*2,fill:brief.accent,keys}];
  return scene;
}

function tickTrack(input:FilmInput, schedule:FilmShot[]):Sound[] {
  const {brief,edit,storyboard} = input;
  if (!brief.parts.includes('sound') || /\b(silent|no (?:sound|audio)|mute)\b/i.test(brief.message)) return [];
  const launch = isLaunchFilm(brief);
  const attacks = storyboard?.onsets ?? [];
  if (storyboard?.audio === 'silent' && !/\bticks?\b/i.test(brief.message)) return [];
  const first = schedule[0];
  const length = schedule.at(-1)!.start+schedule.at(-1)!.frames-first.start;
  const last = storyboard?.shots.at(-1);
  const times = launch ? schedule.slice(1,-1).map(shot=>shot.start-first.start) :
    last ? attacks.map(frame=>Math.round(frame*length/(last.fromFrame+last.frames))) : [];
  const ids = new Set(edit.sounds?.map(sound=>sound.id));
  const ticks:Sound[] = [];
  let next = 1;
  for (const frame of new Set(times)) {
    if (frame<0 || frame>=length || ticks.length>=128) continue;
    let id:string;
    do id = 'tick-'+next++; while (ids.has(id));
    ticks.push({id,src:'tick',start:secondsFor(first.from+frame,edit.fps),volume:Math.max(.28,.68-.38*frame/length),
      ...(first.clip && {clip:first.clip})});
  }
  return ticks;
}

export function assembleFilm(input:FilmInput, shots:FilmShot[], scenes:MotionScene[], warnings:string[] = []):MotionProposal {
  const {edit,brief,storyboard} = input;
  const sounds = tickTrack(input,shots);
  const after = {...edit,...motionSize(edit,brief),scenes:[...edit.scenes ?? [],...scenes],
    ...(sounds.length && {sounds:[...edit.sounds ?? [],...sounds]})};
  validateTimeline(after);
  requireLocks(edit,after);
  const poses = [];
  for (const {scene,from,len} of sceneSpans(after)) {
    if (!scenes.includes(scene)) continue;
    const shot = shots[scenes.indexOf(scene)];
    const layer = scene.layers.find(item=>item.id==='mark');
    if (layer && isLaunchFilm(brief) && scene !== scenes.at(-1)) {
      for (const frame of new Set([from,from+Math.floor(len/2),from+len-1])) {
        poses.push({scene:scene.id,layer:'mark',frame,x:.5,y:.5});
      }
    } else if (layer && brief.parts.includes('movement') && brief.parts.includes('layout') && !isLaunchFilm(brief)) {
      const subject = shot?.reference?.subjects[0];
      if (subject?.track && subject.track.confidence >= .6 && shot.reference) {
        for (const pose of subject.track.poses) {
          const frame = from+Math.max(0,Math.min(len-1,Math.round((pose.frame-shot.reference.fromFrame)*len/shot.reference.frames)));
          poses.push({scene:scene.id,layer:'mark',frame,x:pose.x,y:pose.y});
        }
      }
    }
  }
  const cuts = brief.mode==='compose' && !timelineFrames(edit) && storyboard && brief.parts.includes('timing')
    ? shots.map(shot=>shot.start) : undefined;
  if (storyboard && brief.parts.includes('timing') && shots.length !== storyboard.shots.length) {
    warnings.push('Some reference cuts would overlap at this duration or shorten the final title hold.');
  }
  return {after,changes:[scenes.length+' editable '+(scenes.length===1?'scene':'scenes'),
    ...(sounds.length?[sounds.length+' synchronized ticks']:[]),...(brief.mode==='overlay'?['Kept the footage, masks and camera audio']:[])],
    warnings,targets:{poses,cuts,frames:timelineFrames(after)}};
}

export function replaceScene(edit:EditDoc, scene:MotionScene, changes:string[]):MotionProposal {
  const after = {...edit,scenes:edit.scenes!.map(item=>item.id===scene.id?scene:item)};
  requireLocks(edit,after);
  validateTimeline(after);
  if (JSON.stringify(edit.scenes)===JSON.stringify(after.scenes)) throw new SceneError('The selected scene already has those settings.');
  return {after,changes,warnings:[],targets:{frames:timelineFrames(edit)}};
}

// SVG group paint is only inherited by children without their own paint.
// Apply a requested color to the actual shapes, leaving pictures intact.
export function paintLayer(layer:SceneLayer, color:string, channel?:'fill'|'stroke'):SceneLayer {
  if (layer.type==='group') return {...layer,layers:layer.layers.map(child=>paintLayer(child,color,channel))};
  if (layer.type==='image') return layer;
  const outlined = !layer.gradient && layer.stroke && !['none','transparent'].includes(layer.stroke) &&
    (!layer.fill || ['none','transparent'].includes(layer.fill));
  return channel === 'stroke' || (!channel && outlined) ? {...layer,stroke:color} : solidFill(layer,color);
}

export function reviseColor({edit,brief}:FilmInput):MotionProposal|undefined {
  const {message} = brief;
  const background = backgroundRequest(message);
  if (background==='mixed') throw new SceneError('Use the agent to change the background and layers together.');
  if (background==='keep' && !/\b(?:set|paint|recolou?r|make|turn|change)\b/i.test(message)) return;
  const paint = message.toLowerCase().match(/#[0-9a-f]{6}\b|\b[a-z]+\b/g) ?? [];
  const choices = paint.filter(word=>word.startsWith('#') || Object.hasOwn(colors,word));
  if (choices.length>1) throw new SceneError('Use the agent to work with more than one color.');
  const [choice] = choices;
  const color = choice ? colors[choice] ?? choice : /\baccent\b/i.test(message) ? brief.accent : undefined;
  if (!color) return;
  const target = resolveTarget(edit,message,brief.target);
  const scene = edit.scenes?.find(item=>item.id===target?.scene);
  if (!scene || !target) throw new SceneError('Choose the shot you want to revise.');
  if (scene.locked) return locked();
  if (background==='only') {
    if (scene.clip) throw new SceneError('An overlay must stay transparent.');
    return replaceScene(edit,{...scene,background:color},[scene.name+' background → '+color]);
  }
  if (!target.layer) return;
  const layer = allLayers(scene.layers).find(item=>item.id===target.layer)!;
  const descendants = allLayers([layer]);
  if (descendants.some(item=>item.locked)) return locked();
  if (!descendants.some(item=>item.type!=='group' && item.type!=='image')) {
    throw new SceneError('A picture needs a new image to change its color.');
  }
  const channel = /\b(?:stroke|outline)\b/i.test(message) ? 'stroke' : /\bfill\b/i.test(message) ? 'fill' : undefined;
  const painted = paintLayer(layer,color,channel);
  const label = channel ?? (layer.type==='group' ? 'color' : painted.stroke!==layer.stroke ? 'stroke' : 'fill');
  const layers = updateLayer(scene.layers,layer.id,()=>painted);
  return replaceScene(edit,{...scene,layers},[(layer.name??layer.id)+' · '+label+' → '+color]);
}

export function localFilm(input:FilmInput):MotionProposal {
  const {brief,storyboard} = input;
  if (brief.mode==='revise') {
    const changed = reviseColor(input);
    if (changed) return changed;
    throw new SceneError('Choose a color, edit a layer directly or use the agent for this revision.');
  }
  const schedule = filmShots(input);
  const launch = isLaunchFilm(brief);
  const scenes = schedule.map((shot,i)=>{
    if (launch) return i===schedule.length-1?wordmark(input,shot):launchShot(input,shot);
    if (/\b(?:skyline|waveform|sound ?wave)\b/i.test(brief.message)) return waveform(input,shot);
    if (/\b(?:route|map|trail)\b/i.test(brief.message)) return route(input,shot);
    if (storyboard || /\b(?:mark|logo)\b/i.test(brief.message)) return reframe(input,shot);
    throw new SceneError('Choose Design with agent for custom artwork. Local sketches support launches, logos, routes and waveforms.');
  });
  return assembleFilm(input,schedule,scenes);
}
