export const jobThreadRoute = '/project/:projectId/jobs/:jobId';
export const legacyJobThreadRoute = `${jobThreadRoute}/story`;

export function jobThreadPath(projectId: string, jobId: string): string {
  return `/project/${encodeURIComponent(projectId)}/jobs/${encodeURIComponent(jobId)}`;
}
