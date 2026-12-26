import {applyDesktopStyle, type DesktopStyle, type DrawingTarget} from '../../shared/desktopStyle.ts';
import {captionWords} from '../../shared/originalMotion.ts';
import {sourceKey} from '../../shared/sourcePrivacy.ts';
import {textWindow} from '../../shared/texts.ts';
import {clipSpans, spanMap, type ClipSpan} from '../../shared/timing.ts';
import type {EditDoc, MediaInfo, TextItem} from '../../shared/types.ts';

export type PreviewFile = MediaInfo & {projectId?: string};
export type PreviewShot = ClipSpan & {file: PreviewFile; captions: TextItem[]};

// A standalone shot preview has no privacy compositor. Never open a masked source
// here, even on an unmasked use of the same recording or one of its proxies.
export function previewShots(edit: EditDoc, media: PreviewFile[], projectId?: string): PreviewShot[] {
  const excluded = new Set(edit.clips.filter(clip => clip.blur?.length).map(clip => sourceKey(clip.src)));
  const files = new Map<string, PreviewFile>();
  for (const file of media) {
    const key = sourceKey(file.src);
    if (file.protected || file.missing || files.has(file.src) || (file.projectId && file.projectId !== projectId)) {
      excluded.add(key);
      if (file.proxy) excluded.add(sourceKey(file.proxy));
    }
    files.set(file.src, file);
  }
  const spans = spanMap(edit);
  const captions = edit.texts.filter(item => item.kind === 'caption' && !item.hidden);
  return clipSpans(edit).flatMap(shot => {
    const {clip} = shot;
    const file = files.get(clip.src);
    const key = sourceKey(clip.src);
    const proxy = file?.proxy && sourceKey(file.proxy);
    if (!file || !key || !clip.src.startsWith('raw/') || excluded.has(key) ||
      !Number.isFinite(file.duration) || !(clip.in >= 0 && clip.out > clip.in && clip.out <= file.duration + 1 / edit.fps) ||
      (file.proxy && (!file.proxy.startsWith('proxies/') || !proxy || excluded.has(proxy) ||
        (proxy !== key && !proxy.startsWith('copy:'))))) return [];
    return [{...shot, file, captions: captions.filter(item => {
      const span = textWindow(edit, item, spans);
      return span && span.from < shot.from + shot.len && span.from + span.len > shot.from;
    })}];
  });
}

type PreviewInput = {style: DesktopStyle; edit?: EditDoc | null; shot?: PreviewShot; phrase: string; target?: DrawingTarget};

export function previewEdit({style, edit, shot, phrase, target}: PreviewInput): EditDoc {
  const base: EditDoc = shot && edit ? {...edit, texts: shot.captions} : {
    version: 2, fps: 30, width: 1080, height: 1920,
    clips: [{id: 'sample', src: '', in: 0, out: 4}], texts: [],
  };
  // A new style may be unnamed while editing. Preview a disposable identity,
  // including when the draft started as a built-in.
  const preview = {...style, title: 'Preview', instructions: ''};
  if (shot && base.texts.length) {
    if (target && base.texts.some(item => item.id === target.captionId))
      return applyDesktopStyle(base, preview, target);
    const {design, ...look} = preview;
    return applyDesktopStyle(base, look);
  }
  const text = phrase.trim() || 'A *quiet* morning';
  const count = captionWords(text).length;
  const seconds = Math.min(4, (shot?.len ?? 120) / base.fps);
  const example: TextItem = {
    id: 'example', kind: 'caption', text, clip: shot?.clip.id ?? 'sample',
    follow: {type: 'highlight', at: Array.from({length:count}, (_, i) => i * seconds * .7 / count)},
  };
  return applyDesktopStyle({...base, texts: [example]}, preview, {
    captionId: example.id, first: 0, count: Math.min(count, 3), timing: target?.timing,
  });
}
