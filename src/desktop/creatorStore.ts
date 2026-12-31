import {checkReport, metricKeys, ReportError, validMetric, type Metric} from '../../shared/creatorInsights.ts';
import {sources, type SavedReport} from './creatorReports.ts';

// Keep reports out of project exports, chat context and the editor's localStorage quota.
const collection = 'reports';
function openReports(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('cue.insights', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(collection, {keyPath:'platform'});
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new ReportError('Couldn’t open Insights on this Mac.'));
  });
}

function validate(report: SavedReport): void {
  checkReport(report);
  const comparison = report.comparison;
  if (comparison) {
    const current = new Map(report.videos.map(video => [video.id,video]));
    if (!Number.isFinite(new Date(comparison.importedAt).getTime()) || !(comparison.values instanceof Map)
      || [...comparison.values].some(([id,values]) => !current.has(id) || !values || Object.keys(values).some(name => {
        const key = name as Metric;
        return !metricKeys.includes(key) || current.get(id)?.[key] === undefined || !validMetric(key, values[key]);
      }))) throw new ReportError('Couldn’t read the previous numbers for this report.');
  }
  if (!(report.links instanceof Map) || !Object.hasOwn(sources,report.source)
    || typeof report.revision !== 'string' || !report.revision || !Number.isFinite(new Date(report.importedAt).getTime())
    || [...report.links].some(([id, edit]) => typeof id !== 'string' || typeof edit !== 'string')) {
    throw new ReportError('Couldn’t read a saved report. Cue left the original data untouched.');
  }
}

export async function readReports(): Promise<SavedReport[]> {
  const db = await openReports();
  try {
    const reports = await new Promise<SavedReport[]>((resolve, reject) => {
      const request = db.transaction(collection).objectStore(collection).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new ReportError('Couldn’t load Insights. Try opening it again.'));
    });
    reports.forEach(validate);
    return reports;
  } finally {
    db.close();
  }
}

export async function writeReport(before: SavedReport | undefined, after: SavedReport | undefined): Promise<void> {
  const platform = before?.platform ?? after?.platform;
  if (!platform || (after && after.platform !== platform)) throw new ReportError('Check the report platform.');
  if (after) validate(after);
  const db = await openReports();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(collection, 'readwrite');
      const store = transaction.objectStore(collection);
      let conflict = false;
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(new ReportError(conflict
        ? 'This report changed. Reopen Insights to see the latest version.'
        : 'Couldn’t save Insights. Check available storage and try again.'));
      // Check and replace in one transaction, including when deleting or writing the first report.
      const request = store.get(platform);
      request.onsuccess = () => {
        if (request.result?.revision !== before?.revision) {
          conflict = true;
          transaction.abort();
          return;
        }
        if (after) store.put(after);
        else store.delete(platform);
      };
    });
  } finally {
    db.close();
  }
}
