import {recordingSources} from '../shared/visuals.ts';
import {createHmac, randomBytes} from 'node:crypto';
import {readFileSync, statSync} from 'node:fs';
import type {Express, Request, Response} from 'express';
import type {MaskCorrectionResult, MaskCorrectionReview} from '../shared/maskCorrections.ts';
import {sourceRulesForEdit} from '../shared/sourcePrivacy.ts';
import {normalizeEdit} from '../shared/texts.ts';
import {editHash} from './chat.ts';
import {DesktopDamageError, desktopLibrary, requireDesktopSource, requireDesktopVideo, verifyDesktopMembership} from './desktopLibrary.ts';
import {invalidatePrivatePreviews} from './desktopStorage.ts';
import {withProjectWrite} from './desktopWrites.ts';
import {DESKTOP, mediaOwner, projectPath} from './paths.ts';
import {SourcePrivacyError, withMaskCorrections} from './sourcePrivacy.ts';
import {validate} from './validate.ts';

const warning = 'This changes protection across all cuts and linked copies of this recording. Earlier areas may become visible. '
  + 'Removing the last protection permits previews and future sharing of frames and speech. Other shots’ masks still apply. '
  + 'Review old MP4s separately. Cue cannot change or recall files already shared.';
const limitation = 'Only earlier masks from this exact shot and recording can be corrected. Masks from other shots, other videos or unknown origins stay protected.';
const changed = 'The cut, recording or protections changed, or this review expired. Review the saved video again.';
const secret = randomBytes(32);
const lifetime = 5 * 60_000;

type Input = {base: string; token?: string};
function input(req: Request, confirming: boolean): Input | undefined {
  const {base, token, confirm, ...extra} = req.body ?? {};
  const match = req.get('If-Match');
  if (typeof base !== 'string' || !/^[a-f0-9]{12}$/.test(base) || Object.keys(extra).length ||
    (match !== undefined && match !== base && match !== '"' + base + '"')) return;
  if (confirming) {
    if (confirm !== true || typeof token !== 'string' || !token || token.length > 128) return;
    return {base, token};
  }
  if (confirm === undefined && token === undefined) return {base};
}

function identity(id: string, rel: string): string | undefined {
  const stat = statSync(projectPath(id, rel), {bigint: true, throwIfNoEntry: false});
  return stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

type Result = MaskCorrectionReview | MaskCorrectionResult;
async function inspect(id: string, {base, token}: Input): Promise<Result> {
  requireDesktopVideo(id);
  const owner = mediaOwner(id);
  const videos = (await desktopLibrary()).videos.filter(video => video.projectId === owner);
  await verifyDesktopMembership(owner);
  const raw = readFileSync(projectPath(id, 'edit.json'), 'utf8');
  if (base !== editHash(raw)) throw new SourcePrivacyError(changed);
  const saved = JSON.parse(raw);
  validate(saved);
  const {edit, warnings} = normalizeEdit(saved);
  if (warnings.length || new Set(edit.clips.map(clip => clip.id)).size !== edit.clips.length) throw new SourcePrivacyError(changed);
  sourceRulesForEdit(edit);
  const sources = [...recordingSources(edit)];
  if (sources.some(src => !src.startsWith('raw/'))) throw new SourcePrivacyError(changed);
  const stamps = () => JSON.stringify([
    identity(id, 'edit.json'), identity(owner, '.studio/library.json'),
    ...videos.map(video => identity(video.id, '.studio/membership.json')), ...sources.map(src => identity(id, src)),
  ]);
  const files = stamps();
  for (const src of sources) await requireDesktopSource(id, src);
  // This reads the existing ledger itself. Do it outside the ledger lock and before
  // permitting any release, so cleanup failure always leaves the stronger rules in force.
  if (token) await invalidatePrivatePreviews(id);
  const expires = token ? Number(token.split('.')[0]) : Date.now() + lifetime;
  function checkCurrent(): void {
    requireDesktopVideo(id);
    if (mediaOwner(id) !== owner || expires <= Date.now() || files !== stamps() ||
      raw !== readFileSync(projectPath(id, 'edit.json'), 'utf8')) throw new SourcePrivacyError(changed);
  }
  return withMaskCorrections<Result>({
    id, edit, videos: videos.map(video => video.id), checkCurrent,
    decide(proposals, fingerprint) {
      // No grant survives a restart. Bind the full saved bytes as well as the editor's short base.
      const scope = createHmac('sha256', secret).update(JSON.stringify([expires, owner, id, videos, files, raw, fingerprint])).digest();
      const choices = proposals.map(proposal => ({
        ...proposal, token: expires + '.' + createHmac('sha256', scope).update(JSON.stringify(proposal)).digest('base64url'),
      }));
      if (!token) return {result: {base, choices, warning, limitation}};
      const confirmed = proposals[choices.findIndex(choice => choice.token === token)];
      if (!confirmed) throw new SourcePrivacyError(changed);
      const {stillProtected, remainingProblem} = confirmed;
      return {result: {base, stillProtected, remainingProblem}, confirmed};
    },
  });
}

export function registerMaskCorrections(app: Express): void {
  if (!DESKTOP) return;
  for (const action of ['review', 'confirm']) {
    app.post('/api/desktop/videos/:id/mask-corrections/' + action, async (req: Request, res: Response) => {
      const request = input(req, action === 'confirm');
      if (!request) {
        res.status(400).json({error: 'Review the saved cut and confirm a single correction.'});
        return;
      }
      try {
        const id = String(req.params.id);
        res.json(await withProjectWrite(id, () => inspect(id, request)));
      } catch (error) {
        if (error instanceof DesktopDamageError || error instanceof SourcePrivacyError) res.status(error.status).json({error: error.message});
        else res.status(409).json({error: 'Cue couldn’t verify the saved video and its recordings. Check the files and try again.'});
      }
    });
  }
}
