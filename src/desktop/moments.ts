import type {AgentTarget} from '../../shared/assistant.ts';
import {withAutoCaptions, type SpokenWord} from '../../shared/captions.ts';
import type {DesktopMedia, DesktopVideo} from '../../shared/desktopLibrary.ts';
import {protectedSource, sourceRulesForEdit} from '../../shared/sourcePrivacy.ts';
import type {EditDoc} from '../../shared/types.ts';
import {insertSource, InvalidSourceRange} from '../mediaEdit.ts';
import {newId} from '../util.ts';
import {canPreview, clipKey, currentSelection, findMoments, MediaChanged, previewRange, verifiedMedia, type Moment} from './library.ts';

type Input = {video: DesktopVideo; media: DesktopMedia[]; edit: EditDoc};
export type MomentScope = {video: DesktopVideo; sources: DesktopMedia[]};
export type Range = {start: number; end: number};
export type Candidate = {source: DesktopMedia; hit: Moment; range: Range};

// A project response can contain siblings' recordings and old clips still needed by this cut.
export function momentSources({video, media, edit}: Input): DesktopMedia[] {
  const {id, projectId, mediaIds} = video;
  if (!id || new Set(mediaIds).size !== mediaIds.length) throw new MediaChanged();
  const rows = verifiedMedia(projectId, media.filter(row => row.projectId === projectId));
  const hidden = protectedSource(sourceRulesForEdit(edit));
  const allowed = new Map(rows.filter(row => canPreview(row) && !hidden(row.src)).map(row => [row.id, row]));
  return mediaIds.flatMap(key => allowed.get(key) ?? []);
}

function hasRevision(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function assertCurrentSources({video,sources}: MomentScope, videos: DesktopVideo[], media: DesktopMedia[]): DesktopMedia[] {
  const matching = videos.filter(row => row.id === video.id);
  if (matching.length !== 1 || matching[0].projectId !== video.projectId ||
      JSON.stringify(matching[0].mediaIds) !== JSON.stringify(video.mediaIds)) throw new MediaChanged();
  // Check original identity first, then enforce the picker's stricter playback rules.
  const fresh = currentSelection(sources.map(clipKey), media, sources, 'attach');
  for (const [i,row] of fresh.entries()) {
    const prior = sources[i];
    if (!canPreview(row) || row.duration !== prior.duration) throw new MediaChanged();
    if (row.proxy === prior.proxy && row.revision === prior.revision) continue;
    if (prior.proxy !== null || !row.proxy || !hasRevision(row.sourceRevision) ||
        !hasRevision(prior.revision) || !hasRevision(row.revision)) throw new MediaChanged();
  }
  return fresh;
}

// Dropping an invalid timing could turn its two neighbours into a false match.
export function usableWords(words: SpokenWord[], duration: number): SpokenWord[] {
  if (!Array.isArray(words) || !words.every((word,i) => word && typeof word.text === 'string' && word.text.trim() &&
    Number.isFinite(word.from) && Number.isFinite(word.to) && word.from >= 0 && word.to > word.from &&
    word.to <= duration && (!i || word.from >= words[i-1].from))) return [];
  return words;
}

export function candidates(sources: DesktopMedia[], transcripts: Map<string, SpokenWord[]>, query: string): Candidate[] {
  if (!query.trim()) return [];
  return sources.flatMap(source => {
    const words = transcripts.get(source.id);
    if (!words || !canPreview(source)) return [];
    return findMoments(words, query).map(hit => {
      const {from, to} = previewRange(source.duration, hit);
      return {source, hit, range:{start:from, end:to}};
    });
  });
}

type Approval = {edit: EditDoc; source: DesktopMedia; range: Range; captionWords?: SpokenWord[]};

export function addMoment({edit, source, range, captionWords}: Approval): {edit: EditDoc; focus: AgentTarget} {
  if (!canPreview(source) || protectedSource(sourceRulesForEdit(edit))(source.src)) throw new MediaChanged();
  const {start,end} = range;
  const added = insertSource({edit, media:source, range:{start,end}});
  const focus: AgentTarget = {kind:'clip', id:added.id};
  if (!captionWords) return {edit:added.edit, focus};

  // Caption just the appended shot. Use the cut's caption look without regenerating any older words.
  const shot = {...edit, clips:added.edit.clips.slice(-1), sounds:[], texts:edit.texts.filter(text => text.auto)};
  const heard = {[source.src]:usableWords(captionWords, source.duration)};
  const {texts} = withAutoCaptions(shot, heard, 'highlight', () => newId('t'));
  if (!texts.length) throw new InvalidSourceRange('No timed words in this range. Adjust it or turn captions off.');
  return {edit:{...added.edit, texts:[...edit.texts,...texts]}, focus};
}
