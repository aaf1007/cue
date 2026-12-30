import {MODELS} from '../../shared/assistant.ts';
import type {DesktopLibrary} from '../../shared/desktopLibrary.ts';
import {read, write} from '../workspace.ts';
import {hasSavedPreferences, type Preferences} from './preferences.ts';
import type {WelcomeResult} from './Welcome.tsx';

const completed = 'cue.welcome.done';

export function needsWelcome({library, projectCount}: {library: DesktopLibrary; projectCount: number}): boolean {
  if (projectCount || library.projects.length || library.videos.length || library.unavailable?.length) return false;
  return !read(completed) && !read('cue.last') && !hasSavedPreferences();
}

export function completeWelcome(): void {
  write(completed, 'true');
}

export function welcomeChange(result: WelcomeResult, prefs: Preferences): Partial<Preferences> | undefined {
  if (result === 'skip') return;
  if (result === 'manual') return {view: 'timeline'};
  const models = MODELS.filter(model => model.provider === result);
  const model = models.find(model => model.id === prefs.model) ?? models[0];
  return {view: 'agent', model: model.id};
}
