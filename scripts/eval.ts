import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {prepare} from './eval/live.ts';
import {demo} from './eval/demo.ts';
import {collectDirection,directionTemplate,planDirection} from './eval/direction.ts';
import {importScores,makeReview} from './eval/review.ts';
import {report,remeasure} from './eval/report.ts';
import {StudyError, type Study} from './eval/protocol.ts';
import {runStudy} from './eval/run.ts';
import {readJson,studyDirectory,template,writeJson} from './eval/study.ts';

const help = `Cue motion evaluation
  node scripts/eval.ts init DIR
  node scripts/eval.ts direction-init DIR
  node scripts/eval.ts direction-plan DIR
  node scripts/eval.ts direction-collect DIR
  node scripts/eval.ts prepare DIR [LOCAL_CLONES]
  node scripts/eval.ts run DIR --live [--arm cue|launch|remotion] [--brief ID] [--run N]
  node scripts/eval.ts review DIR
  node scripts/eval.ts score DIR REVIEWER.json...
  node scripts/eval.ts report DIR
  node scripts/eval.ts measure DIR
  node scripts/eval.ts demo DIR

Choose a new folder outside Cue. Edit study.json before running. Each brief
lists approved local files, relative to DIR or absolute. Up to six stills are
optional. Use scope "launch" for 3 arms or "general" for Cue and Remotion.
Supply optional usdPerMillion input, cached and output rates for cost estimates.
Frame indices start at zero. Ranges end before the last index.

Direction studies use a separate folder. Fill in direction.json with the
recorded answers, storyboard choices and reactions. Direction-plan writes
one private card per session. These commands make no model requests.

On macOS, run npm run build:desktop to stage the pinned, isolated renderer.
Prepare fetches pinned skills and dependencies. LOCAL_CLONES uses local
launch-video-skill/ and remotion-skills/ clones and npm's offline cache.
Only run --live calls the signed-in model. It can incur charges and shares the
brief and approved inputs. Use dedicated non-sensitive evaluation material.
A repeated run skips every existing attempt including failures and active jobs.
Use --run 1 --arm cue --brief cue-launch for a one-attempt smoke check.

The demo generates local synthetic files and one intentional failed revision.
Measure recomputes local metrics on the saved outputs. Review creates a unique
HTML scorecard per reviewer. Provide each reviewer with only their HTML file
and its adjacent media/ folder. Keep panel.json and the study private. Score
imports downloaded forms. Report includes failed attempts and hides scores
until all reviewers submit. Unavailable telemetry remains unknown.`;

async function main(): Promise<void> {
  const {values,positionals:[command,input,...rest]} = parseArgs({allowPositionals:true,options:{
    help:{type:'boolean'},live:{type:'boolean'},arm:{type:'string'},brief:{type:'string'},run:{type:'string'},
  }});
  if (!command || values.help) return console.log(help);
  if (!input) throw new StudyError(help);
  const dir = studyDirectory(input);
  const file = path.join(dir,'study.json');
  if (command === 'score') return importScores(dir,rest);
  if (command === 'report') return report(dir);
  if (command === 'measure') return remeasure(dir);
  if (command === 'review' || command === 'demo') {
    const pages = command === 'demo' ? await demo(dir) : await makeReview(dir);
    console.log('Give each reviewer only their HTML file and the media/ folder.',...pages);
    return;
  }
  if (command === 'direction-init') {
    mkdirSync(dir,{mode:0o700});
    const config=path.join(dir,'direction.json');
    writeJson(config,directionTemplate());
    return console.log('Edit',config);
  }
  if (command === 'direction-plan') {
    const plan=await planDirection(dir);
    return console.log(plan.trials.length,'private session cards in',path.join(dir,'sessions'));
  }
  if (command === 'direction-collect') return console.log('Private comparison ready in',await collectDirection(dir));
  if (command === 'init') {
    mkdirSync(dir,{mode:0o700});
    writeJson(file,template());
    return console.log('Edit',file);
  }
  if (command === 'prepare') return prepare(dir,rest[0] && path.resolve(rest[0]));
  if (command === 'run' && values.live && !rest.length) {
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    process.once('SIGINT',stop);
    process.once('SIGTERM',stop);
    try {
      const results = await runStudy(dir,readJson<Study>(file),{
        signal:controller.signal,selection:{arm:values.arm,brief:values.brief,run:values.run === undefined ? undefined : Number(values.run)},
      });
      const failures = results.filter(r => r.status === 'failed');
      console.log(results.length,'new attempts,',failures.length,'failed.');
      if (failures.length) process.exitCode = 1;
    } finally {
      process.off('SIGINT',stop);
      process.off('SIGTERM',stop);
    }
    return;
  }
  throw new StudyError(help);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
