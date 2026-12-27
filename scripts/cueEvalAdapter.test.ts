import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {readKit} from './cueEvalAdapter.ts';
import {motionSize} from '../shared/motionBrief.ts';
import {emptyEdit} from '../shared/types.ts';

test('the study canvas is authoritative even when the prompt describes other aspect ratios', async t => {
  const workDir = await mkdtemp(path.join(tmpdir(), 'cue-canvas-'));
  t.after(() => rm(workDir, {recursive: true, force: true}));
  const assetsDir = path.join(workDir, 'assets');
  await mkdir(assetsDir);
  for (const [width, height, prompt] of [
    [1280, 720, 'Animate a landscape reveal.'], [720, 1280, 'Turn the 16:9 still into a portrait.'],
    [960, 960, 'Reveal the original portrait in a square.'],
  ] as const) {
    const {brief} = await readKit({phase: 'initial', prompt, width, height, duration: 5, fps: 30,
      model: 'offline', effort: 'medium', timeoutMs: 1, output: 'unused', assetsDir, workDir}, workDir);
    assert.equal(brief.format, 'project');
    assert.deepEqual(motionSize({...emptyEdit(), width, height}, brief), {width, height});
  }
});
