import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { PracticeBoardProps } from '@askme/practice-board';
import type { PlanningQuestion } from '../utils/planningInterview';
import PlanningInterview from './PlanningInterview';

const boards = vi.hoisted(() => [] as PracticeBoardProps[]);
vi.mock('@askme/practice-board', () => ({
  PracticeBoard: (props: PracticeBoardProps) => { boards.push(props); return <h2>{props.prompt}</h2>; },
}));

it('drops metadata and rejects invalid, duplicate and late answer intents across Back and request changes', () => {
  const metadata = { topic: 'Routine retries', changeReason: 'Explain escalation choices' };
  const questions: PlanningQuestion[] = ['q0', 'q1'].map((id, index) => ({
    ...metadata, id, prompt: `Prompt ${index}`, choices: [{ id: '0', label: 'Left' }, { id: '1', label: 'Right' }],
    skipLabel: 'Skip', otherLabel: 'Other', other: { id: `other${index}`, label: 'Write your answer' },
  }));
  const submit = vi.fn();
  const writes = vi.fn();
  const latest = () => boards.at(-1)!;
  const intent = (board: PracticeBoardProps, optionId = '0') => ({
    questionId: board.questionId, presentationKey: board.presentationKey, method: 'swipe' as const, optionId,
  });
  function Harness({ request }: { request: string }) {
    const [step, setStep] = useState(0);
    const [drafts, setDrafts] = useState({});
    return <PlanningInterview draftIdentity={request} questions={questions} step={step} setStep={setStep} drafts={drafts}
      updateDraft={answers => { writes(answers); setDrafts(prior => ({ ...prior, ...answers })); }}
      feedbackLabel="Comment" feedback="" setFeedback={() => {}} submit={submit} focusOnMount={false} />;
  }
  const view = render(<Harness request="native-one" />);
  const first = latest();
  expect(questions[0]).toMatchObject(metadata);
  expect(first.topic).toBeUndefined();
  expect(first.changeReason).toBeUndefined();
  expect(first.navigation).toBeUndefined();
  act(() => {
    first.onSelect(intent(first, 'not-offered'));
    first.onSelect({ ...intent(first), questionId: 'q1' });
    first.onSelect({ ...intent(first), presentationKey: 'stale-key' });
  });
  expect(writes).not.toHaveBeenCalled();
  act(() => { first.onSelect(intent(first)); first.onSelect(intent(first, '1')); });
  expect(writes.mock.calls).toEqual([[{ q0: '0' }]]);
  expect(screen.getByText('Question 2 of 2')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  const restored = latest();
  expect(restored.presentationKey).not.toBe(first.presentationKey);
  expect(restored.selectedOptionId).toBe('0');
  act(() => { first.onSelect(intent(first, '1')); restored.onSelect(intent(first, '1')); });
  expect(writes).toHaveBeenCalledTimes(1);
  view.rerender(<Harness request="native-two" />);
  act(() => restored.onSelect(intent(restored, '1')));
  expect(writes).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
  expect(screen.getByText('Question 1 of 2')).toBeVisible();
});
