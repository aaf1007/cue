import type {Story} from '../shared/team.ts';
import type {EditDoc} from '../shared/types.ts';
import type {MotionScene, SceneLayer} from '../shared/scene.ts';
import {validateTimeline} from '../shared/motionTimeline.ts';

// No fonts, media paths, rendering code or keyframes come from the provider.
function linesOf(text:string):string[] {
  const lines:string[]=[];
  const segments=new Intl.Segmenter(undefined,{granularity:'grapheme'});
  let line='';
  let width=0;
  for (const word of text.trim().split(/\s+/)) {
    const letters=Array.from(segments.segment(word),part=>part.segment);
    if (line && width+letters.length>13) {
      lines.push(line);
      width=0;
      line='';
    }
    if (line) {line+=' ';width++;}
    for (const letter of letters) {
      if (width===14) {lines.push(line);width=0;line='';}
      line+=letter;
      width++;
    }
  }
  return [...lines,line];
}

const colors=[
  ['#2058dc','#ffffff','#ffec87'],
  ['#fff2cd','#172337','#ff633d'],
  ['#182236','#fbf6ec','#9de3cc'],
];

export function teamStoryboard({shots}:Story):EditDoc {
  const canvas={width:1080,height:1920};
  let from=0;
  const scenes=shots.map(({text,seconds},index):MotionScene=>{
    const [background,ink,accent]=colors[index%colors.length];
    const lines=linesOf(text);
    const longest=Math.max(...lines.map(line=>Array.from(line).length));
    const lineOffset=(lines.length-1)/2;
    const size=Math.floor(Math.min(132,864/longest,500/(1+lineOffset*1.15)));
    const layers:SceneLayer[]=lines.map((line,i)=>{
      const y=960+(i-lineOffset)*size*1.15;
      return {id:'line-'+i,name:'Line '+(i+1),type:'text',text:line,x:540,y,size,weight:800,fill:ink,
        keys:[{at:0,y:y+42,opacity:.6,easing:'out'},{at:Math.min(.45,(.22+i*.05)/seconds),y,opacity:1}]};
    });
    for(let i=0;i<shots.length;i++) {
      layers.push({id:'beat-'+i,name:'Beat '+(i+1),type:'rect',x:540+(i-(shots.length-1)/2)*42,
        y:1520,width:30,height:12,rx:4,fill:i===index?accent:ink,opacity:i===index?1:.35});
    }
    const scene:MotionScene={version:1,id:'card-'+index,...canvas,name:text.trim(),background,from,frames:seconds*30,layers};
    from+=scene.frames;
    return scene;
  });
  const edit:EditDoc={version:2,...canvas,clips:[],texts:[],fps:30,scenes};
  validateTimeline(edit);
  return edit;
}
