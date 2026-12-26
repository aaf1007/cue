// node scripts/benchmark-desktop.mjs [--offline] [--staged] [--runs 10]
import {rm} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {makeCueRoot, startCue} from './desktop-test.mjs';
import {assertDisconnected, installedMiB, RSS_LIMITS, sampleMemory} from './desktopMetrics.ts';

const {values: {offline, staged, runs}} = parseArgs({options: {
  offline: {type: 'boolean', default: false},
  staged: {type: 'boolean', default: false},
  runs: {type: 'string', default: '10'},
}});
const count = Number(runs);
if (!Number.isSafeInteger(count) || count < 1) throw new Error('Expected a positive integer for --runs');

async function launch(root) {
  const page = await startCue({root, staged, offline});
  try {
    await sleep(750);
    const stop = sampleMemory(page.pid);
    await sleep(1250);
    return {launchMs: page.launchMs, idle: stop()};
  } finally {
    await page.close();
    if (offline) await assertDisconnected();
  }
}

function summarize(results) {
  const times = results.map(result => result.launchMs);
  const sorted = times.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const medianMs = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return {medianMs, launchMs: times, idlePeakRssMiB: results.map(result => result.idle.peakRssMiB),
    maxProcesses: Math.max(...results.map(result => result.idle.maxProcesses))};
}

console.log(staged ? 'Staged Cue' : 'Packaged Cue', offline ?
  'with loopback-only interface checks before and after each launch (no continuous enforcement).' :
  'without a network constraint.');
console.log('Fresh and reused empty profiles, one new process per launch. OS caches are not flushed.');
console.log('Timing ends at the first usable window reported by startCue, before any footage is loaded.');
console.log('Idle sampling begins 750 ms later and lasts 1250 ms at 250 ms intervals.', RSS_LIMITS);
const fresh = [];
const reused = [];
for (let i = 0; i < count; i++) {
  const root = await makeCueRoot();
  try {
    fresh.push(await launch(root));
    reused.push(await launch(root));
  } finally {
    await rm(root, {recursive: true, force: true, maxRetries: 5});
  }
}
console.log(JSON.stringify({
  fresh: summarize(fresh), reused: summarize(reused),
  appAllocatedMiB: staged ? undefined : installedMiB('dist/Cue-darwin-arm64/Cue.app'),
}, null, 2));
