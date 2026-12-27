import {MODELS, type EditPolicy, type ModelId} from '../../shared/assistant.ts';
import {read} from '../workspace.ts';
import type {ExportFormat} from '../../shared/desktopExports.ts';
import {validFormat, type VideoFormat} from '../../shared/videoFormat.ts';

export const PLAYBACK_RATES = [0.5, 1, 1.5, 2] as const;
export const ACCENTS = ['blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'green', 'gray'] as const;

export type Preferences = {
  startup: 'new' | 'last' | 'library';
  view: 'agent' | 'timeline';
  showRecents: boolean;
  reduceMotion: boolean;
  accent: typeof ACCENTS[number];
  model: ModelId;
  policy: EditPolicy;
  // These only make the per-message options available. Consent lives on the request.
  allowFrames: boolean;
  allowTranscript: boolean;
  defaultStyleId: string | null;
  defaultFormat?: VideoFormat;
  playbackRate: number;
  muted: boolean;
  quality: 'standard' | 'high';
  exportFormat?: ExportFormat;
  music: boolean;
  notifications: boolean;
};

export const DEFAULT_PREFERENCES: Readonly<Preferences> = Object.freeze({
  startup: 'last', view: 'agent', showRecents: true, reduceMotion: false, accent: 'blue',
  model: MODELS[0].id, policy: 'Review', allowFrames: false, allowTranscript: false,
  defaultStyleId: null, playbackRate: 1, muted: false, quality: 'standard', music: true, notifications: false,
});

const key = 'cue.desktop.preferences.v1';

function validated(value: unknown): Preferences {
  const defaults = DEFAULT_PREFERENCES;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {...defaults};
  const data = value as Record<string, unknown>;
  const flag = (item: unknown, fallback: boolean): boolean => typeof item === 'boolean' ? item : fallback;
  const {startup, view, policy, quality, defaultStyleId} = data;
  return {
    startup: startup === 'new' || startup === 'last' || startup === 'library' ? startup : defaults.startup,
    view: view === 'agent' || view === 'timeline' ? view : defaults.view,
    showRecents: flag(data.showRecents, defaults.showRecents),
    reduceMotion: flag(data.reduceMotion, defaults.reduceMotion),
    accent: ACCENTS.find(color => color === data.accent) ?? defaults.accent,
    model: MODELS.find(model => model.id === data.model)?.id ?? defaults.model,
    policy: policy === 'Review' || policy === 'Hybrid' || policy === 'Ask' ? policy : defaults.policy,
    allowFrames: flag(data.allowFrames, defaults.allowFrames),
    allowTranscript: flag(data.allowTranscript, defaults.allowTranscript),
    ...(validFormat(data.defaultFormat) && {defaultFormat: data.defaultFormat}),
    defaultStyleId: typeof defaultStyleId === 'string' && /^[\w-][\w.:_-]{0,127}$/.test(defaultStyleId) ? defaultStyleId : null,
    playbackRate: PLAYBACK_RATES.find(rate => rate === data.playbackRate) ?? defaults.playbackRate,
    muted: flag(data.muted, defaults.muted),
    quality: quality === 'standard' || quality === 'high' ? quality : defaults.quality,
    ...(data.exportFormat === 'mov' && {exportFormat: data.exportFormat}),
    music: flag(data.music, defaults.music),
    notifications: flag(data.notifications, defaults.notifications),
  };
}

export function readPreferences(): Preferences {
  const raw = read(key);
  if (!raw) return {...DEFAULT_PREFERENCES};
  try {
    return validated(JSON.parse(raw));
  } catch (error) {
    if (error instanceof SyntaxError) return {...DEFAULT_PREFERENCES};
    throw error;
  }
}

export class PreferencesSaveError extends Error {}

export function writePreferences(prefs: Preferences): void {
  const json = JSON.stringify(validated(prefs));
  try {
    localStorage.setItem(key, json);
  } catch (cause) {
    throw new PreferencesSaveError('Couldn’t save settings. Check local storage permissions and free space, then try again.', {cause});
  }
}
