import type {DesktopLibrary, DesktopMedia, DesktopProject, DesktopVideo, NewVideoInput} from '../../shared/desktopLibrary.ts';
import type {SpokenWord} from '../../shared/captions.ts';
import type {DesktopRequest, RequestPreview} from '../../shared/desktopAgent.ts';
import type {AgentReply} from '../../shared/assistant.ts';
import type {ProviderAvailability} from '../../shared/providers.ts';
import {req, sendFile} from '../api.ts';

const projectPath = (id: string): string => '/api/desktop/projects/' + encodeURIComponent(id);
const mediaPath = (project: string, media: string): string => projectPath(project) + '/media/' + encodeURIComponent(media);

type ProjectChange = Partial<Pick<DesktopProject, 'title' | 'defaultStyleId'>>;
type VideoChange = Partial<Pick<DesktopVideo, 'title' | 'mediaIds'>>;

export const desktopApi = {
  library: (): Promise<DesktopLibrary> => req('GET', '/api/desktop/library'),
  createProject: (title: string): Promise<DesktopProject> => req('POST', '/api/desktop/projects', {title}),
  updateProject: (id: string, change: ProjectChange): Promise<DesktopProject> => req('PATCH', projectPath(id), change),
  createVideo: (input: NewVideoInput): Promise<DesktopVideo> => req('POST', '/api/desktop/videos', input),
  updateVideo: (id: string, change: VideoChange): Promise<DesktopVideo> =>
    req('PATCH', '/api/desktop/videos/' + encodeURIComponent(id), change),
  media: (project: string, signal?: AbortSignal): Promise<DesktopMedia[]> =>
    req('GET', projectPath(project) + '/media', undefined, {}, {signal}),
  importMedia: (id: string, file: File, signal?: AbortSignal): Promise<{src: string; mediaId: string}> =>
    sendFile('/api/project/' + encodeURIComponent(id) + '/import?name=' + encodeURIComponent(file.name), file, signal),
  relink: async (project: string, media: string, file: File): Promise<void> => {
    await sendFile(mediaPath(project, media) + '/relink', file);
  },
  transcript: async (project: string, media: string, transcribe = false, signal?: AbortSignal): Promise<SpokenWord[]> => {
    const {words} = await req<{words: SpokenWord[]}>(transcribe ? 'POST' : 'GET', mediaPath(project, media) + '/words', undefined, {}, {signal});
    return words;
  },
  agents: (signal?: AbortSignal): Promise<ProviderAvailability> => req('GET', '/api/agents', undefined, {}, {signal}),
  prepare: (input: DesktopRequest, signal?: AbortSignal): Promise<RequestPreview> =>
    req('POST', '/api/desktop/requests', input, {}, {signal}),
  send: (id: string, signal?: AbortSignal): Promise<AgentReply> =>
    req('POST', '/api/desktop/requests/' + encodeURIComponent(id) + '/send', undefined, {}, {signal}),
  revoke: async (id: string): Promise<void> => {
    await req('DELETE', '/api/desktop/requests/' + encodeURIComponent(id));
  },
};
