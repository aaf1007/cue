import type {DesktopLibrary} from '../../shared/desktopLibrary.ts';
import type {ProjectSummary} from '../../shared/types.ts';
import {mediaUrl} from '../api.ts';
import {clock} from '../components/projectList.ts';

export type VideoLink = {
  kind: 'video';
  id: string;
  title: string;
  projectTitle: string;
  duration: string;
  updated: number;
  cover: string | null;
};
type ProjectLink = {kind: 'project'; id: string; title: string; videos: VideoLink[]};
type NavigationItems = {projects: ProjectLink[]; videos: VideoLink[]; recent: VideoLink[]};

// A missing or revoked thumbnail stays blank. A frame from the source could reveal a masked recording.
function poster(summary: ProjectSummary | undefined): string | null {
  if (!summary?.cover || !/^thumbs\/(?!\.)[^/\\\x00-\x1f]+\.jpg$/i.test(summary.cover)) return null;
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(summary.name)) return null;
  return mediaUrl(summary.name, summary.cover, summary.coverRevision);
}

export function navigationItems(library: DesktopLibrary, summaries: ProjectSummary[], activeId: string): NavigationItems {
  // The editor's ProjectSummary.name identifies a video, even when two cuts share footage and a title.
  const byVideo = new Map<string, ProjectSummary | undefined>();
  for (const summary of summaries) byVideo.set(summary.name, byVideo.has(summary.name) ? undefined : summary);
  const projects = library.projects.map(({id, title}): ProjectLink =>
    ({kind: 'project', id, title: title.trim() || 'Untitled project', videos: []}));
  const byProject = new Map(projects.map(project => [project.id, project]));
  const videos: VideoLink[] = [];
  for (const video of library.videos) {
    const project = byProject.get(video.projectId);
    if (!project) continue;
    const summary = byVideo.get(video.id);
    const link: VideoLink = {
      kind: 'video', id: video.id, title: video.title.trim() || 'Untitled video', projectTitle: project.title,
      updated: Math.max(video.createdAt, summary?.updated ?? 0),
      duration: summary && summary.seconds > 0 ? clock(summary.seconds).padStart(5, '0') : 'Draft',
      cover: poster(summary),
    };
    videos.push(link);
    project.videos.push(link);
  }
  videos.sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId) || b.updated - a.updated);
  return {projects, videos, recent: videos.slice(0, 3)};
}

// Resolve at display time so a revoked thumbnail never becomes part of a saved style.
export function stylePosters(library: DesktopLibrary, summaries: ProjectSummary[]): Map<string, string> {
  const styleIds = new Map(library.videos.map(video => [video.id, video.styleId]));
  const posters = new Map<string, string>();
  for (const {id, cover} of navigationItems(library, summaries, '').videos) {
    const styleId = styleIds.get(id);
    if (styleId && cover && !posters.has(styleId)) posters.set(styleId, cover);
  }
  return posters;
}

const folded = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function searchNavigation({projects, videos}: NavigationItems, query: string): (ProjectLink | VideoLink)[] {
  const terms = folded(query.trim()).split(/\s+/);
  const matches = (text: string): boolean => {
    const title = folded(text);
    return terms.every(term => title.includes(term));
  };
  return [
    ...projects.filter(project => matches(project.title)),
    ...videos.filter(video => matches(video.projectTitle + ' ' + video.title)),
  ];
}
