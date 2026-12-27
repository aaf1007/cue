import type {MotionBrief} from '../shared/motionBrief.ts';
import type {SceneKey, SceneLayer} from '../shared/scene.ts';

// Local illustrations use a 1,000-unit short edge and leave the mark fixed
// at the origin. Each stroke and pose remains editable after generation.
type Panel = {name:string; layers:SceneLayer[]};
type Layout = {brief:MotionBrief; index:number; w:number; h:number; background?:string; picture?:string; ratio?:number};
const repeat = (count:number, draw:(i:number)=>SceneLayer) => Array.from({length:count},(_,i)=>draw(i));
const group = (id:string, layers:SceneLayer[], keys?:SceneKey[]):SceneLayer =>
  ({type:'group',id,layers,...(keys && {keys})});
const rect = (id:string,x:number,y:number,width:number,height:number,fill:string,rx=0):Extract<SceneLayer,{type:'rect'}> =>
  ({type:'rect',id,x,y,width,height,fill,rx});
const circle = (id:string,x:number,y:number,r:number,fill:string):Extract<SceneLayer,{type:'circle'}> => ({type:'circle',id,x,y,r,fill});
const ring = (id:string,r:number,stroke:string,strokeWidth:number):SceneLayer =>
  ({...circle(id,0,0,r,'none'),stroke,strokeWidth});
const line = (id:string,d:string,stroke:string,strokeWidth:number):SceneLayer =>
  ({type:'path',id,d,stroke,strokeWidth,fill:'none'});
const spin = (from:number,to:number):SceneKey[] => [{at:0,rotate:from,easing:'out'},{at:1,rotate:to}];
const zoom = (from:number,to=1):SceneKey[] => [{at:0,scale:from,easing:'out'},{at:1,scale:to}];
const drift = (x:number):SceneKey[] => [{at:0,x:-x},{at:1,x}];
const paper = '#fff8e9';
const ink = '#101216';
const rgb = (hex:string) => hex.slice(1).match(/../g)!.map(pair=>parseInt(pair,16));
function mix(a:string,b:string,t:number):string {
  const to = rgb(b);
  return '#'+rgb(a).map((v,i)=>Math.round(v+(to[i]-v)*t).toString(16).padStart(2,'0')).join('');
}
function lightness(color:string):number {
  const [r,g,b] = rgb(color);
  return .299*r+.587*g+.114*b;
}

const launchInk = (bg:string):string => lightness(bg)>145 ? ink : paper;

// Keep a contrasting backing when an uploaded mark may disappear into the
// scene. With enough contrast it can blend into the surrounding artwork.
export function logoSurface(accent:string,bg:string):string {
  const solid = /^#[0-9a-f]{6}$/i.test(bg);
  return solid && Math.abs(lightness(bg)-lightness(accent))>=78 ? bg : launchInk(accent);
}

// Spread the provided images over the available shots. A model-authored
// picture already on the timeline doesn't need another local appearance.
export function distributePictures(slots:number[], pictures:readonly string[]):Map<number,string> {
  const unique = Array.from(new Set(pictures)).slice(0,slots.length);
  return new Map(unique.map((src,i) => {
    const at = Math.floor(slots.length * (i+1)/(unique.length+1));
    return [slots[at],src];
  }));
}

export function launchArtwork({brief,index,w,h,background,picture,ratio=16/9}:Layout) {
  const {accent,brand} = brief;
  const soft = mix(paper,accent,.26);
  const shadow = mix(ink,accent,.32);
  const night = mix(ink,accent,.1);
  const cycle = [night,paper,accent,ink,soft,shadow,paper,night,accent,paper,ink,soft,night];
  const bg = background || cycle[index%cycle.length];
  const fg = launchInk(bg);
  const signal = Math.abs(lightness(bg)-lightness(accent))<64 ? fg : accent;
  const inverse = launchInk(accent);
  const design = index%26;
  const stage = ():Panel => {
    if (picture) {
      const width = Math.min(w*.86,h*.82*ratio);
      const height = width/ratio;
      return {name:'Product view',layers:[group('view',[
        rect('depth',0,22,width+28,height+28,shadow,28),
        rect('bezel',0,0,width+22,height+22,fg,22),
        {type:'image',id:'screen',src:picture,width,height,name:'Product screen'},
        circle('button',0,0,105,ink),
      ],zoom(.9,1.04))]};
    }
    switch (design) {
      case 0: case 14: {
        // Changing the density and phase of the lines creates two distinct signals.
        const bands = design===0 ? 17 : 25;
        const curves = repeat(bands,i=>{
          const t = (i/(bands-1)-.5)*2;
          const v = Math.round(t*410);
          const d = design===0
            ? `M -${w} 0 C -650 ${v*2} -410 ${-v} 0 ${v*.3} S 640 ${v*1.85} ${w} 0`
            : `M ${-w} ${v} H -330 Q -168 ${v} -92 ${v*1.9} T 272 ${v} H ${w}`;
          return {...line('wave-'+i,d,i%5 ? signal : fg,design===0?5:7),
            keys:[{at:0,scaleY:.72},{at:1,scaleY:1.23}]};
        });
        return {name:design===0?'Signal':'Echo',layers:[...curves,circle('pause',0,0,115,bg)]};
      }
      case 1: case 18: {
        const control = design===1 ? 168 : 298;
        const handles = repeat(4,i=>({...rect('node-'+i,(i%2?1:-1)*control,(i<2?-1:1)*control,27,27,paper),stroke:ink,strokeWidth:4}));
        const curve = line('spline','M -925 286 C -359 286 -215 -552 0 0 S 570 38 942 -313',signal,16);
        return {name:design===1?'Selection':'Curve editor',layers:[
          {...rect('selection',0,0,control*2,control*2,'none'),stroke:fg,strokeWidth:4},
          ...(design===1 ? [] : [curve,line('tangent','M -155 -395 L 155 395',fg,4),
            circle('in',-155,-395,15,fg),circle('out',155,395,15,fg)]), ...handles,
          {type:'path',id:'pointer',d:'M 0 0 L 55 184 L 87 124 L 138 186 L 172 156 L 120 94 L 184 78 Z',
            fill:design===1?ink:paper,stroke:signal,strokeWidth:7,keys:[
              {at:0,x:control+134,y:control+46,easing:'out'},{at:1,x:control+6,y:control+8}]},
        ]};
      }
      case 2: {
        const blades = repeat(9,i=>({...group('blade-'+i,[
          {type:'path',id:'shutter-'+i,d:'M 90 -90 L 1390 -870 L 1540 332 L 90 90 Z',
            fill:mix(accent,inverse,i*.065),stroke:ink,strokeWidth:5}]),rotate:40*i}));
        return {name:'Aperture',layers:[group('lens',blades,spin(-18,20)),circle('opening',0,0,130,ink)]};
      }
      case 3: case 21: {
        const tilt = design===3 ? -9 : 13;
        const windows = repeat(5,i=>rect('cell-'+i,(i-2)*544,0,498,342,i===2?paper:i%2?accent:soft,16));
        const holes = repeat(62,i=>rect('hole-'+i,(i%31-15)*91,i<31?-223:223,50,31,paper,6));
        return {name:design===3?'Film gate':'Contact print',layers:[
          {...group('negative',[rect('stock',0,0,2900,524,design===3?shadow:ink),...windows,...holes],
            drift(design===3?70:-96)),rotate:tilt}]};
      }
      case 4: case 19: {
        const n = design===4?12:6;
        const dials = repeat(n,i=>({...ring('dial-'+i,150+i*65,i%3?fg:signal,design===4?18:45),
          rotate:i*(design===4?7:30),keys:[{at:0,draw:design===4?.94:.54},{at:1,draw:design===4?.76:.92}]}));
        return {name:design===4?'Bands':'Stopwatch',layers:[
          group('dials',dials,spin(-18,20)),
          ...(design!==19 ? [] : [rect('crown',0,-435,95,60,fg,12),circle('pin',0,-118,18,fg),
            {...rect('hand',0,0,14,254,signal,7),keys:spin(-32,37)}]),
        ]};
      }
      case 5: {
        const rows = 5;
        const keys = repeat(rows*7,i=>{
          const col = i%7-3, row = Math.floor(i/7)-(rows-1)/2;
          const central = row===0 && col===0;
          return {...group('key-'+i,[rect('shadow-'+i,0,16,244,237,ink,34),
            rect('top-'+i,0,-8,240,232,central?paper:(col+row)%4?mix(night,paper,.083):accent,32),
            ...(central ? [] : [rect('dash-'+i,0,-7,72,16,paper,8)])]),x:col*266,y:row*267,
            ...(central && {keys:[{at:0,y:-16},{at:.6,y:12},{at:1,y:0}]})};
        });
        return {name:'Hotkey',layers:[group('board',keys,spin(-7,-2))]};
      }
      case 6: {
        const steps = repeat(41,i=>rect('tick-'+i,(i-20)*48,0,5,i%5?34:86,fg));
        return {name:'Frame advance',layers:[
          {...group('ruler',steps,drift(62)),y:-248},
          {...group('lower',steps.map((s,i)=>({...s,id:'lower-'+i})),drift(-62)),y:248},
          line('head','M 0 -500 V -125 M 0 125 V 500',signal,12),
          {type:'path',id:'arrow',d:'M -44 -308 H 44 V -245 L 0 -203 L -44 -245 Z',fill:signal},
        ]};
      }
      case 7: case 22: {
        // Two parallax planes translate in opposite directions around a fixed horizon.
        const sky = {...rect('sky',0,-h/4,w,h/2,shadow),
          gradient:{type:'linear' as const,colors:[night,shadow,accent,soft],angle:90}};
        const hills = repeat(3,i=>({type:'path',id:'mountain-'+i,
          d:'M -2500 0 L -900 -280 L -610 -170 L -414 -310 L -142 -61 L 0 -26 L 266 -140 L 500 -50 L 844 -226 L 2500 0 V 1500 H -2500 Z',
          y:150+i*112,scaleX:i%2?-1:1,fill:[shadow,night,ink][i],keys:drift((i+1)*24)}));
        const sun = {...circle('sun',0,0,184,paper),keys:zoom(.89,1.08)};
        const stars = repeat(34,i=>circle('star-'+i,(i*.618%1-.5)*w,-145-(i*163%350),i%4+1,paper));
        return {name:design===7?'First light':'Last light',layers:design===7?[sky,...stars,sun,...hills]:[
          {...sky,y:0,height:h,opacity:.74},...stars,
          ...repeat(33,i=>rect('tower-'+i,(i-16)*64,605,62,450+Math.sin(3*i)*260,night)),
          {...sun,r:135},
        ]};
      }
      case 8: case 25: {
        const corners = repeat(4,i=>({...line('corner-'+i,'M -252 -144 V -252 H -144',fg,13),rotate:i*90}));
        const ticks = repeat(60,i=>({...group('degree-'+i,[
          rect('notch-'+i,0,-362,6,i%5?22:64,fg,3)]),rotate:6*i}));
        return {name:design===8?'Focus ring':'Lock on',layers:[
          group('finder',corners,zoom(design===8?1.56:.7)),
          ...(design===8 ? [group('scale',ticks,spin(-21,7)),{...ring('rim',412,fg,4),opacity:.6}] :
            [{...ring('lock',182,signal,7),rotate:-90,keys:[{at:0,draw:.15},{at:1,draw:1}]}]),
        ]};
      }
      case 9: {
        const cards = repeat(13,i=>{
          const n=i-6;
          return {...rect('card-'+i,116*n,Math.abs(n)*17,328,498,
            n===0?paper:n%2?accent:mix(ink,paper,i/13),21),rotate:n*5,stroke:bg,strokeWidth:6};
        });
        return {name:'Storyboards',layers:[group('stack',cards,spin(-9,9)),circle('tab',0,0,105,paper)]};
      }
      case 10: {
        const bars = repeat(61,i=>{
          const power = Math.abs(Math.sin(i*.871)*Math.cos(.33*i));
          return {...rect('level-'+i,(i-30)*w/60,0,w/105,80+power*770,i%4?fg:signal,12),
            keys:[{at:0,scaleY:.21+.65*Math.sin(i*.2)**2},{at:1,scaleY:1}]};
        });
        return {name:'Audio levels',layers:[group('levels',bars,drift(28)),circle('hub',0,0,114,bg)]};
      }
      case 11: {
        const rollers = repeat(9,i=>({...rect('stripe-'+i,(i-4)*266,0,265,3600,mix(accent,fg,i/10)),
          keys:[{at:0,scaleY:.5,opacity:.6},{at:1,scaleY:1,opacity:.95}]}));
        return {name:'Grade',layers:[group('swatches',rollers,spin(30,47)),
          {...rect('sample',0,0,240,240,ink,42),stroke:paper,strokeWidth:6}]};
      }
      case 12: {
        const pips = repeat(27,i=>({...group('radial-'+i,[
          {...rect('beam-'+i,0,-375,56,400,i%3?fg:accent,28),
            keys:[{at:0,scaleY:.42+.56*Math.sin(i*2)**2},{at:1,scaleY:1}]}]),rotate:i*360/27}));
        return {name:'Exposure',layers:[group('aperture',pips,spin(-12,18))]};
      }
      case 13: case 23: {
        const copy = design===23 && brief.copy.trim() ? brief.copy : brand.trim();
        // Reserve space for wide glyphs, the full horizontal drift and the
        // fixed mark between the two lines, including on square canvases.
        const size = Math.min(246,w*.78/copy.length);
        const words = repeat(2,i=>({type:'text',id:'type-'+i,text:copy,size,y:(i?1:-1)*Math.min(h*.31,340),
          fill:fg,spacing:-size*.056,weight:800,keys:drift((i?1:-1)*Math.min(91,w*.05)),
          ...(design===13 && {gradient:{type:'linear',colors:[soft,accent,soft],angle:45}})}));
        return {name:design===13?'Wordmark':'Tagline',layers:words};
      }
      case 15: {
        const tracks = repeat(7,i=>({...group('rail-'+i,[rect('slot-'+i,0,0,12,812,fg,6),
          {...rect('fader-'+i,0,0,134,66,i===3?ink:signal,14),stroke:bg,strokeWidth:7,
            keys:[{at:0,y:255*Math.sin(i*2),easing:'out'},{at:1,y:272*Math.cos(2*i)}]}]),
          x:(i-3)*211}));
        return {name:'Mix',layers:[...tracks,circle('dial',0,0,105,bg)]};
      }
      case 16: {
        const slate = (id:string) => [
          rect(id+'-base',464,0,928,88,ink,8),
          ...repeat(6,i=>({...rect(id+'-stripe-'+i,84+i*150,0,66,86,paper),rotate:32})),
        ];
        return {name:'Slate',layers:[
          rect('board',0,84,928,604,ink,33),
          {...group('clap',slate('upper'),spin(-16,0)),x:-464,y:-271},
          {...group('rail',slate('lower')),x:-464,y:-181,scaleY:-1},
          line('lines','M -400 135 H 400 M -400 238 H 400 M -122 135 V 348 M 184 135 V 348',paper,6),
          circle('rivet',-428,-264,16,accent),
        ]};
      }
      case 17: {
        const holes = repeat(6,i=>{
          const angle = i*Math.PI/3;
          return circle('spoke-'+i,267*Math.sin(angle),267*Math.cos(angle),101,bg);
        });
        return {name:'Spool',layers:[line('tape','M 0 408 H 1450',ink,22),group('reel',[
          circle('outer',0,0,418,ink),circle('plate',0,0,393,paper),
          ...holes,ring('ring',145,ink,6),ring('spindle',121,accent,7),
        ],spin(-22,34))]};
      }
      case 20: {
        const dots = repeat(11,i=>({
          ...group('row-'+i,repeat(19,j=>circle('dot-'+i+'-'+j,(j-9)*104,0,
            Math.max(2,49-4*Math.hypot(i-5,j-9)),(i+j)%5?fg:signal))),
          y:(i-5)*104,keys:drift((i%2?-1:1)*44),
        }));
        return {name:'Halftone',layers:[...dots,circle('clear',0,0,151,bg)]};
      }
      default: {
        const clips = repeat(14,i=>rect('clip-'+i,(i%7-3)*336,(i<7?-1:1)*109,322,190,
          i===3 || i===10 ? signal : i%3 ? soft : fg,22));
        return {name:'Playhead',layers:[group('cut',clips,drift(-180)),
          rect('playhead',0,0,10,960,fg),circle('knob',0,-430,30,fg),circle('punch',0,0,125,bg)]};
      }
    }
  };
  return {...stage(),background:bg,ink:fg};
}
