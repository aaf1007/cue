import {showSeconds} from '../../shared/blur.ts';
import type {MaskShape} from '../../shared/maskCorrections.ts';

export function sourceRange({from, to}: MaskShape['box']): string {
  const start = showSeconds(from);
  if (to === undefined) return 'From ' + start + ' s onward';
  const end = showSeconds(to);
  // Never collapse a short range into two identical timestamps.
  return (start === end ? from + '–' + to : start + '–' + end) + ' s';
}

const percent = new Intl.NumberFormat('en', {style: 'percent', maximumSignificantDigits: 15}).format;

export function describeMask({width, height, fit, zoom, box}: MaskShape): {position: string; size: string; framing: string} {
  const crop = zoom ? `${zoom.scale}× zoom at ${percent(zoom.x)}, ${percent(zoom.y)}` : 'No zoom';
  return {
    position: `Left ${percent(box.x)} · Top ${percent(box.y)}`,
    size: `${percent(box.w)} × ${percent(box.h)}`,
    framing: `${width} × ${height} · ${fit === 'fit' ? 'Fit · ' : ''}${crop}`,
  };
}
