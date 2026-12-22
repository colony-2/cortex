import { matchRoutes, type Location } from 'react-router-dom';
import { jobThreadPath, legacyJobThreadRoute } from '../utils/jobThreadPath';

export function nextGraphHistoryIndex(): number | undefined {
  const index = window.history.state?.idx;
  return Number.isInteger(index) && index >= 0 ? index + 1 : undefined;
}

export function graphEntryState(location: Location) {
  return { ...location.state, graphOrigin: { path: location.pathname, index: nextGraphHistoryIndex() } };
}

export function canPopGraphEntry(location: Location): boolean {
  const origin = location.state?.graphOrigin;
  if (!origin || !Number.isInteger(origin.index) || origin.index <= 0 || origin.index !== window.history.state?.idx) return false;
  if (origin.path === location.pathname) return true;
  if (typeof origin.path !== 'string') return false;
  const legacyMatch = matchRoutes([{ path: legacyJobThreadRoute }], { pathname: origin.path })?.[0];
  const { projectId, jobId } = legacyMatch?.params ?? {};
  return !!projectId && !!jobId && jobThreadPath(projectId, jobId) === location.pathname;
}

export const dagPath = (tenant: string, job: string, type?: string) => type === 'recipe'
  ? `${jobThreadPath(tenant, job)}?tab=dag`
  : `/project/${encodeURIComponent(tenant)}/jobs/${encodeURIComponent(job)}/tree`;

/** Only recorded DAG destinations in this tenant may be used as return links. */
export function dagReturnPath(value: unknown, tenant: string): string | undefined {
  if (typeof value !== 'string') return;
  const tree = value.match(/^\/project\/([^/]+)\/jobs\/([^/]+)\/tree$/);
  const thread = value.match(/^\/project\/([^/]+)\/jobs\/([^/]+)\?tab=dag$/);
  const match = tree ?? thread ?? value.match(/^\/project\/([^/]+)\/jobs\/([^/]+)\/story\?tab=dag$/) ?? value.match(/^\/([^/]+)\/jobs\/([^/]+)\?tab=dag$/);
  if (!match || match[1] !== encodeURIComponent(tenant)) return;
  try {
    const job = decodeURIComponent(match[2]);
    if (!job || job === '.' || job === '..' || /[/\\?#]/.test(job)) return;
    return tree || thread ? value : dagPath(tenant, job, 'recipe');
  } catch { return; }
}
