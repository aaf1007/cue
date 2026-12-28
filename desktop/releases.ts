export type UpdateChannel = 'stable' | 'preview';
export type MacUpdate = {version: string; name: string; url: string; size: number; sha256: string};

const versionNumber = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const versions = new Intl.Collator('en', {numeric: true});

// GitHub orders releases by publication date. A backport can appear before a newer version.
export function macUpdate(releases: unknown, {current, channel}: {
  current: string; channel: UpdateChannel;
}): MacUpdate | undefined {
  if (!Array.isArray(releases) || !versionNumber.test(current)) throw new Error('Cannot compare Cue releases.');
  let latest: MacUpdate | undefined;
  for (const release of releases) {
    if (release?.draft !== false || typeof release.prerelease !== 'boolean' ||
        (release.prerelease && channel !== 'preview') || !Array.isArray(release.assets)) continue;
    const tag = release.tag_name;
    if (typeof tag !== 'string' || !tag.startsWith('v')) continue;
    const version = tag.slice(1);
    if (!versionNumber.test(version) || versions.compare(version, latest?.version ?? current) <= 0) continue;

    const name = `Cue-${version}-arm64.zip`;
    const url = `https://github.com/aaf1007/cue/releases/download/${tag}/${name}`;
    for (const asset of release.assets) {
      if (asset?.name !== name || asset.state !== 'uploaded' || asset.browser_download_url !== url ||
          !Number.isSafeInteger(asset.size) || asset.size <= 0 ||
          typeof asset.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) continue;
      latest = {version, name: 'Cue ' + version, url, size: asset.size, sha256: asset.digest.slice(7)};
    }
  }
  return latest;
}
