import {inspectPicture, listPictures} from './pictures.ts';
import {cachedSpeech} from './speech.ts';
import type {Sample} from './assistantProvider.ts';
import {mediaOwner, projectPath} from './paths.ts';
import type {FilmInput} from './motionFilm.ts';
import {motionPrompt} from './motionDirector.ts';
import {readStoryboardFrames, referenceSheets} from './referenceSheets.ts';
import type {FinishedReference} from './finishedReference.ts';
import type {DesktopMedia} from '../shared/desktopLibrary.ts';
import type {SpokenWord} from '../shared/captions.ts';
import type {DesktopRequest} from '../shared/desktopAgent.ts';
import type {EditDoc} from '../shared/types.ts';
import {SceneError} from '../shared/scene.ts';
import {toStoryboard, type Storyboard} from '../shared/storyboard.ts';
import {speechFrame} from '../shared/motionBrief.ts';

type Sources = {edit:EditDoc; protected:(src:string)=>boolean; reference?:FinishedReference; referenceFile?:DesktopMedia};

export async function filmInput(req:Pick<DesktopRequest,'project'|'motion'>, snapshot:Sources, signal?:AbortSignal):Promise<FilmInput> {
  const {project,motion} = req;
  if (!motion) throw new SceneError('Choose a motion brief.');
  const {edit,reference} = snapshot;
  const pictures = [motion.logo,...motion.pictures].filter((item):item is string=>!!item);
  const ratios:Record<string,number> = {};
  let logoColor:string|undefined;
  if (pictures.length) {
    const known = await listPictures(project);
    for (const src of new Set(pictures)) {
      const file = known.find(picture=>picture.src===src);
      const measureColor = src===motion.logo && !!reference && motion.parts.includes('palette');
      const picture = file && await inspectPicture(project,src,{signal,measureColor});
      if (!picture) {
        throw new SceneError('A selected brand image is missing or unreadable. Choose it again.');
      }
      if (measureColor) logoColor = picture.color;
      ratios[src]=file.ratio ?? 1;
    }
  }
  let brief = motion;
  if (brief.word && brief.mode==='overlay') {
    const words:Record<string,SpokenWord[]> = Object.create(null);
    for (const {src} of edit.clips) {
      if (snapshot.protected(src) || Object.hasOwn(words,src)) continue;
      words[src] = await cachedSpeech(project,src);
    }
    const at = speechFrame(edit,words,brief.word);
    if (at===undefined) throw new SceneError('Could not find those words. Transcribe the take in Script or choose a frame.');
    brief = {...brief,at};
  }
  return {edit,brief,ratios,...(logoColor && {logoColor}),...(reference && {storyboard:toStoryboard(reference)})};
}

export async function prepareArtwork(req:DesktopRequest, snapshot:Sources, signal:AbortSignal):
  Promise<{prompt:string; samples:Sample[]; film:FilmInput}> {
  const film = await filmInput(req,snapshot,signal);
  const {brief,storyboard} = film;
  const prompt = motionPrompt(film,{advice:req.policy==='Ask',suggestion:req.motionSuggestion,referenceShot:req.referenceShot});
  if (!brief.stills.length) return {prompt,samples:[],film};
  if (!storyboard || !snapshot.referenceFile || req.reference?.kind!=='file' || !req.reference.frames) {
    throw new SceneError('Review the stills you want to share.');
  }
  const frames = [...brief.stills].sort((a,b)=>a-b);
  const {samples,guide} = await selectedReferenceStills(req.project,snapshot,{
    board:storyboard,frames,timing:brief.parts.includes('timing'),signal,
  });
  return {prompt:guide+prompt,samples,film};
}

export async function selectedReferenceStills(project:string, snapshot:Pick<Sources,'referenceFile'|'protected'>,
  {board,frames,timing,signal}:{board:Storyboard; frames:number[]; timing:boolean; signal:AbortSignal}) {
  const src = snapshot.referenceFile?.src;
  if (!src || !/^raw\/[^/]+\.(mov|mp4|m4v|mkv|webm)$/i.test(src) || snapshot.protected(src)) {
    throw new SceneError('Choose an available, unprotected reference video.');
  }
  const file = projectPath(mediaOwner(project),src);
  const images = await readStoryboardFrames({file,board,frames,signal});
  return referenceSheets({images,frames,board,timing,signal});
}
