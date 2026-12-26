// Where the person is in a recording, as a video of its own: white on them and black elsewhere, with the recording's frame
// times. Apple's own model finds them on this Mac, so nothing is uploaded. One is made the first time a shot needs it and is
// kept in the project's mattes/ until the recording changes.
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {matteKey} from '../shared/backdrop.ts';
import {personSources} from '../shared/behind.ts';
import type {EditDoc} from '../shared/types.ts';
import {macTool, type MacTool} from './macTool.ts';
import {renderSource} from './media.ts';
import {mediaUrl, projectPath} from './paths.ts';

// Prints how far it is, from 0 to 1, and at the end the largest share of a frame that is a person.
export const FIND: MacTool = {
  name: 'find-person',
  needs: 'macOS 14 or later',
  // matteName keys its cache by source. Bump the packaged revision when this program changes.
  source: process.env.CUE_PREBUILT_TOOLS === '1' ? 'find-person-v1' : `
import AVFoundation
import CoreImage
import Vision

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\\n").utf8))
  exit(1)
}

@main struct Main {
  static func main() async {
    setvbuf(stdout, nil, _IOLBF, 0)
    let from = URL(fileURLWithPath: CommandLine.arguments[1]), to = URL(fileURLWithPath: CommandLine.arguments[2])
    do {
      let asset = AVURLAsset(url: from)
      guard let track = try await asset.loadTracks(withMediaType: .video).first else { fail("This recording has no picture.") }
      let (size, transform) = try await track.load(.naturalSize, .preferredTransform)
      let length = try await asset.load(.duration).seconds
      let turn = Int((atan2(transform.b, transform.a) * 180 / .pi).rounded())
      let way: CGImagePropertyOrientation = [90: .right, 180: .down, -180: .down, -90: .left][turn] ?? .up
      let upright = abs(turn) == 90 ? CGSize(width: size.height, height: size.width) : size
      let scale = min(1, 960 / max(upright.width, upright.height))
      let (w, h) = (max(2, Int(upright.width * scale / 2) * 2), max(2, Int(upright.height * scale / 2) * 2))

      let reader = try AVAssetReader(asset: asset)
      let frames = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange])
      reader.add(frames)
      let writer = try AVAssetWriter(outputURL: to, fileType: .mp4)
      writer.shouldOptimizeForNetworkUse = true
      let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: w, AVVideoHeightKey: h,
        AVVideoColorPropertiesKey: [
          AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2, AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2, AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
        ],
        AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 5_000_000, AVVideoMaxKeyFrameIntervalKey: 15, AVVideoAllowFrameReorderingKey: false],
      ])
      input.expectsMediaDataInRealTime = false
      let pages = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h,
      ])
      writer.add(input)
      guard reader.startReading(), writer.startWriting() else { fail("The person could not be found: \\((reader.error ?? writer.error)?.localizedDescription ?? "it can’t be read").") }
      writer.startSession(atSourceTime: .zero)

      let find = VNGeneratePersonSegmentationRequest()
      find.qualityLevel = .balanced
      find.outputPixelFormat = kCVPixelFormatType_OneComponent8
      let vision = VNSequenceRequestHandler()
      let draw = CIContext(options: [.workingColorSpace: NSNull(), .outputColorSpace: NSNull()])
      // The model's grey haze around a person goes, and what is nearly sure becomes sure. 16 to 235: a video's black and white.
      let level: [UInt8] = (0..<256).map { (grey: Int) -> UInt8 in
        let sure = (Double(grey) / 255 - 0.12) / 0.76
        return UInt8(16 + 219 * min(1, max(0, sure)))
      }
      var most = 0.0, n = 0
      while let sample = frames.copyNextSampleBuffer() {
        guard let picture = CMSampleBufferGetImageBuffer(sample) else { continue }
        try vision.perform([find], on: picture, orientation: way)
        guard let found = find.results?.first?.pixelBuffer, let pool = pages.pixelBufferPool else { fail("The person could not be found: no answer for a frame.") }
        let mask = CIImage(cvPixelBuffer: found)
        var page: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &page)
        guard let grey = page else { fail("The person could not be found: out of memory.") }
        CVPixelBufferLockBaseAddress(grey, [])
        let luma = CVPixelBufferGetBaseAddressOfPlane(grey, 0)!.assumingMemoryBound(to: UInt8.self), row = CVPixelBufferGetBytesPerRowOfPlane(grey, 0)
        draw.render(mask.transformed(by: CGAffineTransform(scaleX: CGFloat(w) / mask.extent.width, y: CGFloat(h) / mask.extent.height)),
          toBitmap: luma, rowBytes: row, bounds: CGRect(x: 0, y: 0, width: w, height: h), format: .R8, colorSpace: nil)
        var white = 0
        for y in 0..<h {
          let line = luma + y * row
          for x in 0..<w {
            line[x] = level[Int(line[x])]
            if line[x] > 125 { white += 1 }
          }
        }
        most = max(most, Double(white) / Double(w * h))
        memset(CVPixelBufferGetBaseAddressOfPlane(grey, 1)!, 128, CVPixelBufferGetBytesPerRowOfPlane(grey, 1) * (h / 2))
        CVPixelBufferUnlockBaseAddress(grey, [])
        while !input.isReadyForMoreMediaData && writer.status == .writing { try await Task.sleep(nanoseconds: 1_000_000) }
        let at = CMSampleBufferGetPresentationTimeStamp(sample)
        if !pages.append(grey, withPresentationTime: at) { fail("The person could not be found: \\(writer.error?.localizedDescription ?? "a frame can’t be written").") }
        n += 1
        if n % 15 == 0 { print("at", min(1, at.seconds / length)) }
      }
      if reader.status == .failed { fail("This recording can’t be read to its end: \\(reader.error?.localizedDescription ?? "").") }
      input.markAsFinished()
      await writer.finishWriting()
      if writer.status != .completed { fail("The person could not be found: \\(writer.error?.localizedDescription ?? "the file can’t be written").") }
      print("most", most)
    } catch { fail("The person could not be found: \\(error.localizedDescription)") }
  }
}
`,
};
const LEAST = 0.004; // of a frame. Less is a speck, not a person

const short = (text: string, length: number): string => createHash('sha1').update(text).digest('hex').slice(0, length);

// Its name says which file it was made from. `file`: what an export plays for `src`.
export async function matteName(project: string, src: string, file: string): Promise<{prefix: string; stem: string} | null> {
  const stat = await fs.stat(projectPath(project, file)).catch(() => null);
  if (!stat?.isFile()) return null;
  const prefix = short(src, 12) + '-';
  return {prefix, stem: prefix + short(`${file}:${stat.size}:${stat.mtimeMs}:${FIND.source}`, 16)};
}

// The matte of a recording when there is one, as a path in the project.
export async function matteOf(project: string, src: string, file: string): Promise<string | undefined> {
  const name = await matteName(project, src, file);
  if (!name) return undefined;
  const rel = `mattes/${name.stem}.mp4`;
  return fs.access(projectPath(project, rel)).then(() => rel, () => undefined);
}

export class NoPerson extends Error {}

type Progress = (share: number) => void;
const making = new Map<string, {done: Promise<string>; listeners: Set<Progress>}>();
let turn: Promise<unknown> = Promise.resolve(); // one recording at a time

// Makes it unless it is there. Asked again meanwhile, it answers with the same one.
export async function makeMatte(project: string, src: string, onProgress?: Progress): Promise<string> {
  if (!/^raw\/[^/]+$/i.test(src)) throw new Error('That is not a recording of this project.');
  const file = await renderSource(project, src);
  const name = await matteName(project, src, file);
  if (!name) throw new Error(`${path.basename(src)} is missing.`);
  const dir = projectPath(project, 'mattes');
  const [ready, none] = ['.mp4', '.none'].map((ext) => path.join(dir, name.stem + ext));
  const has = (abs: string): Promise<boolean> => fs.access(abs).then(() => true, () => false);
  const nobody = (): NoPerson => new NoPerson(`Studio found no person in ${path.basename(src)}.`);
  if (await has(ready)) return `mattes/${name.stem}.mp4`;
  if (await has(none)) throw nobody();

  const key = `${project}/${name.stem}`;
  let job = making.get(key);
  if (!job) {
    const listeners = new Set<Progress>();
    const done = turn.then(async () => {
      await fs.mkdir(dir, {recursive: true});
      const work = await fs.mkdtemp(path.join(dir, '.find-'));
      const part = path.join(work, 'matte.mp4');
      try {
        const said = await macTool(FIND, [projectPath(project, file), part], {timeout: 3_600_000, onOutput: (text) => {
          const at = Number(/at ([\d.]+)\s*$/.exec(text)?.[1]);
          if (Number.isFinite(at)) for (const listener of listeners) listener(at);
        }});
        if ((await matteName(project, src, file))?.stem !== name.stem) throw new Error(`${path.basename(src)} changed while Studio looked for the person. Try again.`);
        for (const old of await fs.readdir(dir)) if (old.startsWith(name.prefix)) await fs.rm(path.join(dir, old), {force: true});
        if (!(Number(/most ([\d.e-]+)\s*$/.exec(said)?.[1]) >= LEAST)) {
          await fs.writeFile(none, '');
          throw nobody();
        }
        await fs.rename(part, ready);
        return `mattes/${name.stem}.mp4`;
      } finally {
        await fs.rm(work, {recursive: true, force: true});
      }
    });
    job = {done, listeners};
    making.set(key, job);
    turn = done.catch(() => {});
    void turn.then(() => making.delete(key));
  }
  if (onProgress) job.listeners.add(onProgress);
  return job.done;
}

// The mattes this cut needs, under the names a composition looks for, made first where they are missing. A recording without
// a person has none: its shots play as they are, as in the editor.
export async function matteUrls(project: string, edit: EditDoc, origin: string): Promise<Record<string, string>> {
  const urls: Record<string, string> = {};
  for (const src of personSources(edit)) {
    const matte = await makeMatte(project, src).catch((error: unknown) => {
      if (error instanceof NoPerson) return null;
      throw error;
    });
    if (matte) urls[matteKey(src)] = mediaUrl(project, matte, origin);
  }
  return urls;
}
