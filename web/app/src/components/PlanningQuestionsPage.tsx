import { Link, useParams } from 'react-router-dom';
import { useReviewV2 } from '../hooks/useReviewV2';
import { reviewThreadPath } from '../utils/reviewDocumentLocation';
import ReviewReply from './ReviewReply';

export default function PlanningQuestionsRoute() {
  const { projectId, jobId, reviewId, requestId } = useParams();
  if (!projectId || !jobId || !reviewId || !requestId) return <p role="status">This questions link is incomplete.</p>;
  return <PlanningQuestionsPage key={JSON.stringify([projectId, jobId, reviewId, requestId])}
    tenant={projectId} job={jobId} reviewId={reviewId} requestId={requestId} />;
}

function PlanningQuestionsPage({ tenant, job, reviewId, requestId }: { tenant: string; job: string; reviewId: string; requestId: string }) {
  const controller = useReviewV2(tenant, job, reviewId);
  return <main className="planning-questions-page" aria-labelledby="planning-questions-title">
    <Link to={reviewThreadPath(tenant, job, reviewId)} state={{ focusPlanningReply: requestId }}>← Back to review</Link>
    <h1 id="planning-questions-title">Planning questions</h1>
    <ReviewReply tenant={tenant} job={job} reviewId={reviewId} controller={controller} questions={{ requestId }} />
  </main>;
}
