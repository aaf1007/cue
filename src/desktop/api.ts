import type {EngineRequest, EngineReview, RendererAction} from '../../shared/engineReview.ts';
import type {MotionProposal, MotionRequest} from '../../shared/motionBrief.ts';
import type {MotionScene} from '../../shared/scene.ts';
import {type MatchSetup, type MatchPreview} from '../../shared/referenceMatch.ts';
import type {DesktopLibrary, DesktopMedia, DesktopProject, DesktopRecovery, DesktopVideo, DraftOffer, DraftReviewRequest, NewVideoInput, RecoveryRequest} from '../../shared/desktopLibrary.ts';
import type {SpokenWord} from '../../shared/captions.ts';
import type {DesktopReply, DesktopRequest, DesktopSharing, RequestPreview} from '../../shared/desktopAgent.ts';
import type {ProviderAvailability} from '../../shared/providers.ts';
import type {MaskCorrectionResult, MaskCorrectionReview} from '../../shared/maskCorrections.ts';
import type {RecordingUsage, RemovalRequest, RemovedRecording} from '../../shared/desktopRemoval.ts';
import {req, sendFile} from '../api.ts';

const projectPath = (id: string): string => '/api/desktop/projects/' + encodeURIComponent(id);
const mediaPath = (project: string, media: string): string => projectPath(project) + '/media/' + encodeURIComponent(media);
const removedPath = (project: string, media: string): string => projectPath(project) + '/removed/' + encodeURIComponent(media);
const masksPath = (video: string): string => '/api/desktop/videos/' + encodeURIComponent(video) + '/mask-corrections';

type ProjectChange = {title?: string} & (
  {defaultStyleId?: string | null; inheritStyle?: never} | {inheritStyle: true; defaultStyleId?: never}
);
type VideoChange = Partial<Pick<DesktopVideo, 'title' | 'mediaIds'>>;

type WordRequest = {action: 'cached' | 'transcribe'; signal?: AbortSignal};

class SharingError extends Error {}

// A new renderer must replace the previous window's permissions. Never send in
// the gap between an older acknowledgment and a newer change, even on retry.
let sharingUpdate: Promise<void> | undefined;
function setSharing({allowFrames, allowTranscript}: DesktopSharing): Promise<void> {
  const sync = async (): Promise<void> => {
    const result = await req<{ok: true}>('POST', '/api/desktop/sharing', {allowFrames, allowTranscript});
    if (result?.ok !== true) throw new SharingError('Cue couldn’t confirm sharing settings.');
  };
  sharingUpdate = sharingUpdate ? sharingUpdate.then(sync, sync) : sync();
  return sharingUpdate;
}

async function withSharing<T>(dispatch: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const current = sharingUpdate;
  if (!current) throw new SharingError('Wait for Cue to confirm your sharing settings.');
  await current;
  signal?.throwIfAborted();
  if (current !== sharingUpdate) throw new SharingError('Your sharing settings changed. Send your message again.');
  return dispatch();
}

export const desktopApi = {
  setSharing,
  coverFrames:(project:string,base:string,signal:AbortSignal):Promise<{frame:number; face:boolean}[]> =>
    req('POST','/api/desktop/cover-frames',{project,base},{},{signal}),
  motionDraft: (input:MotionRequest, signal:AbortSignal):Promise<MotionProposal> =>
    req('POST','/api/desktop/motion/draft',input,{}, {signal}),
  reviewEngine: (input:EngineRequest, signal:AbortSignal):Promise<EngineReview> =>
    req('POST','/api/desktop/motion/engine-review',input,{}, {signal}),
  renderEngine: (token:string, signal:AbortSignal):Promise<MotionProposal> =>
    req('POST','/api/desktop/motion/engine-run',{token,approve:true},{}, {signal}),
  declineEngine: (token:string):Promise<{cancelled:true}> =>
    req('POST','/api/desktop/motion/engine-run',{token,approve:false}),
  changeRenderer: (input:MotionRequest, action:RendererAction, signal:AbortSignal):Promise<MotionProposal> =>
    req('POST','/api/desktop/motion/renderer',{...input,action},{}, {signal}),
  checkMotion: (input:MotionRequest, check:string, signal:AbortSignal):Promise<{ok:true}> =>
    req('POST','/api/desktop/motion/draft',{...input,check},{}, {signal}),
  motionParameters: (input:{project:string; base:string; scene:string; params:Record<string,number>}, signal:AbortSignal):Promise<MotionScene> =>
    req('POST','/api/desktop/motion/parameters',input,{}, {signal}),
  match: (input:MatchSetup & {project:string; base:string}, signal:AbortSignal):Promise<MatchPreview> =>
    req('POST','/api/desktop/match',input,{}, {signal}),
  checkMatch: (input:MatchSetup & {project:string; base:string; check:string}, signal:AbortSignal):Promise<{ok:true}> =>
    req('POST','/api/desktop/match',input,{}, {signal}),
  library: (): Promise<DesktopLibrary> => req('GET', '/api/desktop/library'),
  recovery: (id: string, signal?: AbortSignal): Promise<DesktopRecovery> =>
    req('GET', projectPath(id) + '/recovery', undefined, {}, {signal}),
  reviewDraft: (id: string, input: DraftReviewRequest, signal?: AbortSignal): Promise<DraftOffer> =>
    req('POST', projectPath(id) + '/recovery/draft', input, {}, {signal}),
  repair: (id: string, input: RecoveryRequest): Promise<DesktopRecovery> =>
    req('POST', projectPath(id) + '/recovery', input),
  reviewMasks: (video: string, base: string, signal?: AbortSignal): Promise<MaskCorrectionReview> =>
    req('POST', masksPath(video) + '/review', {base}, {}, {signal}),
  correctMask: (video: string, base: string, token: string): Promise<MaskCorrectionResult> =>
    req('POST', masksPath(video) + '/confirm', {base, token, confirm: true}),
  createProject: (title: string): Promise<DesktopProject> => req('POST', '/api/desktop/projects', {title}),
  updateProject: (id: string, change: ProjectChange): Promise<DesktopProject> => req('PATCH', projectPath(id), change),
  createVideo: (input: NewVideoInput): Promise<DesktopVideo> => req('POST', '/api/desktop/videos', input),
  updateVideo: (id: string, change: VideoChange): Promise<DesktopVideo> =>
    req('PATCH', '/api/desktop/videos/' + encodeURIComponent(id), change),
  media: (project: string, signal?: AbortSignal): Promise<DesktopMedia[]> =>
    req('GET', projectPath(project) + '/media', undefined, {}, {signal}),
  usage: (project: string, media: string, signal?: AbortSignal): Promise<RecordingUsage> =>
    req('GET', mediaPath(project, media) + '/usage', undefined, {}, {signal}),
  remove: async (project: string, media: string, request: RemovalRequest): Promise<void> => {
    await req('POST', mediaPath(project, media) + '/remove', request);
  },
  removed: (project: string, signal?: AbortSignal): Promise<RemovedRecording[]> =>
    req('GET', projectPath(project) + '/removed', undefined, {}, {signal}),
  restore: async (project: string, media: string): Promise<void> => {
    await req('POST', removedPath(project, media) + '/restore', {});
  },
  revealRemoved: async (project: string, media: string): Promise<void> => {
    await req('POST', removedPath(project, media) + '/reveal', {});
  },
  importMedia: (id: string, file: File, signal?: AbortSignal): Promise<{src: string; mediaId: string}> =>
    sendFile('/api/project/' + encodeURIComponent(id) + '/import?scope=project&name=' + encodeURIComponent(file.name), file, signal),
  relink: async (project: string, media: string, file: File): Promise<void> => {
    await sendFile(mediaPath(project, media) + '/relink', file);
  },
  transcript: async (project: string, media: string, {action, signal}: WordRequest): Promise<SpokenWord[]> => {
    const method = action === 'transcribe' ? 'POST' : 'GET';
    const {words} = await req<{words: SpokenWord[]}>(method, mediaPath(project, media) + '/words', undefined, {}, {signal});
    return words;
  },
  localWords: async (project: string, media: string, {action, signal}: WordRequest): Promise<SpokenWord[]> => {
    const {words} = await req<{words: SpokenWord[]}>('POST', mediaPath(project, media) + '/local-words', {action}, {}, {signal});
    return words;
  },
  agents: (signal?: AbortSignal): Promise<ProviderAvailability> => req('GET', '/api/agents', undefined, {}, {signal}),
  prepare: (input: DesktopRequest, signal?: AbortSignal): Promise<RequestPreview> =>
    withSharing(() => req<RequestPreview>('POST', '/api/desktop/requests', input, {}, {signal}), signal),
  send: (id: string, signal?: AbortSignal): Promise<DesktopReply> =>
    withSharing(() => req<DesktopReply>('POST', '/api/desktop/requests/' + encodeURIComponent(id) + '/send', undefined, {}, {signal}), signal),
  revoke: async (id: string): Promise<void> => {
    await req('DELETE', '/api/desktop/requests/' + encodeURIComponent(id));
  },
};
