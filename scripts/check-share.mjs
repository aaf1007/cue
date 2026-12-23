// Sharing an export with a phone. The server it opens has that one file, at its own address, for this network and for as long
// as it is asked to, and Studio's own server is no more open than before. Its QR code is read back with the Mac's own reader.
// Then the card in the editor. STUDIO_REPO=<sandbox> STUDIO_PORT=4318 node scripts/check-share.mjs
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {macTool} from '../server/macTool.ts';
import {currentShare, lanAddress, startShare, stopShare} from '../server/share.ts';
import {sleep} from './cdp.mjs';
import {base, inEditor, makeProject, together} from './editor-page.mjs';

const film = (folder) => {
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=270x480:rate=30', '-t', '2', '-pix_fmt', 'yuv420p', path.join(folder, 'raw/a.mp4')]);
  fs.mkdirSync(path.join(folder, 'out'));
  fs.copyFileSync(path.join(folder, 'raw/a.mp4'), path.join(folder, 'out/day <1> & 2.mp4'));
  fs.writeFileSync(path.join(folder, 'out/secret.txt'), 'secret');
};
const made = await makeProject('share', film);
made.save({clips: [{id: 'one', src: 'raw/a.mp4', in: 0, out: 2}]});
const FILE = 'out/day <1> & 2.mp4';

const READ = {name: 'read-qr', needs: 'macOS', source: `
import CoreImage
import Foundation
@main struct Main {
  static func main() {
    let rows = CommandLine.arguments[1].split(separator: ",").map(Array.init)
    let (cell, edge) = (8, 4)
    let side = (rows.count + edge * 2) * cell
    var dots = [UInt8](repeating: 255, count: side * side)
    for (y, row) in rows.enumerated() { for (x, dot) in row.enumerated() where dot == "1" {
      for dy in 0..<cell { for dx in 0..<cell { dots[((y + edge) * cell + dy) * side + (x + edge) * cell + dx] = 0 } }
    } }
    let image = CIImage(bitmapData: Data(dots), bytesPerRow: side, size: CGSize(width: side, height: side), format: .L8, colorSpace: CGColorSpace(name: CGColorSpace.linearGray))
    let found = CIDetector(ofType: CIDetectorTypeQRCode, context: nil)!.features(in: image)
    print((found.first as? CIQRCodeFeature)?.messageString ?? "nothing")
  }
}
`};

async function checkServer() {
  const share = await startShare(made.project, FILE, {host: '127.0.0.1'});
  const {origin, pathname} = new URL(share.url);
  assert.match(pathname, /^\/[\w-]{24}\/$/);
  assert.equal((await macTool(READ, [share.qr.join(',')])).trim(), share.url, 'the QR code is its address');
  const get = (where, options) => fetch(origin + where, options);

  const page = await get(pathname);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.ok(html.includes('day &#60;1&#62; &#38; 2.mp4') && !html.includes('<1>'), 'a file’s name is only ever words on the page');
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  const whole = fs.readFileSync(path.join(made.folder, FILE));
  assert.deepEqual(Buffer.from(await (await get(pathname + 'video.mp4')).arrayBuffer()), whole);
  const part = await get(pathname + 'video.mp4', {headers: {Range: 'bytes=10-19'}});
  assert.deepEqual([part.status, Buffer.from(await part.arrayBuffer())], [206, whole.subarray(10, 20)]);
  assert.match((await get(pathname + 'video.mp4?save')).headers.get('content-disposition'), /^attachment; filename="day <1> & 2\.mp4"/);

  for (const where of ['/', '/video.mp4', '/api/projects', '/wrong/video.mp4', pathname.toUpperCase() + 'video.mp4', pathname + 'secret.txt', pathname + '..%2fsecret.txt', pathname + 'video.mp4/..%2f..%2fedit.json', pathname + '../out/secret.txt']) {
    assert.equal((await get(where)).status, 404, where);
  }
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await get(pathname, {method})).status, 404, method);

  // Another one takes its place, and stopping closes what is open.
  const next = await startShare(made.project, FILE, {host: '127.0.0.1', lasts: 900});
  assert.notEqual(next.url, share.url);
  await assert.rejects(get(pathname), 'the first is closed');
  await sleep(1100);
  assert.equal(currentShare(), null, 'it stops by itself');
  await assert.rejects(fetch(next.url));
  await startShare(made.project, FILE, {host: '127.0.0.1'});
  stopShare();
  assert.equal(currentShare(), null);
  for (const wrong of ['out/none.mp4', 'out/secret.txt', 'raw/a.mp4', '../edit.json', '']) await assert.rejects(startShare(made.project, wrong, {host: '127.0.0.1'}), /not in this project/, wrong);

  const address = (family, one, internal = false) => ({family, address: one, internal});
  assert.equal(lanAddress({lo0: [address('IPv4', '127.0.0.1', true)], utun3: [address('IPv4', '10.8.0.2')], en0: [address('IPv6', 'fe80::1'), address('IPv4', '192.168.1.9')]}), '192.168.1.9');
  assert.equal(lanAddress({utun3: [address('IPv4', '10.8.0.2')]}), '10.8.0.2');
  assert.equal(lanAddress({en0: [address('IPv4', '8.8.8.8'), address('IPv4', '169.254.3.3')]}), undefined);
  console.log('Server passed · one file at one address, read back from its QR code, and gone when it stops');
}

// Studio itself doesn't answer on the network, and answers no one who comes by another name.
async function checkStudio() {
  const {port} = new URL(base);
  const lan = lanAddress();
  if (lan) await assert.rejects(fetch(`http://${lan}:${port}/api/projects`), 'Studio is on this Mac only');
  const status = await new Promise((resolve, reject) => http.get({host: '127.0.0.1', port, path: '/api/share', headers: {Host: 'evil.example'}}, (res) => resolve(res.resume().statusCode)).on('error', reject));
  assert.equal(status, 403);
}

async function checkEditor() {
  await inEditor(made, 'media', async ({page, q, click}) => {
    await click('.share-btn');
    await page.waitFor(`!!${q('.share-phone .primary')}`, {what: 'the export to share'});
    if (!lanAddress()) return console.log('This Mac is on no network, so the rest of the card was left out');
    await click('.share-phone .primary');
    await page.waitFor(`!!${q('.share-qr')}`, {timeout: 90000, what: 'the QR code'});
    const link = await page.evaluate(q('.share-phone input') + '.value');
    assert.equal((await fetch(link)).status, 200, 'a phone gets the page');
    assert.equal(await page.evaluate(`!!${q('[data-share-live]')}`), true);
    // Closed and opened again, it is still there.
    await page.key('Escape');
    await click('.share-btn');
    await page.waitFor(`${q('.share-phone input')}?.value === ${JSON.stringify(link)}`, {what: 'the same link'});
    // Through the Mac's share sheet: this one is a stand-in.
    await click('.share-card .card-row');
    await page.waitFor('window.__shared?.length === 1', {what: 'the share sheet'});
    assert.deepEqual(await page.evaluate('window.__shared[0]'), ['day <1> & 2.mp4', 'video/mp4', fs.statSync(path.join(made.folder, FILE)).size]);
    await click('.share-phone .row button:last-child');
    await page.waitFor(`!${q('[data-share-live]')}`, {what: 'it to stop'});
    await assert.rejects(fetch(link));
  }, {script: `{
    window.__shared = [];
    navigator.canShare = () => true;
    navigator.share = async ({files: [file]}) => void window.__shared.push([file.name, file.type, file.size]);
  }`});
  console.log('Editor passed · a QR code shown, the link opened, the share sheet given the file, and all of it stopped');
}

await together([made], [checkServer(), checkStudio(), checkEditor()]);
