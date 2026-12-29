export type VideoSize = {width: number; height: number};

export const videoPresets = {
  portrait: {name: 'Portrait', width: 1080, height: 1920},
  landscape: {name: 'Landscape', width: 1920, height: 1080},
  square: {name: 'Square', width: 1080, height: 1080},
  feed: {name: 'Feed', width: 1080, height: 1350},
  classic: {name: 'Classic', width: 1440, height: 1080},
  wide: {name: 'Ultrawide', width: 2520, height: 1080},
  landscape4k: {name: 'Landscape 4K', width: 3840, height: 2160},
  portrait4k: {name: 'Portrait 4K', width: 2160, height: 3840},
} as const;
export type VideoPreset = keyof typeof videoPresets;
export type VideoFormat = VideoPreset | VideoSize;
export const videoPresetIds = Object.keys(videoPresets) as VideoPreset[];

// The MP4 writer uses 4:2:0. Offer exact, even sizes within the scene canvas limit.
export const maxDimension = 8192;
export const sizeHint = 'Use even whole numbers from 2 to ' + maxDimension + ' pixels for width and height.';
const validSide = (n: number) => Number.isSafeInteger(n) && n >= 2 && n <= maxDimension && n % 2 === 0;

export function validFormat(value: unknown): value is VideoFormat {
  if (typeof value === 'string') return Object.hasOwn(videoPresets, value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const {width, height} = value as VideoSize;
  return validSide(width) && validSide(height) && Object.keys(value).length === 2 &&
    Object.hasOwn(value, 'width') && Object.hasOwn(value, 'height');
}

export function videoSize(format: VideoFormat): VideoSize {
  const {width, height} = typeof format === 'string' ? videoPresets[format] : format;
  return {width, height};
}

export function formatForSize({width, height}: VideoSize): VideoFormat {
  return videoPresetIds.find(id => videoPresets[id].width === width && videoPresets[id].height === height) ??
    {width, height};
}

export function aspect({width, height}: VideoSize): string {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return 'Custom';
  if (3 * width === 7 * height) return '21:9'; // Widescreen convention used in the brief and presets.
  const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
  const factor = gcd(width, height);
  return (width / factor) + ':' + (height / factor);
}
