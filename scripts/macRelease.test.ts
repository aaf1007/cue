import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {checkDraft, releasePlan, ReleaseError} from './macRelease.ts';
import {macUpdate} from '../desktop/releases.ts';

const sha = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const preview = releasePlan('0.1.10', 'preview', ['v0.1.9']);
const manifest = preview.files.map(file => digest + '  ' + file + '\n').join('');
const hash = createHash('sha256').update(manifest).digest('hex');
const draft = {
  id: 1, draft: true, prerelease: true, tag_name: preview.tag, target_commitish: sha,
  assets: [...preview.files, 'SHA256SUMS.txt'].map(name => ({
    name, state: 'uploaded', size: 123, digest: 'sha256:' + (name === 'SHA256SUMS.txt' ? hash : digest),
    browser_download_url: 'https://github.com/aaf1007/cue/releases/download/' + preview.tag + '/' + name,
  })),
};

for (const channel of ['preview', 'stable'] as const) {
  test(channel + ' draft maps to the correct Cue update feed', () => {
    const plan = releasePlan('0.1.10', channel, ['v0.1.9']);
    assert.equal(plan.title, channel === 'preview'
      ? 'Cue 0.1.10 · Public beta for Apple silicon'
      : 'Cue 0.1.10 for Apple silicon (stable)');
    const release = {...draft, prerelease: plan.prerelease};
    assert.equal(checkDraft(release, plan, sha), hash);
    for (const installed of ['preview', 'stable'] as const) {
      const client = {current: '0.1.9', channel: installed};
      assert.equal(macUpdate([release], client), undefined);
      const update = macUpdate([{...release, draft: false}], client);
      assert.equal(update?.version, installed === 'stable' && channel === 'preview' ? undefined : '0.1.10');
    }
  });
}

for (const version of ['0.1.0', '0.1.9', '0.01.10', '0.1.10-beta', 'v0.2.0', '0.2']) {
  test('refuses reused, older or unsupported version ' + version, () => {
    assert.throws(() => releasePlan(version, 'stable', ['v0.1.9']), ReleaseError);
  });
}

test('unknown channels cannot fall through to stable', () => {
  assert.throws(() => releasePlan('1.0.0', 'test', []), ReleaseError);
});

for (const [reason, change] of Object.entries({
  published: {draft: false}, channel: {prerelease: false}, tag: {tag_name: 'v1.0.0'}, commit: {target_commitish: 'main'},
  missing: {assets: draft.assets.slice(1)}, extra: {assets: [...draft.assets, draft.assets[0]]},
  digest: {assets: draft.assets.map(asset => ({...asset, digest: 'sha256:' + 'c'.repeat(64)}))},
  incomplete: {assets: draft.assets.map(asset => ({...asset, state: 'new'}))},
})) {
  test('rejects an invalid draft before publication: ' + reason, () => {
    assert.throws(() => checkDraft({...draft, ...change}, preview, sha), ReleaseError);
  });
}
