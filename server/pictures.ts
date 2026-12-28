import {scenePictures} from '../shared/motionTimeline.ts';
// The project's pictures: files the creator adds, and the same ones with their background cut away. Each is read by the Mac
// itself, which knows a phone's formats, and written again upright, at a size a video can use and without what a camera adds
// (the place it was taken). They go in pictures/, each with a small .json of what is known about it.
import {execFile} from 'node:child_process';
import {randomBytes, randomUUID} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {isPictureSrc, isRatio, pictureName, picturesOf, type PictureFile} from '../shared/cards.ts';
import {textWindow} from '../shared/texts.ts';
import {totalFrames, type EditDoc} from '../shared/types.ts';
import {macTool, type MacTool} from './macTool.ts';
import {mediaUrl, projectPath} from './paths.ts';

export const READ: MacTool = {
  name: 'read-picture',
  needs: 'macOS 14 or later',
  source: process.env.CUE_PREBUILT_TOOLS === '1' ? '' : `
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\\n").utf8))
  exit(1)
}
let kinds: Set<String> = ["public.jpeg", "public.png", "public.heic", "public.heif", "public.avif", "org.webmproject.webp", "com.compuserve.gif", "public.tiff", "com.microsoft.bmp"]
let srgb = CGColorSpace(name: CGColorSpace.sRGB)!

// Its pixels, and whether some of them can be seen through.
func pixels(_ image: CGImage) -> (context: CGContext, clear: Bool, box: CGRect) {
  let (w, h) = (image.width, image.height)
  guard let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: srgb, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { fail("This picture is too large.") }
  context.interpolationQuality = .high
  context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
  let data = context.data!.assumingMemoryBound(to: UInt8.self)
  var clear = false
  var (left, top, right, bottom) = (w, h, -1, -1)
  for y in 0..<h {
    for x in 0..<w {
      let alpha = data[(y * w + x) * 4 + 3]
      if alpha < 250 { clear = true }
      if alpha > 12 { left = min(left, x); right = max(right, x); top = min(top, y); bottom = max(bottom, y) }
    }
  }
  return (context, clear, right < 0 ? .zero : CGRect(x: left, y: top, width: right - left + 1, height: bottom - top + 1))
}

func write(_ image: CGImage, _ to: String, clear: Bool) {
  let url = URL(fileURLWithPath: to + (clear ? ".png" : ".jpg"))
  let kind = (clear ? UTType.png : UTType.jpeg).identifier as CFString
  guard let file = CGImageDestinationCreateWithURL(url as CFURL, kind, 1, nil) else { fail("The picture can’t be written.") }
  CGImageDestinationAddImage(file, image, clear ? nil : [kCGImageDestinationLossyCompressionQuality: 0.92] as CFDictionary)
  if !CGImageDestinationFinalize(file) { fail("The picture can’t be written.") }
  print("wrote", clear ? "png" : "jpg", image.width, image.height)
}

@main struct Main {
  static func main() throws {
    let (from, to, cut) = (CommandLine.arguments[1], CommandLine.arguments[2], CommandLine.arguments.count > 3)
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: from) as CFURL, nil), let kind = CGImageSourceGetType(source) as String?, kinds.contains(kind),
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 2160,
      ] as CFDictionary)
    else { fail("This is not a picture Studio can read. Choose a JPEG, PNG, HEIC, WebP, GIF or TIFF.") }
    if !cut {
      let (context, clear, _) = pixels(image)
      return write(context.makeImage()!, to, clear: clear)
    }
    let find = VNGenerateForegroundInstanceMaskRequest()
    let vision = VNImageRequestHandler(cgImage: image)
    try vision.perform([find])
    guard let found = find.results?.first, !found.allInstances.isEmpty else { fail("Nothing stands out from the background of this picture.") }
    let alone = CIImage(cvPixelBuffer: try found.generateMaskedImage(ofInstances: found.allInstances, from: vision, croppedToInstancesExtent: false))
    guard let drawn = CIContext().createCGImage(alone, from: alone.extent, format: .RGBA8, colorSpace: srgb) else { fail("The picture can’t be cut out.") }
    let (context, _, box) = pixels(drawn)
    guard box.width > 4, box.height > 4, let shape = context.makeImage()?.cropping(to: box) else { fail("Nothing stands out from the background of this picture.") }
    let (w, h) = (Double(drawn.width), Double(drawn.height))
    print("box", box.minX / w, box.minY / h, box.width / w, box.height / h)
    write(shape, to, clear: true)
  }
}
`,
};
const MOST = 60 * 1024 * 1024; // bytes of a file

type Known = Omit<PictureFile, 'src'> & {box?: number[]}; // box: where in the whole picture a cut-out was, as fractions
const about = (src: string): string => src.replace(/\.\w+$/, '.json');

async function folder(project: string): Promise<string> {
  const root = await fs.realpath(projectPath(project));
  const dir = path.join(root, 'pictures');
  await fs.mkdir(dir).catch((error: NodeJS.ErrnoException): void => {
    if (error.code !== 'EEXIST') throw error;
  });
  if (await fs.realpath(dir) !== dir) throw new Error('The pictures folder is a link to another folder.');
  return dir;
}

const slug = (name: string): string =>
  name.normalize('NFKD').toLowerCase().replace(/[^a-z\d]+/g, '-').slice(0, 48).replace(/^-+|-+$/g, '') || 'picture';

// Reads a file into the project under a name of its own, so it never replaces one that a cut or an undo still needs.
async function keep(project: string, file: string, name: string, known: Known, cut = false): Promise<PictureFile & {box?: number[]}> {
  const dir = await folder(project);
  const work = await fs.mkdtemp(path.join(dir, '.read-'));
  try {
    const said = await macTool(READ, [file, path.join(work, 'picture'), ...(cut ? ['cut'] : [])], {timeout: 60_000});
    const [, ext, w, h] = /wrote (png|jpg) (\d+) (\d+)/.exec(said) ?? [];
    if (!ext) throw new Error('This picture can’t be read.');
    const box = /box ([\d.e-]+) ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)/.exec(said)?.slice(1).map(Number);
    const facts: Known = {...known, ratio: Math.round((Number(w) / Number(h)) * 10000) / 10000, ...(box ? {box} : {})};
    const src = `pictures/${slug(name)}-${randomBytes(4).toString('hex')}.${ext}`;
    await fs.writeFile(path.join(dir, path.basename(about(src))), JSON.stringify(facts) + '\n', {flag: 'wx'});
    await fs.rename(path.join(work, 'picture.' + ext), path.join(dir, path.basename(src)));
    return {src, ...facts};
  } finally {
    await fs.rm(work, {recursive: true, force: true});
  }
}

export async function importPicture(project: string, filename: string, stream: Readable, known: Known = {}): Promise<PictureFile> {
  const temp = path.join(await folder(project), '.import-' + randomUUID());
  try {
    let bytes = 0;
    stream.on('data', (part: Buffer) => {
      bytes += part.length;
      if (bytes > MOST) stream.destroy(new Error('This picture is larger than 60 MB.'));
    });
    await pipeline(stream, createWriteStream(temp, {flags: 'wx'}));
    return await keep(project, temp, path.basename(filename, path.extname(filename)), known);
  } finally {
    await fs.rm(temp, {force: true});
  }
}

const isBox = (box: unknown): box is number[] => Array.isArray(box) && box.length === 4 && box.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) && box[2] > 0;
async function knownOf(project: string, src: string): Promise<Known> {
  const read = await fs.readFile(projectPath(project, about(src)), 'utf8').then(JSON.parse, () => ({}));
  return {
    ...(isRatio(read?.ratio) ? {ratio: read.ratio} : {}), ...(typeof read?.credit === 'string' ? {credit: read.credit} : {}),
    ...(isPictureSrc(read?.whole?.src) ? {whole: read.whole} : {}), ...(isBox(read?.box) ? {box: read.box} : {}),
  };
}

// The project's pictures, the latest first.
export async function listPictures(project: string): Promise<PictureFile[]> {
  const dir = projectPath(project, 'pictures');
  const srcs = (await fs.readdir(dir).catch(() => [])).map((file) => 'pictures/' + file).filter(isPictureSrc);
  const dated = await Promise.all(srcs.map(async (src) => ({src, at: (await fs.stat(projectPath(project, src)).catch(() => null))?.mtimeMs ?? 0, ...await knownOf(project, src)})));
  return dated.sort((a, b) => b.at - a.at).map(({at: _at, box: _box, ...picture}) => picture);
}

// The picture without its background, and where in the picture that was. Made once.
const cutting = new Map<string, Promise<PictureFile & {box?: number[]}>>();
export function cutOut(project: string, src: string): Promise<PictureFile & {box?: number[]}> {
  if (!isPictureSrc(src)) throw new Error('That is not a picture of this project.');
  const key = project + '/' + src;
  const making = cutting.get(key) ?? (async () => {
    for (const {src: one, whole} of await listPictures(project)) if (whole?.src === src) return {src: one, ...await knownOf(project, one)};
    const {ratio, credit} = await knownOf(project, src);
    return keep(project, projectPath(project, src), pictureName(src) + ' cut', {whole: {src, ratio}, credit}, true);
  })();
  cutting.set(key, making);
  void making.catch(() => {}).then(() => cutting.delete(key));
  return making;
}

const run = promisify(execFile);

// Transparent padding often occupies most of a logo. Only visible pixels
// should influence the contrast of the plate behind it.
function visibleColor(pixels: Buffer): string | undefined {
  let alpha = 0, red = 0, green = 0, blue = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const weight = pixels[i + 3];
    alpha += weight;
    red += pixels[i] * weight;
    green += pixels[i + 1] * weight;
    blue += pixels[i + 2] * weight;
  }
  if (!alpha) return;
  return '#' + [red, green, blue].map(sum => Math.round(sum / alpha).toString(16).padStart(2, '0')).join('');
}

// Imported pictures are single, locally encoded PNGs or JPEGs. A matching
// filename or signature alone cannot tell whether the frame still decodes.
export async function inspectPicture(project: string, src: string,
  {signal, measureColor}: {signal?: AbortSignal; measureColor?: boolean} = {}): Promise<{color?: string} | undefined> {
  signal?.throwIfAborted();
  if (!isPictureSrc(src)) return;
  const root = await fs.realpath(projectPath(project));
  const file = await fs.realpath(projectPath(project, src)).catch(() => '');
  if (file !== path.join(root, src)) return;
  const info = await fs.stat(file).catch(() => null);
  if (!info?.isFile() || !info.size || info.size > MOST) return;
  const data = await fs.readFile(file, {signal}).catch(() => Buffer.alloc(0));
  signal?.throwIfAborted();
  // Some decoders accept a truncated last scan and supply the end marker.
  const png = src.endsWith('.png');
  const trailer = png ? '0000000049454e44ae426082' : 'ffd9';
  if (data.subarray(-trailer.length / 2).toString('hex') !== trailer) return;

  const output = measureColor ? ['-vf', 'scale=64:64:flags=area,format=rgba', '-f', 'rawvideo', '-'] : ['-f', 'null', '-'];
  const decoding = run('ffmpeg', [
    '-nostdin', '-v', 'error', '-xerror', '-abort_on', 'empty_output', '-err_detect', 'crccheck+explode',
    '-protocol_whitelist', 'pipe', '-max_pixels', String(8192 ** 2), '-f', png ? 'png_pipe' : 'jpeg_pipe', '-i', 'pipe:0',
    '-frames:v', '1', ...output,
  ], {timeout: 10000, signal, encoding: 'buffer'});
  decoding.child.stdin?.on('error', () => decoding.child.kill());
  decoding.child.stdin?.end(data);
  const decoded = await decoding.catch(() => undefined);
  signal?.throwIfAborted();
  if (!decoded || decoded.stderr.toString().trim()) return;
  if (!measureColor) return {};
  if (decoded.stdout.length !== 64 * 64 * 4) return;
  return {color: visibleColor(decoded.stdout)};
}

// Where to find each picture the video shows. One that is gone stops an export rather than leave a hole in it.
export async function pictureUrls(project: string, edit: EditDoc, origin: string): Promise<Record<string, string>> {
  const total = totalFrames(edit);
  const urls: Record<string, string> = {};
  const sources = new Set(scenePictures(edit, {visibleOnly: true}));
  for (const text of picturesOf(edit.texts)) {
    const at = textWindow(edit, text);
    if (at && at.from < total) sources.add(text.src);
  }
  for (const src of sources) {
    if (!await inspectPicture(project, src)) {
      throw new Error(`The picture “${pictureName(src)}” is missing or can’t be read. Take it off the timeline or choose another one, then export.`);
    }
    urls[src] = mediaUrl(project, src, origin);
  }
  return urls;
}
