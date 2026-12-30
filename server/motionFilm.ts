import {backgroundRequest, isLaunchFilm, motionColors, motionSize, resolveTarget, type MotionBrief, type MotionProposal} from '../shared/motionBrief.ts';
import {allLayers, requireLocks, sceneSpans, updateLayer, validateTimeline} from '../shared/motionTimeline.ts';
import {distributePictures, launchArtwork, logoSurface} from './launchArtwork.ts';
import {SceneError, sceneAssets, solidFill, type MotionScene, type SceneKey, type SceneLayer, type ShotRendering} from '../shared/scene.ts';
import type {Storyboard, StoryboardShot} from '../shared/storyboard.ts';
import {clipAtFrame, secondsFor} from '../shared/timing.ts';
import {timelineFrames, type EditDoc, type Sound} from '../shared/types.ts';

export type FilmInput = {edit:EditDoc; brief:MotionBrief; storyboard?:Storyboard; ratios?:Record<string,number>; logoColor?:string};
export type FilmShot = Pick<MotionScene,'id'|'from'|'frames'|'clip'|'height'|'width'> & {
  start:number; index:number; reference?:StoryboardShot;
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
  const matched = new Map<number,StoryboardShot>();
  let offsets = [0];
  if (storyboard && match) {
    const last = storyboard.shots.at(-1)!;
    const length = last.fromFrame + last.frames;
    const ratio = Math.abs(frames/fps - length/storyboard.fps) < .1 ? fps/storyboard.fps : frames/length;
    // When source cuts land on one output frame, keep the first shot and its measurements together.
    for (const shot of storyboard.shots) {
      const at = Math.round(shot.fromFrame*ratio);
      if (at < frames && !matched.has(at)) matched.set(at,shot);
    }
    offsets = [...matched.keys()];
  } else if (launch) offsets = launchStarts(frames);
  if (launch) offsets = offsets.filter(at=>at===0 || at<=frames-Math.ceil(fps*.6));
  if (offsets.length > 128) throw new SceneError('Use a shorter section of the reference or merge a few shots.');
  const nextId = shotIds(edit);
  return offsets.map((at,index)=>{
    const reference = match ? matched.get(at) : storyboard?.shots[Math.floor(index*storyboard.shots.length/offsets.length)];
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
    return {type:'image',id:'mark',name:'Mark',src:brief.logo,width:Math.max(.01,size*Math.min(1,ratio)),height:Math.max(.01,size/Math.max(1,ratio))};
  }
  if (brief.brand.toLowerCase() === 'cue') return {type:'logo',id:'mark',name:'Mark',size:Math.max(1,size)};
  return {type:'text',id:'mark',name:'Mark',size:Math.max(1,size*.86),weight:800,text:Array.from(brief.brand.trim())[0]};
}

function referenceBackground(brief:MotionBrief,shot:FilmShot):string|undefined {
  return brief.parts.includes('palette') ? shot.reference?.palette.find(color=>/^#[0-9a-f]{6}$/i.test(color)) : undefined;
}

// Choose whichever of black or white gives the stronger contrast against
// the actual background. Saturated greens can be as bright as pale grays.
export function contrastingInk(background:string):string {
  const [r,g,b] = [1,3,5].map(i=>{
    const c = parseInt(background.slice(i,i+2),16)/255;
    return c<=.04045 ? c/12.92 : ((c+.055)/1.055)**2.4;
  });
  const luminance = .2126*r+.7152*g+.0722*b;
  return (luminance+.05)/.05 > 1.05/(luminance+.05) ? '#000000' : '#ffffff';
}

export function wordmark(input:FilmInput,shot:FilmShot):MotionScene {
  const {brief,ratios} = input;
  const scene = canvas(shot,'End title');
  const {x,y} = center(scene);
  const unit = Math.min(x,y)*2;
  const size = Math.max(1,Math.min(unit*.174,1.64*x/brief.brand.length));
  const region = brief.parts.includes('typography') && shot.reference?.typeRegions[0];
  const shift = region && region.confidence>.7 ? Math.max(-.1,Math.min(.1,region.y+region.height*.5-.5)) * unit : 0;
  const base = y + shift;
  const background = referenceBackground(brief,shot);
  const ink = background && contrastingInk(background);
  const enter:SceneKey[] = [{at:0,scale:.9,easing:'out'},{at:.18,scale:1}];
  scene.background = background ?? '#12151b';
  const mark = {...logo(brief,unit*.153,ratios),x,y:base-unit*.18,fill:ink ?? brief.accent,keys:enter};
  if (background && brief.logo) scene.layers.push({id:'paper',name:'Logo backing',type:'circle',x,y:mark.y,
    r:unit*.11,fill:logoSurface(input.logoColor ?? brief.accent,background),keys:enter});
  scene.layers.push(mark,{id:'title',type:'text',name:'Brand',text:brief.brand,x,y:base+size*.19,size,weight:700,spacing:-size*.047,fill:ink ?? '#fffaf1'});
  if (brief.copy.trim()) scene.layers.push({id:'copy',type:'text',name:'Closing line',text:brief.copy,x,y:base+unit*.196,
    size:Math.max(1,Math.min(unit*.045,x*1.64/brief.copy.length)),fill:ink ?? '#e2dfd8',weight:500});
  return scene;
}

// A background or camera move should never displace the brand anchor. Keep
// these elements siblings so each can also be selected and locked separately.
export function launchShot(input:FilmInput,shot:FilmShot,picture?:string):MotionScene {
  const {brief,ratios} = input;
  const scene = canvas(shot,'Launch');
  const {x,y} = center(scene);
  const unit = 2*Math.min(x,y);
  const artwork = launchArtwork({brief,index:shot.index,
    w:Math.min(12000,2000*x/unit),h:Math.min(12000,2000*y/unit),
    background:referenceBackground(brief,shot),
    picture,ratio:picture ? ratios?.[picture] : undefined});
  scene.name = artwork.name;
  scene.background = artwork.background;
  const environment:SceneLayer = {type:'group',id:'environment',name:artwork.name,x,y,scale:unit/1000,layers:artwork.layers};
  const camera = brief.parts.includes('movement') && shot.reference?.camera;
  // The two text rows already animate within the title safe area.
  // A second camera transform can push the copy off screen.
  if (camera && camera.confidence >= .6 && camera.poses.length>1 && camera.easing !== 'still' &&
      !artwork.layers.some(layer=>layer.type==='text')) {
    environment.keys = camera.poses.map((pose,i)=>({
      at:i/(camera.poses.length-1),x:x+(pose.x-.5)*unit,y:y+(pose.y-.5)*unit,
      scale:unit/1000*Math.max(.5,Math.min(2,pose.scale)),
      easing:camera.easing === 'ease-in'?'in':camera.easing==='ease-out'?'out':'linear',
    }));
  }
  scene.layers = [environment];
  const size = Math.max(1,unit*.134);
  if (brief.logo) scene.layers.push({id:'paper',name:'Logo backing',type:'circle',x,y,
    r:size*.72,fill:logoSurface(input.logoColor ?? brief.accent,artwork.background)});
  scene.layers.push({...logo(brief,size,ratios),x,y,fill:artwork.ink});
  return scene;
}

export function launchSequence(input:FilmInput,shots:FilmShot[],authored=new Map<number,MotionScene>()):MotionScene[] {
  const used = new Set(Array.from(authored.values()).flatMap(scene=>sceneAssets(scene)));
  const open = shots.slice(0,-1).map(s=>s.index).filter(i=>!authored.has(i));
  const pictures = distributePictures(open,input.brief.pictures.filter(src=>!used.has(src) && src!==input.brief.logo));
  return shots.map((shot,i)=>authored.get(i) ?? (i===shots.length-1 ?
    wordmark(input,shot) : launchShot(input,shot,pictures.get(i))));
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

export function reframe(input:FilmInput,shot:FilmShot):MotionScene {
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

export function assembleFilm(input:FilmInput, shots:FilmShot[], scenes:MotionScene[], warnings:string[] = [], authored?:ReadonlyMap<number,MotionScene>):MotionProposal {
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
  const launch = isLaunchFilm(brief);
  if (launch && brief.pictures.length) {
    const used = new Set(scenes.flatMap(scene=>sceneAssets(scene,{visibleOnly:true})));
    const missing = [...new Set(brief.pictures)].filter(src=>!used.has(src)).length;
    if (missing) warnings.push(missing===1 ? 'One selected product picture is missing from this draft.' :
      missing+' selected product pictures are missing from this draft.');
  }
  const origins:MotionProposal['origins'] = scenes.map((scene,i)=>{
    const reference = shots[i].reference;
    const index = reference ? storyboard?.shots.indexOf(reference) : undefined;
    return {scene:scene.id,kind:authored?.has(i) ? 'planned' : launch && i===scenes.length-1 ? 'title' :
      authored ? 'fallback' : 'local',
      ...(index!==undefined && index>=0 && {reference:index+1,uncertain:reference!.confidence<.75})};
  });
  return {after,origins,changes:[scenes.length+' editable '+(scenes.length===1?'scene':'scenes'),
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
  const choices = paint.filter(word=>word.startsWith('#') || Object.hasOwn(motionColors,word));
  if (choices.length>1) throw new SceneError('Use the agent to work with more than one color.');
  const [choice] = choices;
  const color = choice ? motionColors[choice] ?? choice : /\baccent\b/i.test(message) ? brief.accent : undefined;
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

export class NoLocalArtwork extends SceneError {}

export function customSketch(message:string):'waveform'|'route'|undefined {
  if (/\b(?:skyline|waveform|sound ?wave)\b/i.test(message)) return 'waveform';
  if (/\b(?:route|map|trail)\b/i.test(message)) return 'route';
}

export function localShot(input:FilmInput,shot:FilmShot,{launch,sketch,count}:Pick<ShotRendering,'launch'|'sketch'|'count'>):MotionScene {
  if (launch && input.brief.mode==='compose') {
    if (shot.index===count-1) return wordmark(input,shot);
    const slots=Array.from({length:count-1},(_,index)=>index);
    const pictures=distributePictures(slots,input.brief.pictures.filter(src=>src!==input.brief.logo));
    return launchShot(input,shot,pictures.get(shot.index));
  }
  if (sketch==='waveform') return waveform(input,shot);
  if (sketch==='route') return route(input,shot);
  return reframe(input,shot);
}

export function localFilm(input:FilmInput):MotionProposal {
  const {brief,storyboard} = input;
  if (brief.mode==='revise') {
    const changed = reviseColor(input);
    if (changed) return changed;
    throw new SceneError('Choose a color, edit a layer directly or use the agent for this revision.');
  }
  const schedule = filmShots(input);
  if (isLaunchFilm(brief)) return assembleFilm(input,schedule,launchSequence(input,schedule));
  const sketch = customSketch(brief.message);
  if (!sketch && !storyboard && !/\b(?:mark|logo)\b/i.test(brief.message)) {
    throw new NoLocalArtwork('Choose Design with agent for custom artwork. Local sketches support launches, logos, routes and waveforms.');
  }
  const scenes=schedule.map(shot=>localShot(input,shot,{sketch,count:schedule.length}));
  return assembleFilm(input,schedule,scenes);
}
