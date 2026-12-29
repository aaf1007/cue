import {macTool, type MacTool} from './macTool.ts';
import type {Region} from '../shared/storyboard.ts';

// Ask Vision for rectangles only. The helper never recognizes strings or saves
// frames. The same caption band has to recur before it can guide another cut.
export const CAPTION_LAYOUT: MacTool = {
  name: 'caption-layout',
  needs: 'macOS 14 or later',
  source: process.env.CUE_PREBUILT_TOOLS === '1' ? '' : `
import AVFoundation
import Foundation
import Vision

struct Scene: Encodable {
  let at: Double
  var labels: [String]?
  var score: Float?
}

// Vision reports a night sky in a covered lens, even through its noise or a faint glow.
// A frame of one colour, or a dark one with no edge in it, shows nothing.
func blank(_ image: CGImage) -> Bool {
  let w = image.width, h = image.height, side = 32
  guard w >= side, h >= side, let c = CGContext(data:nil, width:w, height:h, bitsPerComponent:8, bytesPerRow:w*4,
    space:CGColorSpace(name:CGColorSpace.sRGB)!, bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
  c.draw(image, in:CGRect(x:0, y:0, width:w, height:h))
  let data = c.data!.assumingMemoryBound(to:UInt8.self)
  // Averaging each cell takes the noise out. Scaling the picture down would keep some.
  var sums = [Int](repeating:0, count:side * side * 3), counts = [Int](repeating:0, count:side * side)
  for y in 0..<h {
    for x in 0..<w {
      let cell = y * side / h * side + x * side / w, i = 4 * (y * w + x)
      counts[cell] += 1
      for channel in 0..<3 { sums[cell * 3 + channel] += Int(data[i + channel]) }
    }
  }
  let cells = sums.indices.map { sums[$0] / counts[$0 / 3] }
  var step = 0
  for i in cells.indices {
    if i / 3 % side > 0 { step = max(step, abs(cells[i] - cells[i - 3])) }
    if i >= side * 3 { step = max(step, abs(cells[i] - cells[i - side * 3])) }
  }
  let flat = (0..<3).allSatisfy { channel in
    let values = stride(from:channel, to:cells.count, by:3).map { cells[$0] }
    return values.max()! - values.min()! < 12
  }
  return flat || (cells.max()! < 100 && step < 12)
}

// An absent label list means Vision could not run. An empty one means it saw nothing it was sure of.
func scene(_ image: CGImage, _ at: Double) -> Scene {
  var scene = Scene(at:at)
  if blank(image) { scene.labels = []; return scene }
  let handler = VNImageRequestHandler(cgImage:image, options:[:])
  let classify = VNClassifyImageRequest()
  guard (try? handler.perform([classify])) != nil, let found = classify.results else { return scene }
  scene.labels = found.filter {
    $0.confidence >= 0.3 && $0.hasMinimumRecall(0.01, forPrecision:0.7) && !$0.identifier.hasSuffix("_other")
  }.sorted { ($1.confidence, $0.identifier) < ($0.confidence, $1.identifier) }.prefix(10).map { $0.identifier }
  if #available(macOS 15, *) {
    let rate = VNCalculateImageAestheticsScoresRequest()
    try? handler.perform([rate])
    scene.score = rate.results?.first?.overallScore
  }
  return scene
}

struct Box: Encodable {
  let x: Double
  let y: Double
  let height: Double
  let width: Double
  let confidence: Float
  let centered: Bool
  let count: Int
  let ink: [Int]?
  let partial: Bool
}

// Prefer a recurring foreground colour over the background visible just
// above and below the letters. Omit it if the contrast is ambiguous.
func ink(_ image: CGImage, _ box: CGRect) -> [Int]? {
  let w = image.width, h = image.height
  guard let c = CGContext(data:nil, width:w, height:h, bitsPerComponent:8, bytesPerRow:w*4,
    space:CGColorSpace(name:CGColorSpace.sRGB)!, bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
  c.draw(image, in: CGRect(x:0, y:0, width:w, height:h))
  let data = c.data!.assumingMemoryBound(to: UInt8.self)
  let top = Int((1 - box.maxY) * Double(h)), bottom = Int((1 - box.minY) * Double(h))
  let left = Int(box.minX * Double(w)), right = Int(box.maxX * Double(w))
  let edge = max(2, (bottom - top) / 2)
  guard top >= edge, bottom + edge <= h, left >= 0, right <= w, left < right, top < bottom else { return nil }
  var bins = [Int:(count:Int, outer:Int, r:Int, g:Int, b:Int)]()
  var red = 0, green = 0, blue = 0
  for y in (top-edge)..<(bottom+edge) {
    for x in left..<right {
      let i = 4 * (y * w + x)
      let r = Int(data[i]), g = Int(data[i+1]), b = Int(data[i+2])
      let key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5)
      var bin = bins[key, default:(0,0,0,0,0)]
      if y < top || y >= bottom { bin.outer += 1; red += r; green += g; blue += b }
      else { bin.count += 1; bin.r += r; bin.g += g; bin.b += b }
      bins[key] = bin
    }
  }
  let outside = 2 * edge * (right - left)
  var best: [Int]?
  var score = 0
  for key in bins.keys.sorted() {
    guard let bin = bins[key] else { continue }
    let weight = bin.count - 2 * bin.outer
    guard weight > (right - left) * (bottom - top) / 65 else { continue }
    let r = bin.r / bin.count, g = bin.g / bin.count, b = bin.b / bin.count
    let distance = abs(r - red / outside) + abs(g - green / outside) + abs(b - blue / outside)
    let value = weight * distance * distance
    if distance > 180 && value > score {
      best = [r, g, b]
      score = value
    }
  }
  return best
}

@main struct Main {
  static func main() throws {
    let url = URL(fileURLWithPath:CommandLine.arguments[1])
    let asset = AVURLAsset(url:url, options:[AVURLAssetReferenceRestrictionsKey:AVAssetReferenceRestrictions.forbidAll.rawValue])
    let generator = AVAssetImageGenerator(asset:asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width:720, height:960)
    generator.requestedTimeToleranceBefore = CMTime(value:1, timescale:30)
    generator.requestedTimeToleranceAfter = generator.requestedTimeToleranceBefore
    if CommandLine.arguments.contains("--scenes") {
      let times = CommandLine.arguments.dropFirst(3).compactMap(Double.init)
      generator.maximumSize = CGSize(width:480, height:480)
      // The nearest quick frame will do, as each one reports its own time.
      let tolerance = CMTime(seconds:times.count > 1 ? min(0.5, (times[1] - times[0]) / 4) : 0.5, preferredTimescale:600)
      generator.requestedTimeToleranceBefore = tolerance
      generator.requestedTimeToleranceAfter = tolerance
      let scenes = times.compactMap { time in
        autoreleasepool { () -> Scene? in
          var actual = CMTime.zero
          guard let image = try? generator.copyCGImage(at:CMTime(seconds:time, preferredTimescale:600), actualTime:&actual) else { return nil }
          return scene(image, actual.seconds)
        }
      }
      FileHandle.standardOutput.write(try JSONEncoder().encode(scenes))
      return
    }
    if #available(macOS 15, *), CommandLine.arguments.contains("--quality") {
      generator.maximumSize = CGSize(width:480, height:480)
      var scores = [Float?]()
      for time in CommandLine.arguments.dropFirst(2).compactMap(Double.init) {
        let at = CMTime(seconds:time, preferredTimescale:600)
        guard let image = try? generator.copyCGImage(at:at, actualTime:nil) else { scores.append(nil); continue }
        let request = VNCalculateImageAestheticsScoresRequest()
        try VNImageRequestHandler(cgImage:image, options:[:]).perform([request])
        scores.append(request.results?.first?.overallScore)
      }
      FileHandle.standardOutput.write(try JSONEncoder().encode(scores))
      return
    }
    if CommandLine.arguments.contains("--faces") {
      var scores = [Double]()
      for time in CommandLine.arguments.dropFirst(2).compactMap(Double.init) {
        let at = CMTime(seconds:time, preferredTimescale:600)
        guard let image = try? generator.copyCGImage(at:at, actualTime:nil) else { scores.append(0); continue }
        let request = VNDetectFaceCaptureQualityRequest()
        try VNImageRequestHandler(cgImage:image, options:[:]).perform([request])
        let ratings = (request.results ?? []).map { face -> Double in
          let bounds = face.boundingBox
          let weight = min(1.0, bounds.height * 4) * (1 - abs(bounds.midX - 0.5))
          return Double(face.faceCaptureQuality ?? 0) * weight
        }
        scores.append(ratings.max() ?? 0)
      }
      FileHandle.standardOutput.write(try JSONEncoder().encode(scores))
      return
    }
    generator.requestedTimeToleranceBefore = .zero
    generator.requestedTimeToleranceAfter = .zero
    var frames = [[Box]]()
    for time in CommandLine.arguments.dropFirst(2).compactMap(Double.init) {
      let at = CMTime(seconds:time, preferredTimescale:600)
      guard let image = try? generator.copyCGImage(at:at, actualTime:nil) else { frames.append([]); continue }
      let request = VNDetectTextRectanglesRequest()
      request.reportCharacterBoxes = true
      try VNImageRequestHandler(cgImage:image, options:[:]).perform([request])
      let rows = (request.results ?? []).compactMap { row -> Box? in
        let b = row.boundingBox
        let count = row.characterBoxes?.count ?? 0
        guard count >= 2, b.width >= 0.03, b.height >= 0.01 else { return nil }
        let centered = count >= 3 && abs(b.midX - 0.5) <= 0.12 &&
          (0.08...0.96).contains(b.width) && (0.012...0.085).contains(b.height) &&
          (0.08...0.84).contains(1 - b.maxY)
        let partial = b.width < 0.15 || abs(b.midX - 0.5) > 0.065
        return Box(x:b.minX, y:1-b.maxY, height:b.height, width:b.width, confidence:row.confidence,
          centered:centered, count:count, ink:!centered || partial ? nil : ink(image,b), partial:partial)
      }
      frames.append(rows)
    }
    FileHandle.standardOutput.write(try JSONEncoder().encode(frames))
  }
}
`,
};

export type CaptionLayout = {y:number; height:number; color?:string};
type Box = {x?:number; y:number; height:number; width?:number; count?:number; ink?:number[];
  partial?:boolean; centered?:boolean; confidence?:number};

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const rounded = (value: number) => Number(value.toFixed(3));

export function repeatedCaption(frames: Box[][]): CaptionLayout | undefined {
  let best: Box[] = [];
  for (const example of frames.flat()) {
    if (example.partial) continue;
    const rows = frames.flatMap(frame => {
      const matches = frame.filter(box => Math.abs(box.y - example.y) < .018 &&
        Math.abs(box.height - example.height) <= example.height * .35);
      const match = matches.find(box => !box.partial) ?? matches[0];
      return match ? [match] : [];
    });
    // On a busy background Vision sometimes finds only part of a word.
    // Use these fragments for recurrence, never to infer layout or ink.
    if (rows.length < Math.ceil(frames.length / 2)) continue;
    const complete = rows.filter(row => !row.partial);
    if (complete.length > best.length) best = complete;
  }
  if (best.length < 2) return;
  const height = median(best.map(box => box.height));
  const top = median(best.map(box => box.y));
  if (!(height >= .012 && height <= .085 && top >= .08 && top <= .84)) return;
  const result: CaptionLayout = {y:rounded(Math.min(.75, top - height * .13)), height:rounded(height)};
  const samples = best.flatMap(({ink}) => ink?.length === 3 && ink.every(c => Number.isInteger(c) && c >= 0 && c <= 255) ? [ink] : []);
  if (samples.length >= 2) {
    const rgb = [0, 1, 2].map(i => median(samples.map(pixel => pixel[i])));
    const consistent = samples.filter(pixel => pixel.every((c, i) => Math.abs(c - rgb[i]) < 30));
    if (consistent.length > best.length / 2) result.color = '#' + rgb.map(c => c.toString(16).padStart(2, '0')).join('');
  }
  return result;
}

type ReferenceText = {title?:CaptionLayout; caption?:CaptionLayout; textUnavailable?:true};

// A persistent upper line of the same width and glyph count is a likely
// headline, even when the images behind it are changing.
export function classifyText(frames: Box[][]): ReferenceText {
  const same = (a:Box, b:Box) => a.count === b.count && a.width && b.width &&
    Math.abs(a.width - b.width) < .014 && Math.abs(a.y - b.y) < .009 && Math.abs(a.height - b.height) < .008;
  const fixed = frames.flat().filter(box => !box.partial && box.y < .42 && box.count &&
    frames.filter(rows => rows.some(row => !row.partial && same(box, row))).length >= Math.max(3, Math.ceil(frames.length * .8)));
  const headings = frames.map(rows => rows.filter(row => fixed.includes(row)));
  const captions = frames.map(rows => rows.filter(row => row.y >= .2 && !fixed.some(title => Math.abs(row.y - title.y) < .02)));
  return {title:repeatedCaption(headings), caption:repeatedCaption(captions)};
}

export function typeRegions(rows:Box[]):Region[] {
  return rows.flatMap(({x,y,width,height,confidence}) => {
    if (x === undefined || width === undefined || !(x >= 0 && y >= 0 && width > 0 && height > 0 &&
        x+width <= 1.001 && y+height <= 1.001)) return [];
    return [{x:rounded(x),y:rounded(y),width:rounded(Math.min(1-x,width)),height:rounded(Math.min(1-y,height)),
      confidence:rounded(Math.max(0,Math.min(1,confidence ?? .5)))}];
  }).sort((a,b) => b.width*b.height-a.width*a.height).slice(0,6);
}

export async function referenceText(file:string, times:number[], signal:AbortSignal, shots:number[] = []):
  Promise<ReferenceText & {byTime?:Map<number,Region[]>}> {
  try {
    // Bound expensive native reads on long montages. All shots still have
    // their own local preview and color, layout and movement estimates.
    const samples = shots.length <= 120 ? shots :
      Array.from({length:120}, (_,i) => shots[Math.round(i*(shots.length-1)/119)]);
    const moments = [...new Set([...times,...samples])].sort((a,b) => a-b);
    const boxes = await macTool(CAPTION_LAYOUT,[file,...moments.map(String)],{signal,timeout:15000});
    const frames:Box[][] = JSON.parse(boxes);
    if (frames.length !== moments.length) return {textUnavailable:true};
    const rows = new Map(moments.map((time,i) => [time,frames[i]]));
    const text = classifyText(times.map(time => rows.get(time)!.filter(box => box.centered !== false)));
    if (!shots.length) return text;
    return {...text,byTime:new Map(samples.map(time => [time,typeRegions(rows.get(time)!)]))};
  } catch {
    // Some formats FFmpeg can read have no native decoder. Keep the measured
    // shot timing and colour, and leave the destination captions alone.
    signal.throwIfAborted();
    return {textUnavailable:true};
  }
}
