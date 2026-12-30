import {createHash} from 'node:crypto';

export class ReleaseError extends Error {}

const numericVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

export function releasePlan(version: string, channel: string, tags: string[]) {
  if (!numericVersion.test(version) || (channel !== 'preview' && channel !== 'stable')) {
    throw new ReleaseError('Expected a numeric Cue version and preview or stable channel.');
  }
  for (const tag of tags) {
    if (tag.startsWith('v') && numericVersion.test(tag.slice(1)) &&
        version.localeCompare(tag.slice(1), 'en', {numeric: true}) <= 0) {
      throw new ReleaseError('Choose a version newer than ' + tag + ' across both release channels.');
    }
  }
  const stem = 'Cue-' + version;
  return {
    tag: 'v' + version, channel, prerelease: channel === 'preview',
    title: channel === 'preview' ? 'Cue ' + version + ' · Public beta for Apple silicon' : 'Cue ' + version + ' for Apple silicon (stable)',
    files: [stem + '-arm64.dmg', stem + '-arm64.zip', stem + '-media-sources.tar.gz'],
  };
}

type Draft = {
  id: number; tag_name: string; draft: boolean; prerelease: boolean; target_commitish: string;
  assets: {name: string; state: string; size: number; digest: string}[];
};

export function checkDraft(draft: Draft, plan: ReturnType<typeof releasePlan>, commit: string) {
  if (!draft.draft || draft.tag_name !== plan.tag || draft.prerelease !== plan.prerelease ||
      draft.target_commitish !== commit || !Number.isSafeInteger(draft.id)) {
    throw new ReleaseError('The release must be a draft for the selected channel and exact main commit.');
  }
  const digest = (name: string): string => {
    const asset = draft.assets.find(item => item.name === name);
    if (!asset || asset.state !== 'uploaded' || !(asset.size > 0) || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) {
      throw new ReleaseError('Missing or incomplete release asset: ' + name);
    }
    return asset.digest.slice(7);
  };
  // Reconstruct the exact shasum output from GitHub's independent upload digests.
  const manifest = plan.files.map(name => digest(name) + '  ' + name + '\n').join('');
  const hash = createHash('sha256').update(manifest).digest('hex');
  if (draft.assets.length !== plan.files.length + 1 || digest('SHA256SUMS.txt') !== hash) {
    throw new ReleaseError('Unexpected release assets or mismatched checksums.');
  }
  return hash;
}
