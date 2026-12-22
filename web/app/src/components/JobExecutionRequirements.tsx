import { jobThreadPath } from '../utils/jobThreadPath';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import type { RecipeJobSummary } from '@colony2/shared/types';
import { requirementSummary } from '../utils/executionRequirements';
import { jobFilterSearch } from '../utils/jobFilters';
import './JobEnvironment.css';

export default function JobExecutionRequirements({ job, projectId, navigationState }: {
  job: RecipeJobSummary; projectId: string; navigationState?: Record<string, unknown>;
}) {
  const [params] = useSearchParams();
  const location = useLocation();
  const summary = requirementSummary(job);
  if (!summary) return null;
  const query = new URLSearchParams(jobFilterSearch(params));
  query.set('tab', 'runtime');
  return <Link className="job-requirements-summary" to={`${jobThreadPath(projectId, job.job_id)}?${query}`}
    title={summary}
    state={{ ...navigationState, goalsReturnTo: navigationState?.goalsReturnTo || location.pathname + location.search }}>
    <span>{summary}</span>
  </Link>;
}
