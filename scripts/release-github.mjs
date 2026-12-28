import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {checkDraft, releasePlan, ReleaseError} from './macRelease.ts';

const {CHANNEL, VERSION, GITHUB_SHA, GITHUB_EVENT_NAME, GITHUB_REF, MANIFEST_SHA256} = process.env;
const operation = process.argv[2];
const repo = 'aaf1007/cue';
const read = (cmd, ...args) => execFileSync(cmd, args, {encoding: 'utf8'}).trim();
const api = (route, ...args) => JSON.parse(read('gh', 'api', 'repos/' + repo + '/' + route, ...args));
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const commit = read('git', 'rev-parse', 'HEAD');
if (GITHUB_REF !== 'refs/heads/main' || GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    GITHUB_SHA !== commit || VERSION !== version || api('commits/main').sha !== commit) {
  throw new ReleaseError('Run the workflow on current main with the exact package version.');
}
const tags = api('tags?per_page=100', '--paginate', '--slurp').flat().map(tag => tag.name);
const plan = releasePlan(version, CHANNEL, tags);
const releases = () => api('releases?per_page=100', '--paginate', '--slurp').flat()
  .filter(release => release.tag_name === plan.tag);
if (releases().length) throw new ReleaseError('A release or draft already exists for ' + plan.tag);
if (operation === 'preflight') {
  console.log('Ready to prepare', plan.tag, CHANNEL, commit);
} else if (operation === 'publish' && /^[0-9a-f]{64}$/.test(MANIFEST_SHA256)) {
  const files = [...plan.files, 'SHA256SUMS.txt'].map(file => 'dist/release/assets/' + file);
  read('gh', 'release', 'create', plan.tag, '--repo', repo, '--target', commit, '--draft', '--generate-notes',
    '--title', 'Cue ' + version + ' for Apple silicon (' + CHANNEL + ')', '--prerelease=' + plan.prerelease, ...files);
  const [draft, duplicate] = releases();
  if (!draft || duplicate || checkDraft(draft, plan, commit) !== MANIFEST_SHA256) {
    throw new ReleaseError('Could not verify the uploaded draft against the signing job. Check the draft before retrying.');
  }
  const published = api('releases/' + draft.id, '--method', 'PATCH', '-F', 'draft=false',
    '-F', 'prerelease=' + plan.prerelease, '-f', 'make_latest=' + !plan.prerelease);
  console.log(published.html_url);
} else {
  throw new ReleaseError('Expected preflight or publish with a verified asset manifest.');
}
