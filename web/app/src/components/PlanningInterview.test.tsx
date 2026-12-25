import { StrictMode, useLayoutEffect, useRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { PracticeBoardProps } from '@askme/practice-board';
import type { PlanningQuestion } from '../utils/planningInterview';
import PlanningInterview from './PlanningInterview';

const { boards, boardHeadings } = vi.hoisted(() => ({ boards: [] as PracticeBoardProps[], boardHeadings: [] as HTMLHeadingElement[] }));
vi.mock('@askme/practice-board', () => ({
  PracticeBoard: (props: PracticeBoardProps) => {
    const host = useRef<HTMLDivElement>(null);
    boards.push(props);
    useLayoutEffect(() => {
      const heading = document.createElement('h2');
      heading.textContent = props.prompt;
      host.current?.append(heading);
      boardHeadings.push(heading);
      return () => heading.remove();
    }, [props.prompt]);
    return <div ref={host}>
      <button disabled={!props.navigation?.canBack} onClick={props.navigation?.onBack}>Back</button>
    </div>;
  },
}));

const metadata = { topic: 'Routine retries', changeReason: 'Explain escalation choices' };
const questions: PlanningQuestion[] = ['q0', 'q1'].map((id, index) => ({
  ...metadata, id, prompt: `Prompt ${index}`, choices: [{ id: '0', label: 'Left' }, { id: '1', label: 'Right' }],
  skipLabel: 'Skip', otherLabel: 'Other', other: { id: `other${index}`, label: 'Write your answer' },
}));

it('drops metadata and rejects invalid, duplicate and late answer intents across Back and request changes', () => {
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
  expect(first.navigation?.canBack).toBe(false);
  expect(first.lowerAction).toBeUndefined();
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

function FocusHarness({ focusOnMount, writes }: { focusOnMount: boolean; writes: (answers: Record<string, string>) => void }) {
  const [step, setStep] = useState(0);
  const [drafts, setDrafts] = useState({});
  return <PlanningInterview draftIdentity="focus" questions={questions} step={step} setStep={setStep} drafts={drafts}
    updateDraft={answers => { writes(answers); setDrafts(prior => ({ ...prior, ...answers })); }}
    feedbackLabel="Comment" feedback="" setFeedback={() => {}} submit={() => {}} focusOnMount={focusOnMount} />;
}

const choose = () => {
  const { questionId, presentationKey, onSelect } = boards.at(-1)!;
  act(() => onSelect({ questionId, presentationKey, method: 'swipe', optionId: '0' }));
};

it.each([false, true])('focuses the surviving StrictMode headings without waiting for a frame (focusOnMount: %s)', async focusOnMount => {
  const writes = vi.fn();
  const heading = (name: string) => screen.getByRole('heading', { name });
  const expectFocusedHeading = (name: string) => {
    expect(heading(name)).toHaveFocus();
    expect(heading(name)).toHaveAttribute('tabindex', '-1');
  };
  render(<StrictMode><FocusHarness focusOnMount={focusOnMount} writes={writes} /></StrictMode>);
  const [replaced, surviving] = boardHeadings.slice(-2);
  expect(replaced).not.toBeInTheDocument();
  expect(replaced).not.toHaveAttribute('tabindex');
  expect(surviving).toBe(heading('Prompt 0'));
  await act(async () => {});
  if (focusOnMount) expectFocusedHeading('Prompt 0');
  else expect(heading('Prompt 0')).not.toHaveFocus();

  choose();
  await act(async () => {});
  expectFocusedHeading('Prompt 1');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  await act(async () => {});
  expectFocusedHeading('Prompt 0');
  expect(boards.at(-1)?.selectedOptionId).toBe('0');
  expect(writes.mock.calls).toEqual([[{ q0: '0' }]]);

  choose();
  await act(async () => {});
  expectFocusedHeading('Prompt 1');
  choose();
  await act(async () => {});
  expectFocusedHeading('Review your answers');
});

it('discards queued focus from earlier steps and from an unmounted interview', async () => {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  try {
    const view = render(<FocusHarness focusOnMount={false} writes={vi.fn()} />);
    choose();
    const earlier = screen.getByRole('heading', { name: 'Prompt 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    const current = screen.getByRole('heading', { name: 'Prompt 0' });
    expect(focus).not.toHaveBeenCalled();
    await act(async () => {});
    expect(earlier).not.toHaveAttribute('tabindex');
    expect(focus.mock.contexts).toEqual([current]);
    expect(current).toHaveFocus();

    focus.mockClear();
    choose();
    view.unmount();
    await act(async () => {});
    expect(focus).not.toHaveBeenCalled();
  } finally {
    focus.mockRestore();
  }
});
