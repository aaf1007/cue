import {side} from './referenceMotion.ts';
import {distance, intermediateFrame} from './referenceTransitions.ts';

export type Frame = {
  brightness:number; chroma:number; warmth:number;
  paletteShift:number; detail:number; distributed:boolean;
  change:number; changedArea:number; shifted:boolean; screenUpdate:boolean; changedDetails:'shared'|'replaced'|'page'|undefined; slide:number; regions:Uint8Array;
};

// Weak jumps in an otherwise still view can be a menu opening on one side,
// or controls loading onto the same light/dark surface. A full solid-color
// swap has no contrasting controls, so it remains a possible edit.
function screenUpdate(previous:Buffer, frame:Buffer):boolean {
  const halves = [0,0,0,0];
  const contrasting = [0,0,0,0];
  let light = 0, dark = 0, contrast = 0, brighter = 0, darker = 0;
  for (let i = 0; i < frame.length; i += 3) {
    const delta = Math.abs(frame[i]-previous[i]) + Math.abs(frame[i+1]-previous[i+1]) +
      Math.abs(frame[i+2]-previous[i+2]);
    if (delta > 36) {
      const difference = frame[i]+frame[i+1]+frame[i+2]-previous[i]-previous[i+1]-previous[i+2];
      if (difference > 36) brighter++;
      if (difference < -36) darker++;
      const pixel = i/3;
      const x = pixel%side < side/2 ? 0 : 1, y = pixel < side*side/2 ? 2 : 3;
      halves[x]++;
      halves[y]++;
      if (delta > 120) {
        contrasting[x]++;
        contrasting[y]++;
        contrast++;
      }
    }
    if (Math.min(frame[i],frame[i+1],frame[i+2],previous[i],previous[i+1],previous[i+2]) > 190) light++;
    if (Math.max(frame[i],frame[i+1],frame[i+2],previous[i],previous[i+1],previous[i+2]) < 65) dark++;
  }
  const pixels = side*side;
  if (Math.min(...halves) < .01*pixels) return true;
  // A highlight can clear a faint tint on the adjacent button. Require
  // a mostly neutral interface before ignoring those secondary changes.
  if (light+dark >= .75*pixels && contrast > .1*pixels &&
      halves.some((count,i) => count < .1*pixels && contrasting[i] < .01*pixels)) return true;
  // Loading an empty form changes most pixels in one direction. Two pale
  // views can instead have sizeable regions getting both lighter and darker.
  return Math.max(light,dark) >= .75*pixels && Math.min(brighter,darker) < .1*pixels &&
    contrast > .005*pixels && contrast < .15*pixels;
}

// Two recordings of the same application can share a textured backdrop
// while text changes across the title, document and status area at once.
function changedDetails(before:Buffer, after:Buffer):Frame['changedDetails'] {
  const rows = new Uint8Array(side), columns = new Uint8Array(side);
  const fixed = [0,0,0,0], changed = [0,0,0,0];
  const removed = [0,0], added = [0,0];
  let stationary = 0, menuBar = false;
  const light = (image:Buffer, i:number) => (image[i]+image[i+1]+image[i+2])/3;
  for (let y=0;y<side;y++) {
    let menu = 0;
    for (let x=0;x<side;x++) {
      const i = 3*(y*side+x);
      const a = light(before,i), b = light(after,i);
      const delta = Math.abs(b-a);
      if (delta>3 && delta<12) continue;
      const oldColumn = x>0 && Math.abs(a-light(before,i-3))>=8;
      const newColumn = x>0 && Math.abs(b-light(after,i-3))>=8;
      const oldEdge = oldColumn || (y>0 && Math.abs(a-light(before,i-3*side))>=8);
      const newEdge = newColumn || (y>0 && Math.abs(b-light(after,i-3*side))>=8);
      const q = (x<side/2 ? 0 : 1) + (y<side/2 ? 0 : 2);
      if (delta<=3) {
        stationary++;
        if (oldEdge && newEdge) fixed[q]++;
        if (oldColumn && newColumn) menu++;
      } else if (oldEdge || newEdge) {
        changed[q]++;
        const half = y<side/2 ? 0 : 1;
        if (oldEdge && !newEdge) removed[half]++;
        if (newEdge && !oldEdge) added[half]++;
        // A vertical scrollbar can move beside a fixed title or footer.
        if (x>=2 && x<side-2) rows[y]++;
        columns[x]++;
      }
    }
    // A fixed strip of icons at the screen edge suggests in-app navigation.
    if ((y===0 || y===side-1) && !rows[y] && menu>=side/3) menuBar = true;
  }
  // Two pale documents may share almost no texture. Require both the
  // disappearance and arrival of detail above and below the center. A
  // newly loaded form or uniform dimming mostly changes edges one way.
  const occupied = (n:number) => n>=2;
  const spansView = (axis:Uint8Array) => axis.findLastIndex(occupied)-axis.findIndex(occupied)>=side*.75;
  const kept = fixed.reduce((sum,n) => sum+n,0);
  const page = Math.min(...changed)>=side && Math.min(...removed,...added)>=side/2 ? 'page' : undefined;
  if (menuBar) return page;
  if (Math.min(...changed)>=side/2 && Math.min(...removed,...added)>=side/4 &&
      2*Math.min(removed[0]+removed[1],added[0]+added[1])>=3*kept &&
      spansView(rows) && spansView(columns)) return 'replaced';
  if (stationary<side*side/2 || Math.min(...fixed,...changed)<2) return page;
  // Ignore isolated cursor motion and a single panel or line of text.
  const margin = Math.ceil(side/10);
  if (rows.subarray(0,margin).some(occupied) && rows.subarray(-margin).some(occupied) &&
      rows.filter(occupied).length>=side/3 && columns.filter(occupied).length>=side/2) return 'shared';
  return page;
}

// A page can travel one viewport in two sampled steps. Match the part
// that remains visible in both frames after removing any side padding.
function pageOffset(before:Buffer, after:Buffer, change:number):number {
  if (change<3 || change>=40) return 0;
  const black = (x:number) => {
    for (let i=x*3;i<before.length;i+=side*3) {
      if (Math.max(before[i],before[i+1],before[i+2],after[i],after[i+1],after[i+2])>12) return false;
    }
    return true;
  };
  let margin = 0;
  while (margin<side/4 && black(margin) && black(side-1-margin)) margin++;
  const width = side-2*margin;
  const edge = margin ? margin+1 : 0; // A sample can mix image and padding.
  let offset = 0, best = Math.min(4,change/3);
  for (let dx=-Math.floor(width*.75);dx<=width*.75;dx++) {
    if (Math.abs(dx)<width/4) continue;
    const left = edge+Math.max(0,-dx), right = side-edge-Math.max(0,dx);
    const samples = 3*(right-left)*side;
    let error = 0, stationary = 0, detail = 0;
    for (let y=0;y<side && error<best*samples;y++) {
      const first = 3*(y*side+left), last = 3*(y*side+right);
      for (let i=first;i<last;i++) {
        error+=Math.abs(after[i]-before[i+3*dx]);
        stationary+=Math.abs(after[i]-before[i]);
        if (i>=first+3) detail+=Math.abs(after[i]-after[i-3]);
      }
    }
    if (error>=best*samples || 3*error>=stationary || error>=detail) continue;
    best=error/samples;
    offset=dx/(width-(margin ? 1 : 0));
  }
  return offset;
}

// A terminal can move several lines in one frame. Compare the shared
// content below the window controls, ignoring newly revealed lines. A
// good match must explain at least half the change on textured rows.
function verticalScroll(before:Buffer, after:Buffer):boolean {
  const inset = Math.floor(side/16);
  for (let dy=-side/2;dy<=side/2;dy++) {
    if (!dy) continue;
    const top = inset+Math.max(0,-dy), bottom = side-inset-Math.max(0,dy);
    const area = (bottom-top)*(side-2*inset);
    let moved=0, error=0, texture=0;
    for (let y=top;y<bottom;y++) {
      const start = 3*(y*side+inset);
      for (let i=start;i<start+3*(side-2*inset);i+=3) {
        const value = after[i+1];
        moved+=Math.abs(value-before[i+1]);
        error+=Math.abs(value-before[i+1+3*dy*side]);
        texture+=Math.abs(value-after[i-2]);
      }
    }
    if (moved>area*10 && texture>area*8 && error*2<moved) return true;
  }
  return false;
}

export function spatialChange(previous:Buffer|undefined, frame:Buffer,
  {change,changedArea,detail,paletteShift}:Pick<Frame,'change'|'changedArea'|'detail'|'paletteShift'>):
  Pick<Frame,'shifted'|'screenUpdate'|'changedDetails'|'slide'> {
  const large = change>=10 && changedArea>=.14;
  if (!previous) return {shifted:false, screenUpdate:false, changedDetails:undefined, slide:0};
  if (large && change<40 && paletteShift<.1 && detail>=10 && verticalScroll(previous,frame)) {
    return {shifted:true,screenUpdate:true,changedDetails:undefined,slide:0};
  }
  const update = large && change<40 && screenUpdate(previous,frame);
  const weak = change<17 || changedArea<.25 || update;
  const details = weak && change>=3 && change<40 ? changedDetails(previous,frame) : undefined;
  const overlay = (large || details==='replaced') &&
    (persistentToolbar(previous,frame,change) || desktopOverlay(previous,frame,changedArea));
  // Distributed replacement can look like a form loading on a pale
  // background. A fixed toolbar or window surround still wins.
  const eligible = details==='replaced' || details==='page' || (!update && change<17 && changedArea<.5);
  // Check scrolling even for a faint redraw. Only large shifts contribute
  // to the existing multi-frame pan test.
  const shifted = (large || !!details) && shiftedFrame(previous,frame,change);
  return {slide:pageOffset(previous,frame,change), shifted:large && shifted,
    changedDetails:eligible && !overlay && !shifted ? details : undefined, screenUpdate:large && (overlay || update)};
}

// A tab or dialog can replace most of the page. Look for a persistent row
// of controls above it. Ignore the outer margins, and require horizontal
// detail across the bar so a letterbox or watermark cannot hide a real cut.
function persistentToolbar(before:Buffer, after:Buffer, frameChange:number):boolean {
  const margin = side/8, rows = Math.floor(side/12);
  const width = (side-2*margin)/4;
  const rowSamples = width*3, samples = rows*rowSamples;
  let stable = 0, detailed = 0, fixedMenu = true;
  for (let section = 0; section < 4; section++) {
    let change = 0, texture = 0;
    for (let y = 0; y < rows; y++) {
      const start = 3*(y*side+margin+section*width);
      for (let i = start; i < start+rowSamples; i++) {
        change += Math.abs(before[i]-after[i]);
        texture += Math.abs(before[i]-before[i-3]);
      }
      if (y === 0 && (change > 3*rowSamples || texture <= 3*rowSamples)) fixedMenu = false;
    }
    if (change > 3*samples) continue;
    stable++;
    if (texture > 3*samples) detailed++;
  }
  // Switching tabs can change part of the toolbar. A fixed system menu
  // above it is useful evidence only if half the toolbar also persists.
  return (stable === 4 && detailed >= 3) || (frameChange < 40 && fixedMenu && detailed >= 2);
}

// A large window can replace half a desktop instantly while the wallpaper
// on every side stays still. A modal instead darkens the same wallpaper.
// Look for structure in that background so a solid matte around a real cut
// or a plain change of color still counts.
function desktopOverlay(before:Buffer,after:Buffer,area:number):boolean {
  const rows = new Uint8Array(side), columns = new Uint8Array(side);
  const low = [255,255,255,255], high = [0,0,0,0];
  let a=0,b=0,aa=0,ab=0,bb=0,count=0;
  let brighter=0,darker=0;
  for (let y=0;y<side;y++) for (let x=0;x<side;x++) {
    const index=3*(y*side+x);
    const old = (before[index]+before[index+1]+before[index+2])/3;
    const next = (after[index]+after[index+1]+after[index+2])/3;
    if (area<.75 && Math.abs(next-old)>24) {
      rows[y]++;
      columns[x]++;
    }
    if (x>=side/4 && x<3*side/4 && y>=side/4 && y<3*side/4) {
      if (next>old+8) brighter++;
      if (old>next+8) darker++;
    }
    // For a window the backing remains unchanged. For a dimmed page,
    // compare the side margins away from the dialog and the title bar.
    if (area<.75) {
      if (Math.abs(next-old)>6) continue;
      const quadrant = (y<side/2 ? 0 : 2)+(x<side/2 ? 0 : 1);
      low[quadrant] = Math.min(low[quadrant],old);
      high[quadrant] = Math.max(high[quadrant],old);
    } else {
      if (y<side/10 || (x>=side/5 && x<4*side/5) || x===0 || x===side-1) continue;
      // Shared black padding and its partially covered boundary can make
      // unrelated pages correlate. Check one sample toward the outer edge.
      const outer = index+(x<side/2 ? -3 : 3);
      if (Math.max(before[outer],before[outer+1],before[outer+2],after[outer],after[outer+1],after[outer+2])<12) continue;
    }
    count++;
    a+=old; b+=next; aa+=old*old; ab+=old*next; bb+=next*next;
  }
  if (count<side*side*.1) return false;
  const varianceA = aa-a*a/count;
  const varianceB = bb-b*b/count;
  if (area<.75) {
    // A panel title or cursor can change outside the new window. Ignore
    // sparse rows and columns, and keep the box close to the changed area.
    const substantial = (length:number) => length >= side/4;
    const left = columns.findIndex(substantial), right = columns.findLastIndex(substantial);
    const top = rows.findIndex(substantial), bottom = rows.findLastIndex(substantial);
    if (right<left || left<2 || top<2 || right>=side-2 || bottom>=side-2) return false;
    const fill=area*side*side/((right-left+1)*(bottom-top+1));
    // A watermark can give a solid matte high variance in just one corner.
    return fill>.7 && fill<1.15 && Math.min(varianceA,varianceB)>100*count &&
      high.filter((value,i) => value-low[i]>24).length >= 3;
  }
  const revealed = a>b ? brighter : darker;
  if (revealed<side*side*.012 || Math.min(varianceA,varianceB)<20*count) return false;
  const correlation = (ab-a*b/count)/Math.sqrt(varianceA*varianceB);
  // The same texture should explain most of the variation on the dimmed sides.
  return correlation>Math.SQRT1_2 && Math.min(a,b)<.86*Math.max(a,b);
}

// Fast pans can look like a sequence of jump cuts after frame duplication.
// Check the overlapping pixels, quitting as soon as a shift cannot explain
// enough of the difference. A single reframing can still be a real cut.
function shiftedFrame(previous:Buffer, frame:Buffer, change:number):boolean {
  for (let dy = -side/4; dy <= side/4; dy++) {
    for (let dx = -side/4; dx <= side/4; dx++) {
      if (!dx && !dy) continue;
      const left = Math.max(0,-dx), right = Math.min(side,side-dx);
      const top = Math.max(0,-dy), bottom = Math.min(side,side-dy);
      const delta = 3 * (dy * side + dx);
      const area = (right-left)*(bottom-top);
      // Screen diagonal offsets on a sparse grid before comparing the
      // full overlap. This keeps large noisy sequences bounded.
      const rough = area / 36 * 3 * .75 * change;
      let error = 0;
      for (let y = top+2; y < bottom && error < rough; y += 6) {
        for (let x = left+2; x < right; x += 6) {
          const i = 3 * (y*side + x);
          error += Math.abs(frame[i]-previous[i+delta])+Math.abs(frame[i+1]-previous[i+delta+1])+
            Math.abs(frame[i+2]-previous[i+delta+2]);
        }
      }
      if (error >= rough) continue;
      const limit = area * 3 * .38 * change;
      error = 0;
      for (let y = top; y < bottom && error < limit; y++) {
        const end = 3 * (y*side + right);
        for (let i = 3 * (y*side + left); i < end; i++) error += Math.abs(frame[i] - previous[i+delta]);
      }
      if (error < limit) return true;
    }
  }
  return false;
}

// A 10 fps source on the 30 fps grid holds one intermediate image for three
// frames. Compare successive distinct images on either side of each spike.
function blendStep(frames:Frame[], broad:boolean[], i:number, gap:number):boolean {
  function neighbor(start:number, direction:-1|1):number | undefined {
    for (let d = 1; d < gap; d++) {
      const next = start + d * direction;
      if (!frames[next]) break;
      if (frames[next].change >= 1) return next;
    }
  }
  function blends(start:number, end:number):boolean {
    if (!intermediateFrame(frames[start-1],frames[start],frames[end])) return false;
    if (end-start < 2 || !broad[start] || !broad[end]) return true;
    // A held color inside a montage can be exactly halfway between its
    // neighbors. Keep both cuts when the surrounding beats change direction.
    const left = neighbor(start,-1), right = neighbor(end,1);
    if (!left || !right || !broad[left] || !broad[right]) return true;
    return intermediateFrame(frames[left-1],frames[start-1],frames[start]) ||
      intermediateFrame(frames[start],frames[end],frames[right]);
  }
  const before = neighbor(i,-1), after = neighbor(i,1);
  return (before !== undefined && blends(before,i)) || (after !== undefined && blends(i,after));
}

type Candidate = {frame:number; strong:boolean};

// A short modal can dim almost the entire window before revealing the
// original page again. Require both the dimmed backing and an undimmed
// foreground region, so a real cut away to another color still counts.
function dimmedDialog(frames:Frame[], start:number, end:number):boolean {
  for (let i = start+1; i < end; i++) if (frames[i].change > 2) return false;
  const before = frames[start-1].regions;
  const {change,regions} = frames[start];
  let background = 0, dialog = false;
  for (let i = 0; i < regions.length; i += 3) {
    const dimming = (before[i]-regions[i]+before[i+1]-regions[i+1]+before[i+2]-regions[i+2])/3;
    if (dimming >= .75*change && dimming <= 1.25*change) background++;
    const cell = i/3;
    if (cell >= 4 && cell < 12 && cell%4 !== 0 && cell%4 !== 3 && dimming < .9*change) dialog = true;
  }
  return background >= 12 && dialog;
}

// A graphic can reveal its background first and fill in two frames later.
// Count the first step only when both spikes would otherwise suppress one
// another and the picture is stable on either side.
function stagedReveal(frames:Frame[], broad:boolean[], i:number):boolean {
  if (broad[i] || !broad[i+2] || frames[i].changedArea < .4 || frames[i].shifted || frames[i+2].shifted) return false;
  if (frames[i+2].change >= 2.25*frames[i].change) return false;
  const surroundings = [i-2,i-1,i+1,i+3,i+4];
  return surroundings.every(j => frames[j] && frames[j].change*3 < frames[i].change) &&
    distance(frames[i-1].regions,frames[i+2].regions) >= 35;
}

// A change can be visible during fast camera motion or occupy just the
// subject of a fixed-camera shot. In both cases require a new palette and
// spatial evidence on both sides, away from the candidate boundary.
function sustainedChange(frames:Frame[], i:number, adjacent:number, movement:number):boolean {
  if (i < 3 || !frames[i+2] || frames[i].shifted) return false;
  const {change,changedArea,paletteShift,distributed,detail} = frames[i];
  const start = frames[i-3], before = frames[i-1], end = frames[i+2];
  const held = distance(start.regions,end.regions);
  const nearby = Math.max(before.paletteShift,frames[i+1].paletteShift);
  if (paletteShift < 2*nearby) return false;
  if (change >= 40 && changedArea >= .5 && paletteShift >= .35) {
    return Math.min(before.change,frames[i+1].change) >= 2 &&
      change >= 1.5*adjacent && change >= 1.35*movement && held >= .45*change;
  }
  // A jump cut can keep the same room and framing. Require a pose change
  // across the center with some motion both before and after it. A paused
  // desktop with a new dialog usually lacks that motion.
  if (!distributed || detail < 7 || paletteShift < .07 || change < 5*adjacent ||
      Math.min(before.change,frames[i+1].change) < .04 || adjacent < .4) return false;
  const jump = distance(before.regions,frames[i].regions);
  const drift = Math.max(distance(start.regions,before.regions),distance(frames[i].regions,end.regions));
  return jump >= 4 && jump >= 2*drift && held >= .6*jump;
}

// A hand or an object can cover the lens for a single frame in a match
// cut. Count the reveal once only if the original view does not return.
function coveredLens(frames:Frame[], i:number):boolean {
  if (i < 3 || !frames[i+2]) return false;
  const cover = frames[i-1];
  if (cover.detail > 3 || cover.brightness > 60 ||
      ![cover,frames[i]].every(frame => frame.changedArea > .85 && frame.paletteShift > .7)) return false;
  return frames[i-2].detail > 5 && frames[i].detail > 5 &&
    distance(frames[i-3].regions,frames[i+2].regions) > 28;
}

// A recording can cut from a stationary view into a scrolling page, or
// back out of it. Look for a change in color distribution and detail across
// the whole screen, with continuous movement on just one side of the cut.
function scrollingBoundary(frames:Frame[],i:number):boolean {
  const cut = frames[i];
  if (cut.shifted || cut.change<10 || cut.changedArea<.2 || cut.paletteShift<.1 ||
      i<4 || i+3>=frames.length) return false;
  // For larger changes we skip the detail scan. Require two measured shifts
  // in that case so a color change alone cannot create a cut.
  if (!cut.changedDetails && (cut.changedArea<.5 || cut.paletteShift<.35)) return false;
  const before = frames.slice(i-3,i), after = frames.slice(i+1,i+4);
  const moving = (span:Frame[]) => span.filter(frame=>frame.change>=cut.change/3 &&
    (cut.changedDetails || frame.shifted)).length>=2;
  const still = (span:Frame[]) => span.every(frame=>frame.change<1);
  return (still(before) && moving(after) || moving(before) && still(after)) &&
    [...before,...after].every(frame=>frame.paletteShift*2<cut.paletteShift && frame.change*1.25<cut.change);
}

export function boundaries(frames:Frame[], fps:number):Candidate[] {
  const gap = Math.max(1,Math.round(.15*fps));
  const hold = Math.min(2,gap);
  const quiet = Math.max(2,gap-1);
  const cuts:Candidate[] = [];
  const broad = frames.map(({change,changedArea,regions,paletteShift},i) => i > 0 && change >= 40 &&
    changedArea >= .5 && (distance(frames[i-1].regions,regions) >= 30 ||
      (changedArea >= .85 && paletteShift >= .6 && distance(frames[i-1].regions,regions) >= 20)));
  for (let i = 1; i < frames.length; i++) {
    const {change,changedArea,shifted} = frames[i];
    // Require a quiet interval on both sides. A scroll or gradual redraw
    // can also change text in distant parts of a window.
    const details = frames[i].changedDetails;
    const detailCut = details && details!=='page' && frames.slice(Math.max(0,i-quiet),i+quiet+1).every(frame =>
      frame===frames[i] || frame.change<(details==='replaced' ? change/3 : 1));
    if (!detailCut && (change < 10 || changedArea < .14)) continue;
    const adjacent = Math.max(frames[i-1].change,frames[i+1]?.change ?? 0);
    const movement = Math.max(adjacent,frames[i-2]?.change ?? 0, frames[i+2]?.change ?? 0);
    const sustained = sustainedChange(frames,i,adjacent,movement) || scrollingBoundary(frames,i);
    if ((change < 17 || changedArea < .25 || (frames[i].screenUpdate && adjacent < 2)) && !sustained && !detailCut) continue;
    if (frames.length-i < gap && frames[i].brightness < 5 && frames.slice(i).every(f=>f.brightness < 5)) continue;
    // A second large spike two samples away may be a second rapid cut.
    // Smaller spikes have to stand out from movement across both samples.
    const strong = broad[i] && change >= 4*adjacent &&
      [i-2,i+2].every(j => !frames[j] || broad[j] || change >= 2.25*frames[j].change);
    if (!strong && change < 2.25*movement && !stagedReveal(frames,broad,i) && !sustained && !coveredLens(frames,i)) continue;
    if (blendStep(frames,broad,i,gap)) continue;
    const slide = frames[i].slide;
    if (slide && frames.slice(Math.max(0,i-gap+1),i+gap).some(next =>
      next!==frames[i] && Math.abs(Math.abs(slide+next.slide)-1)<=2/side)) continue;
    if (shifted && frames.slice(Math.max(0,i-gap+1),i+gap).some(f => f !== frames[i] && f.shifted)) continue;

    const last = cuts.at(-1);
    // Compare the scene before a flash or short modal to the returning image.
    if (last && i-last.frame <= .5*fps && distance(frames[last.frame-1].regions,frames[i].regions) < 8 &&
        (i-last.frame < gap || dimmedDialog(frames,last.frame,i))) {
      cuts.pop();
      continue;
    }
    if (last && i-last.frame < gap) {
      if (!strong || !last.strong || i-last.frame < hold) {
        if (change > frames[last.frame].change) cuts[cuts.length-1] = {frame:i,strong};
        continue;
      }
    }
    cuts.push({frame:i,strong});
  }
  return cuts.filter(({frame,strong}) => Math.min(frame,frames.length-frame) >= (strong ? hold : gap));
}
