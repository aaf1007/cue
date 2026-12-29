import type {FootageCoverage} from './desktopAgent.ts';

export type CoverageSummary = {visual:number;timing:number;unavailable:number;protected:number};

export function summarizeCoverage(coverage:FootageCoverage):CoverageSummary {
  const visual = coverage.takes.filter(take => take.evidence.status === 'visual').length;
  return {visual,timing:coverage.takes.length-visual,protected:coverage.protected,unavailable:coverage.unavailable};
}

export function coverageLabel(summary:CoverageSummary):string {
  const {visual,timing,unavailable} = summary;
  return [visual && visual+' recognized',timing && timing+' timing only',
    summary.protected && summary.protected+' protected',unavailable && unavailable+' unavailable'].filter(Boolean).join(' · ');
}
