import type {ImportWarning, MigrationResult} from '../../shared/desktopMigration.ts';
import {HttpError, req} from '../api.ts';

export const importedCounts = [
  ['media', 'Recordings'], ['comments', 'Comments'], ['versions', 'Saved versions'],
  ['keptCuts', 'Named cuts'], ['exports', 'Exports'],
] as const;

const isWarning = (value: Partial<ImportWarning> | null): boolean => typeof value?.file === 'string' && typeof value.message === 'string';

export async function requestImport(signal: AbortSignal): Promise<MigrationResult | null> {
  const uncertain = 'Cue couldn’t confirm the import. Check your library before trying again.';
  try {
    const result = await req<MigrationResult | {cancelled:true}>('POST', '/api/desktop/import', {}, {}, {signal});
    if ('cancelled' in result && result.cancelled === true) return null;
    if ('videoId' in result && typeof result.videoId === 'string' && result.videoId &&
        importedCounts.every(([key]) => Number.isSafeInteger(result[key]) && result[key] >= 0)) {
      const {warnings = []} = result;
      if (Array.isArray(warnings) && warnings.every(isWarning)) return {...result, warnings};
    }
  } catch (error) {
    if (error instanceof HttpError && [408, 409, 422, 503].includes(error.status)) throw error;
  }
  throw new Error(uncertain);
}
