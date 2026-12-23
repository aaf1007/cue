// What the project picker lists, and in what order. The sort is kept per browser; the filter lasts one visit.
import type {ProjectSummary} from '../../shared/types.ts';

export type ProjectSort = 'name' | 'updated';
export type ProjectFilter = 'all' | 'unexported' | 'exported' | 'footage';

// In the order the picker shows them. none: what an empty list says when nothing was searched for.
export const FILTERS: Record<ProjectFilter, {label: string; none: string}> = {
  all: {label: 'All', none: 'No videos yet. Make one with + New video.'},
  unexported: {label: 'Not exported yet', none: 'No cuts waiting for a first export.'},
  exported: {label: 'Exported', none: 'No exported videos yet.'},
  footage: {label: 'Footage', none: 'No footage waiting to be cut.'},
};

// Every project is in exactly one. Exported means an mp4 exists, not that it still matches the cut.
const filterOf = (p: ProjectSummary): Exclude<ProjectFilter, 'all'> => (!p.hasEdit ? 'footage' : p.render ? 'exported' : 'unexported');

const byName = (a: ProjectSummary, b: ProjectSummary): number => a.name.localeCompare(b.name, undefined, {numeric: true});
// Newest first. Footage with no cut or render has no date (updated is 0), so it keeps the name order.
const byUpdated = (a: ProjectSummary, b: ProjectSummary): number => b.updated - a.updated || byName(a, b);

export function listProjects(projects: ProjectSummary[], query: string, filter: ProjectFilter, sort: ProjectSort): {videos: ProjectSummary[]; footage: ProjectSummary[]} {
  const s = query.trim().toLowerCase();
  const hit = (p: ProjectSummary): boolean => !s || p.name.toLowerCase().includes(s);
  const list = projects.filter((p) => (filter === 'all' || filterOf(p) === filter) && hit(p)).sort(sort === 'updated' ? byUpdated : byName);
  return {videos: list.filter((p) => p.hasEdit), footage: list.filter((p) => !p.hasEdit)};
}

export function emptyMessage(query: string, filter: ProjectFilter): string {
  const s = query.trim();
  if (!s) return FILTERS[filter].none;
  return `No videos match “${s}”${filter === 'all' ? '' : ` in “${FILTERS[filter].label}”`}.`;
}

const SORT_KEY = 'studio.projectSort';
export const sortFrom = (value: string | null): ProjectSort => (value === 'updated' ? 'updated' : 'name');

export function loadSort(): ProjectSort {
  try {
    return sortFrom(localStorage.getItem(SORT_KEY));
  } catch {
    return 'name';
  }
}

export function saveSort(sort: ProjectSort): void {
  try {
    localStorage.setItem(SORT_KEY, sort);
  } catch {}
}

// 75.3 → "1:15"
export const clock = (s: number): string => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;

export function ago(then: number, now: number): string {
  const minutes = Math.floor((now - then) / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / 60 / 24)}d ago`;
  const day = new Date(then);
  return day.toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: day.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric'});
}
