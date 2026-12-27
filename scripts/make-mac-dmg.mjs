// Wrap a prepared Cue.app without touching the installed app or Finder's open windows.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DesktopBuildError} from './desktopBuild.ts';
import {cueMark} from '../shared/cueMark.ts';

const [bundle, output, identity, ...extra] = process.argv.slice(2);
const local = identity === '--local';
if (extra.length || !output || (!local && !/^[a-f0-9]{40}$/i.test(identity ?? ''))) {
  throw new DesktopBuildError('Usage: node scripts/make-mac-dmg.mjs <Cue.app> <output directory> <Developer ID SHA-1 or --local>');
}
const run = (cmd, ...args) => execFileSync(cmd, args, {stdio:'inherit'});
const app = fs.realpathSync(bundle);
const {version} = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf8'));
const dmg = path.join(fs.realpathSync(output), 'Cue-' + version + '-arm64' + (local ? '-local' : '') + '.dmg');
if (fs.lstatSync(dmg, {throwIfNoEntry:false})) throw new DesktopBuildError('Refusing to replace ' + dmg);
run('/usr/bin/codesign', '--verify', '--deep', '--strict', app);
if (!local) run('/usr/bin/xcrun', 'stapler', 'validate', app);

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-dmg-'));
try {
  const svg = path.join(work, 'install.svg');
  const background = path.join(work, 'install.png');
  fs.writeFileSync(svg, `<svg width="620" height="380" viewBox="0 0 620 380" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="surface" x2="1" y2="1">
        <stop stop-color="#e1f4ff"/><stop offset=".55" stop-color="#f4f5ff"/><stop offset="1" stop-color="#e9e2ff"/>
      </linearGradient>
    </defs>
    <rect width="620" height="380" fill="url(#surface)"/>
    <path d="${cueMark}" transform="translate(268 40)" fill="#2b56d5"/>
    <text x="306" y="64" font-family="Helvetica Neue" font-weight="700" font-size="29" fill="#181d34">Cue</text>
    <text x="310" y="106" text-anchor="middle" font-family="Helvetica Neue" font-size="17" fill="#414762">Drag Cue into Applications to install</text>
    <path d="M285 214h50m-17-17 17 17-17 17" fill="none" stroke="#4d67e2" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`);
  for (const [width, suffix] of [[620, ''], [1240, '@2x']]) {
    run('/usr/bin/sips', '-s', 'format', 'png', '-Z', String(width), svg, '--out', path.join(work, 'install' + suffix + '.png'));
  }
  const settings = path.join(work, 'install.json');
  fs.writeFileSync(settings, JSON.stringify({
    title:'Cue', background, icon:path.join(app, 'Contents/Resources/electron.icns'),
    'icon-size':108, 'text-size':14, window:{size:{width:620, height:380}},
    contents:[
      {type:'file', path:app, x:162, y:214},
      {type:'link', path:'/Applications', x:458, y:214},
    ],
  }));
  const image = path.join(work, 'Cue.dmg');
  run('dmgbuild', '-s', settings, 'Cue', image);
  if (!local) run('/usr/bin/codesign', '--timestamp', '--identifier', 'com.aaf1007.cue.dmg', '--sign', identity, image);
  run('/usr/bin/hdiutil', 'verify', image);
  // Finder metadata added by an image builder can invalidate a previously valid app.
  const mount = path.join(work, 'volume');
  fs.mkdirSync(mount);
  run('/usr/bin/hdiutil', 'attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, image);
  try {
    run('/usr/bin/codesign', '--verify', '--deep', '--strict', path.join(mount, 'Cue.app'));
    if (fs.readlinkSync(path.join(mount, 'Applications')) !== '/Applications') {
      throw new DesktopBuildError('Missing Applications shortcut.');
    }
  } finally {
    run('/usr/bin/hdiutil', 'detach', mount);
  }
  fs.copyFileSync(image, dmg, fs.constants.COPYFILE_EXCL);
  console.log(local ? 'Local rehearsal only' : 'Ready for disk image notarization', dmg);
} finally {
  fs.rmSync(work, {recursive:true, force:true});
}
