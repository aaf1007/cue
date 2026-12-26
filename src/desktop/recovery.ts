import type {DamagedVideo, DesktopRecovery, DraftOffer, RecoveryRequest} from '../../shared/desktopLibrary.ts';
import {HttpError} from '../api.ts';

export type RecoveryClient = {
  recovery: (projectId: string, signal?: AbortSignal) => Promise<DesktopRecovery>;
  repair: (projectId: string, input: RecoveryRequest) => Promise<DesktopRecovery>;
};
// confirmed: the server said so itself. Otherwise the video is healthy again, by this repair or another tool.
export type RepairResult = {repaired: boolean; confirmed?: true; report?: DesktopRecovery; problem?: string};
type Revision = NonNullable<DamagedVideo['revision']>;

const when = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'medium'});
const plural = (count: number, noun: string): string => count.toLocaleString() + ' ' + noun + (count === 1 ? '' : 's');
const includes = (report: DesktopRecovery, videoId: string): boolean => report.videos.some(video => video.id === videoId);
const versionName = (kind: Revision['kind'], stamp: number): string =>
  (kind === 'named' ? 'Named cut from ' : 'Automatic version from ') + when.format(stamp);

export function canRepair(video: DamagedVideo): boolean {
  return video.action === 'set-aside' || (video.action === 'restore' && !!video.revision);
}

// Only a video with no complete version left. The editor offers a draft of any other once its cut is open.
export function canReviewDraft(video: DamagedVideo): boolean {
  return !video.action && video.files.some(file => file.path === 'edit.json');
}

// Null until the creator has agreed to everything this repair can lose.
export function repairRequest(video: DamagedVideo, masksAccepted: boolean, offer?: DraftOffer): RecoveryRequest | null {
  if (offer) {
    if (!canReviewDraft(video) || offer.videoId !== video.id || offer.token !== video.token || !masksAccepted) return null;
    return {videoId: video.id, token: video.token, draftReceipt: offer.receipt, acceptUnverifiedMasks: true};
  }
  if (!canRepair(video) || (video.masksUncertain && !masksAccepted)) return null;
  return {videoId: video.id, token: video.token, ...(video.masksUncertain ? {acceptUnverifiedMasks: true} : {})};
}

export function canOpen(report: DesktopRecovery, videoId: string): boolean {
  return !report.damage && !includes(report, videoId);
}

function describeContents({clips, texts, seconds}: Pick<Revision, 'clips' | 'texts' | 'seconds'>): string {
  const total = Math.round(seconds);
  const length = Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  return [plural(clips, 'clip'), plural(texts, 'text'), length].join(' · ');
}

export function describeRevision(revision: Revision): {name: string; contents: string} {
  return {name: versionName(revision.kind, revision.stamp), contents: describeContents(revision)};
}

export const describeDraft = (offer: DraftOffer): string => describeContents(offer) + ' · ' + plural(offer.masks, 'privacy mask');

export function describeFile(path: string): string {
  if (path === 'edit.json') return 'Current cut';
  const match = /^\.studio\/(?:history\/edit|kept\/cut)-(\d+)\.json$/.exec(path);
  const stamp = Number(match?.[1]);
  if (!match || Number.isNaN(new Date(stamp).getTime())) return path;
  return versionName(path.startsWith('.studio/kept/') ? 'named' : 'history', stamp);
}

// drafts: the videos with a draft to review.
export function describeReport({damage, videos}: DesktopRecovery, drafts: ReadonlySet<string> = new Set()): {heading: string; text: string} {
  if (!damage && !videos.length) return {heading: 'Project available', text: 'Cue found no damaged edits in this project.'};
  if (!videos.some(video => canRepair(video) || drafts.has(video.id))) return {
    heading: 'Cue can’t repair this automatically',
    text: 'Restore the affected files from a backup, then check again.',
  };
  if (damage) return {
    heading: 'This project needs repair',
    text: 'Every video in this project stays closed until the problems below are repaired.',
  };
  return {
    heading: videos.length === 1 ? 'A video needs repair' : 'Some videos need repair',
    text: 'You can keep working on the other videos in this project.',
  };
}

// Sends the repair once. After any failure, only a new check says what happened, and the
// creator has to confirm again.
export async function submitRepair(
  client: RecoveryClient, projectId: string, request: RecoveryRequest, signal: AbortSignal,
): Promise<RepairResult> {
  try {
    const report = await client.repair(projectId, request);
    if (!includes(report, request.videoId)) return {repaired: true, confirmed: true, report};
    return {repaired: false, report, problem: 'This video still needs repair. Its files may have changed, so review the details again.'};
  } catch (failure) {
    let report: DesktopRecovery;
    try {
      report = await client.recovery(projectId, signal);
    } catch {
      return {repaired: false, problem: 'Cue couldn’t confirm the repair or read the files afterwards. Check again before you do anything else.'};
    }
    // The answer can be lost after the repair was made. A 4xx always means it wasn't.
    const refused = failure instanceof HttpError && failure.status < 500;
    if (!refused && canOpen(report, request.videoId)) return {repaired: true, report};
    return {repaired: false, report, problem: explainFailure(failure, report, request.videoId)};
  }
}

// A video that can't be read at all is left out of the report, so its absence isn't a repair.
function explainFailure(failure: unknown, report: DesktopRecovery, videoId: string): string {
  const reason = !(failure instanceof HttpError) ? 'Cue couldn’t confirm the repair, so it checked the files again.'
    : failure.status === 409 ? 'The files changed after Cue checked them, so nothing was repaired.'
    : 'The repair didn’t finish. ' + failure.message;
  if (includes(report, videoId)) return reason + ' Review the current details and confirm again.';
  return reason + (report.damage ? ' The project is still closed.' : ' This video no longer needs repair.');
}
