import { reviewV2DirectionPolicy, type ReviewV2Request, type ReviewV2Setting } from '@colony2/shared';
import type { PracticeBoardProps } from '@askme/practice-board';

export type PlanningQuestion = {
  id: string;
  prompt: string;
  requires?: {id:string; value:string}[];
  choices: PracticeBoardProps['choices'];
  other: { id: string; label: string };
  skipLabel: string;
  otherLabel: string;
};

function isPlainActionString(setting: ReviewV2Setting, action: string) {
  return setting.applies_to.length === 1 && setting.applies_to[0] === action &&
    setting.schema.type === 'string' && Object.keys(setting.schema).length === 1 &&
    !('default' in setting) && !('reset_label' in setting) && !('description' in setting);
}

export function planningInterview(request: ReviewV2Request): PlanningQuestion[] | undefined {
  const [direction] = request.directions;
  const settings = request.settings ?? [];
  if (request.directions.length !== 1 || (direction.id !== 'send' && direction.id !== 'submit') || direction.continues_review ||
      'feedback_required' in direction || 'allow_attachments' in request.feedback ||
      settings.length < 2 || settings.length > (request.question_dependencies ? 32 : 16) || settings.length % 2) return;
  const policy = reviewV2DirectionPolicy(request, direction);
  if (policy.mode !== 'optional' || policy.allowAttachments) return;
  const questions: PlanningQuestion[] = [];
  for (let index = 0; index < settings.length / 2; index++) {
    const [choice, other] = settings.slice(2 * index, 2 * index + 2);
    if (choice.id !== `q${index}` || other.id !== `other${index}` || !choice.label.trim() || !other.label.trim() ||
        !isPlainActionString(choice, direction.id) || !isPlainActionString(other, direction.id) ||
        choice.control !== 'choice' || choice.value !== 'skip' || other.control !== 'text' || other.value !== '') return;
    const choices = choice.choices ?? [];
    const values = choices.length === 4 ? ['skip', '0', '1', 'other'] : ['skip', '0', '1', '2', 'other'];
    if (choices.length !== values.length || choices.some((option, i) => option.value !== values[i] || !option.label.trim())) return;
    const substantive = choices.slice(1, -1);
    if (new Set(substantive.map(option => option.label.trim())).size !== substantive.length) return;
    const [left, right, up] = substantive.map(option => ({ id: String(option.value), label: option.label }));
    const requires = request.question_dependencies?.[choice.id];
    if (requires !== undefined && (!Array.isArray(requires) || !requires.every(rule =>
      rule && questions.some(prior => prior.id === rule.id && prior.choices.some(o => o && o.id === rule.value))))) return;
    questions.push({
      ...(requires?.length ? {requires} : {}),
      id: choice.id, prompt: choice.label, choices: up ? [left, right, up] : [left, right],
      other: { id: other.id, label: other.label }, skipLabel: choices[0].label, otherLabel: choices[choices.length - 1].label,
    });
  }
  if (request.question_dependencies && Object.keys(request.question_dependencies).some(id => !questions.some(q => q.id === id))) return;
  return questions;
}

// Requirements always point backwards, so a single pass also removes hidden descendants.
export function reachableQuestions(questions: PlanningQuestion[], drafts: Record<string, unknown>) {
  const active = new Set<string>();
  return questions.filter(q => {
    if (q.requires?.some(r => !active.has(r.id) || drafts[r.id] !== r.value)) return false;
    active.add(q.id);
    return true;
  });
}

export function updateAnswers(questions: PlanningQuestion[], previous: Record<string, unknown>, changes: Record<string, unknown>) {
  const next = {...previous, ...changes};
  const active = new Set(reachableQuestions(questions, next));
  for (const q of questions) if (!active.has(q)) {
    delete next[q.id];
    delete next[q.other.id];
  }
  return next;
}

export function planningAnswerDraft(questions: PlanningQuestion[], drafts: Record<string, unknown>) {
  return Object.fromEntries(reachableQuestions(questions, drafts).flatMap(({ id, other }) => {
    const choice = drafts[id];
    const fields: [string, unknown][] = [[id, choice ?? 'skip']];
    if (choice === 'other') fields.push([other.id, drafts[other.id] ?? '']);
    return fields;
  }));
}

export const planningQuestionsRoute = '/project/:projectId/jobs/:jobId/reviews/:reviewId/questions/:requestId';

export function planningQuestionsPath(project: string, job: string, review: string, request: string) {
  const [projectID, jobID, reviewID, requestID] = [project, job, review, request].map(encodeURIComponent);
  return `/project/${projectID}/jobs/${jobID}/reviews/${reviewID}/questions/${requestID}`;
}
