import { describe, expect, it } from 'vitest';
import { changedReviewSettings, parseReviewV2, type ReviewV2Request } from '@colony2/shared';
import presenter from '../../tests/fixtures/planning/presenter-form.json';
import { planningAnswerDraft, planningInterview, reachableQuestions, updateAnswers } from './planningInterview';

const request = () => parseReviewV2(structuredClone(presenter.request));

describe('planning interview compatibility', () => {
  it('follows the selected branch and clears an obsolete answer on backtracking', () => {
    const form = request();
    form.question_dependencies = { q1: [{ id:'q0', value:'1' }] };
    const questions = planningInterview(form)!;
    expect(reachableQuestions(questions, {})).toHaveLength(1);
    const previous = {q0:'1', q1:'other', other1:'old branch', unrelated:'kept'};
    expect(reachableQuestions(questions, previous)).toHaveLength(2);
    const changed = updateAnswers(questions, previous, {q0:'0'});
    expect(changed).toEqual({q0:'0', unrelated:'kept'});
    expect(planningAnswerDraft(questions, {...previous, q0:'skip'})).toEqual({q0:'skip'});
    expect(reachableQuestions(questions, {...previous, q0:'other'})).toHaveLength(1);
    form.question_dependencies = { q0: [{ id:'q1', value:'1' }] };
    expect(planningInterview(form)).toBeUndefined();
  });

  it('preserves producer order and exact labels without relying on titles or localization', () => {
    const review = request();
    review.title = 'Not the planning title';
    review.settings![0].choices![0].label = 'Pass';
    review.settings![0].choices![1].label = '  Everyone — 世界  ';
    const questions = planningInterview(review)!;
    expect(questions.map(question => question.prompt)).toEqual(['Who should see a routine retry?', 'Where should we put the retry details?']);
    expect(questions[0].skipLabel).toBe('Pass');
    expect(questions.map(question => question.choices.map(option => option?.label))).toEqual([
      ['  Everyone — 世界  ', 'Only the owner'], ['Job Thread', 'Activity log', 'Both places'],
    ]);
  });

  it('omits defaults and inactive Other answers without trimming the active answer', () => {
    const review = request();
    const drafts = planningAnswerDraft(planningInterview(review)!, { q0: 'skip', other0: 'keep private', q1: 'other', other1: '  My exact words\n  ' });
    expect(changedReviewSettings(review, 'send', drafts)).toEqual({ q1: 'other', other1: '  My exact words\n  ' });
    expect(presenter.response_schema.oneOf[0].properties.direction.const).toBe('send');
    expect(presenter.response_schema.oneOf[0].properties.attachments.maxItems).toBe(0);
  });

  const unsupported: Record<string, (review: ReviewV2Request) => void> = {
    'empty batch': review => { review.settings = []; },
    'missing pair': review => { review.settings!.pop(); },
    'extra control': review => { review.settings!.push({...review.settings![1], id: 'extra'}); },
    'out-of-order settings': review => { review.settings!.reverse(); },
    'constraint': review => { review.settings![1].schema.maxLength = 42; },
    'reset rule': review => { Object.assign(review.settings![1], { default: '', reset_label: 'Reset' }); },
    'invalid choice': review => { review.settings![0].choices![2].value = 'not-a-producer-index'; },
    'duplicate label': review => { review.settings![0].choices![2].label = review.settings![0].choices![1].label; },
    'attachments': review => { review.directions[0].allow_attachments = true; },
    'approval': review => { review.directions[0].id = 'approve'; },
    'legacy action with a mismatched setting': review => {
      review.directions[0].id = 'submit';
      review.settings!.slice(1).forEach(setting => { setting.applies_to = ['submit']; });
    },
    'continuation': review => { review.directions[0].continues_review = true; },
    'required note': review => { review.directions[0].feedback_mode = 'required'; },
  };
  it.each(Object.entries(unsupported))('falls back for %s even with the planning title', (_label, change) => {
    const review = request();
    change(review);
    expect(planningInterview(review)).toBeUndefined();
  });
});
