import {listPictures, readablePicture} from './pictures.ts';
import {cachedSpeech} from './speech.ts';
import {referenceFrames, type Sample} from './assistantProvider.ts';
import {mediaOwner} from './paths.ts';
import type {FilmInput} from './motionFilm.ts';
import {motionPrompt} from './motionDirector.ts';
import type {FinishedReference} from './finishedReference.ts';
import type {DesktopMedia} from '../shared/desktopLibrary.ts';
import type {SpokenWord} from '../shared/captions.ts';
import type {DesktopRequest} from '../shared/desktopAgent.ts';
import type {EditDoc} from '../shared/types.ts';
import {SceneError} from '../shared/scene.ts';
import {selectedSampleTimes, toStoryboard} from '../shared/storyboard.ts';
import {speechFrame} from '../shared/motionBrief.ts';

type Sources = {edit:EditDoc; protected:(src:string)=>boolean; reference?:FinishedReference; referenceFile?:DesktopMedia};

export async function filmInput(req:Pick<DesktopRequest,'project'|'motion'>, snapshot:Sources, signal?:AbortSignal):Promise<FilmInput> {
  const {project,motion} = req;
  if (!motion) throw new SceneError('Choose a motion brief.');
  const {edit,reference} = snapshot;
  const pictures = [motion.logo,...motion.pictures].filter((item):item is string=>!!item);
  const ratios:Record<string,number> = {};
  if (pictures.length) {
    const known = await listPictures(project);
    for (const src of new Set(pictures)) {
      const file = known.find(picture=>picture.src===src);
      if (!file || !await readablePicture(project,src,signal)) {
        throw new SceneError('A selected brand image is missing or unreadable. Choose it again.');
      }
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
  return {edit,brief,ratios,...(reference && {storyboard:toStoryboard(reference)})};
}

export async function prepareArtwork(req:DesktopRequest, snapshot:Sources, signal:AbortSignal):
  Promise<{prompt:string; samples:Sample[]; film:FilmInput}> {
  const film = await filmInput(req,snapshot,signal);
  const {brief,storyboard} = film;
  const prompt = motionPrompt(film);
  const samples:Sample[] = [];
  if (brief.stills.length) {
    if (!storyboard || !snapshot.referenceFile || req.reference?.kind!=='file' || !req.reference.frames) {
      throw new SceneError('Review the stills you want to share.');
    }
    const times = selectedSampleTimes(storyboard,brief.stills);
    samples.push(...await referenceFrames(mediaOwner(req.project),snapshot.referenceFile,times,signal));
    if (samples.length!==times.length) throw new SceneError('One of these stills is unavailable. Choose the frames again.');
  }
  return {prompt,samples,film};
}
