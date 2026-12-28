export type ExportFormat = 'mp4' | 'mov';
export const isExportFormat = (format: unknown): format is ExportFormat => format === 'mp4' || format === 'mov';
export const movieMime = (file: string): string => file.endsWith('.mov') ? 'video/quicktime' : 'video/mp4';

// A finished movie at the top of a project's out/ folder.
export type ExportFile = {
  file: string; // "out/x.mp4", as mediaUrl takes it
  at: number; // ms: when it was last written
  size: number; // bytes
  review?: boolean; // desktop cannot verify this file against the current privacy masks
};

// One of them, open to phones on the same network (server/share.ts).
export type Share = {
  project: string;
  file: string;
  url: string;
  qr?: string[]; // its address as a QR code: rows of 1 (dark) and 0
  until: number; // ms: when it stops by itself
};

export const exportName = (file: string): string => file.slice(file.lastIndexOf('/') + 1);

// Listings and the desktop player accept the same visible, finished movie names.
export const isExportName = (name: string): boolean => /\.(?:mp4|mov)$/.test(name) && !!name.slice(0, -4).trim()
  && !/^\.|[\\/\x00-\x1f\x7f]|\.(?:tmp|temp|part|partial)\.(?:mp4|mov)$/i.test(name);

// Whether a neighbour in the sorted list shows the same time to the second, so both need a finer one.
export function sharesSecond(files: ExportFile[], index: number): boolean {
  const second = Math.floor(files[index].at / 1000);
  return [files[index - 1], files[index + 1]].some(item => !!item && Math.floor(item.at / 1000) === second);
}

// Decimal units, as Finder shows them.
export function readableSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = bytes / 1000;
  let unit = 0;
  // 999.95 already rounds up to 1000.0.
  while (size >= 999.95 && unit < units.length - 1) {
    size /= 1000;
    unit++;
  }
  return `${size.toFixed(1)} ${units[unit]}`;
}
