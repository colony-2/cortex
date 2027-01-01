import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from 'antd';
import { PracticeBoard, type PracticeBoardProps } from '@askme/practice-board';
import '@askme/practice-board/style.css';
import type { PlanningQuestion } from '../utils/planningInterview';
import MessageEditor, { type MessageEditorHandle, type MessageEditorMode } from './MessageEditor';
import MessageEditorFooterTools from './MessageEditorFooterTools';

type Props = {
  draftIdentity: string;
  questions: PlanningQuestion[];
  step: number;
  setStep: (step: number) => void;
  drafts: Record<string, unknown>;
  updateDraft: (answers: Record<string, string>) => void;
  feedbackLabel: string;
  feedback: string;
  setFeedback: (value: string, mode: MessageEditorMode) => void;
  submit: (feedback: string) => void;
  focusOnMount: boolean;
  focusBoardOnOpen?: boolean;
  disabled?: boolean;
  branching: boolean;
};

const otherReasons = new Map([
  ['wrong_framing', 'This doesn’t make sense'],
  ['missing_option', 'An option is missing'],
  ['dont_care', 'Don’t care'],
]);

function Question({ question, step, total, go, drafts, updateDraft, disabled, branching }:
  Pick<Props, 'step' | 'drafts' | 'updateDraft' | 'disabled' | 'branching'> & {
    question: PlanningQuestion;
    total: number;
    go: (step: number | 'review', focusBoard?: boolean) => void;
  }) {
  const { id, prompt, choices, other, skipLabel } = question;
  const presentationKey = useId();
  const live = useRef(false);
  const currentChoices = useRef(choices);
  const [stage, setStage] = useState<NonNullable<PracticeBoardProps['stage']>>('');
  const selected = typeof drafts[id] === 'string' ? drafts[id] : null;
  const previousResponse = selected === 'other' && typeof drafts[other.id] === 'string' ? drafts[other.id] as string : undefined;
  const previousReason = previousResponse && [...otherReasons].find(([, label]) => label === previousResponse)?.[0];
  // The review form stores the exact text even though Ask trims its confirmation payload.
  const typedText = useRef<string>();
  useLayoutEffect(() => { currentChoices.current = choices; }, [choices]);
  useLayoutEffect(() => {
    live.current = !disabled;
    return () => { live.current = false; };
  }, [disabled]);

  const move = (next: number | 'review', answers?: Record<string, string>, focusBoard = false) => {
    if (!live.current) return;
    live.current = false;
    if (answers) updateDraft(answers);
    go(next, focusBoard);
  };

  return <div className="planning-interview-question">
    <p className="planning-interview-progress">Question {step + 1}{!branching && ` of ${total}`}</p>
    <div className="planning-interview-board"
      onInputCapture={event => {
        if (event.target instanceof HTMLTextAreaElement) typedText.current = event.target.value;
      }}
      onKeyDownCapture={event => {
        if (event.target instanceof HTMLTextAreaElement && event.key === 'Enter' &&
            (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey)) {
          event.stopPropagation();
        }
      }}>
      <PracticeBoard questionId={id} prompt={prompt} choices={choices} presentationKey={presentationKey}
        disabled={!!disabled} selectedOptionId={selected === 'other' ? 'none_fit' : selected}
        previousRejectionReason={previousReason || (selected === 'other' ? 'other' : undefined)}
        previousResponse={previousReason ? undefined : previousResponse}
        stage={stage} onStageChange={next => {
          typedText.current = undefined;
          setStage(next);
        }}
        navigation={{
          canBack: step > 0,
          canForward: !stage && !!selected,
          onBack: () => move(step - 1),
          onForward: () => move(step + 1),
        }}
        onSelect={intent => {
          if (!live.current || intent.questionId !== id || intent.presentationKey !== presentationKey) return;
          const focusBoard = intent.method === 'keyboard';
          if (currentChoices.current.some(choice => choice?.id === intent.optionId)) {
            move(step + 1, { [id]: intent.optionId }, focusBoard);
          } else if (intent.optionId === 'none_fit') {
            const text = intent.rejectionReason === 'other' && intent.responseText
              ? typedText.current ?? intent.responseText
              : otherReasons.get(intent.rejectionReason ?? '');
            if (text !== undefined) move(step + 1, { [id]: 'other', [other.id]: text }, focusBoard);
          }
        }} />
    </div>
    {!stage && <div className="planning-interview-actions">
      <Button disabled={disabled} aria-pressed={selected === 'skip'}
        onClick={() => move(step + 1, { [id]: 'skip' })}>{skipLabel}</Button>
      <Button type="primary" disabled={disabled} onClick={() => move('review')}>Review and send</Button>
    </div>}
  </div>;
}

export default function PlanningInterview({ draftIdentity, questions, step, setStep, drafts, updateDraft, feedbackLabel,
  feedback, setFeedback, submit, focusOnMount, focusBoardOnOpen, disabled, branching }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const feedbackEditor = useRef<MessageEditorHandle>(null);
  const [editorControls, setEditorControls] = useState<HTMLDivElement | null>(null);
  const nextFocus = useRef<'heading' | 'board'>();
  const inputID = useId();
  const [reviewingEarly, setReviewingEarly] = useState(false);
  const question = reviewingEarly ? undefined : questions[step];
  useLayoutEffect(() => {
    if (disabled || (!focusOnMount && !nextFocus.current)) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const preferBoard = nextFocus.current ? nextFocus.current === 'board' : focusBoardOnOpen;
      nextFocus.current = undefined;
      const container = root.current;
      if (preferBoard && container) {
        // Ask accepts arrows from the handle or an answer. On phones the handle is hidden.
        const handle = container.querySelector<HTMLElement>('.ask-practice-board__handle');
        const choices = container.querySelectorAll<HTMLElement>('.ask-practice-board textarea, .ask-practice-board__option:not(:disabled)');
        const control = [handle, ...choices].find(element => element?.getClientRects().length && getComputedStyle(element).visibility === 'visible');
        if (control) {
          control.focus();
          return;
        }
      }
      const heading = container?.querySelector('h2');
      if (!heading) return;
      heading.tabIndex = -1;
      heading.focus();
    });
    return () => { cancelled = true; };
  }, [step, reviewingEarly, focusOnMount, focusBoardOnOpen, disabled]);
  const go = (next: number | 'review', focusBoard = false) => {
    nextFocus.current = focusBoard ? 'board' : 'heading';
    setReviewingEarly(next === 'review');
    if (next !== 'review') setStep(next);
  };
  const answer = (id: string) => typeof drafts[id] === 'string' ? drafts[id] as string : '';
  const answered = questions.flatMap(({ id, prompt, choices, other, otherLabel }) => {
    const selected = answer(id);
    const label = selected === 'other' ? answer(other.id) || otherLabel
      : choices.find(option => option?.id === selected)?.label;
    return label ? [{ id, prompt, label }] : [];
  });
  return <div className="planning-interview" ref={root}>
    {question ? <Question key={JSON.stringify([draftIdentity, step, question.id])} question={question}
      step={step} total={questions.length} go={go} drafts={drafts} updateDraft={updateDraft} disabled={disabled} branching={branching} /> : <>
      <div className="planning-interview-confirmation">
        <h2 tabIndex={-1}>Review your answers</h2>
        {answered.length ? <dl className="planning-interview-summary">
          {answered.map(({ id, prompt, label }) => <div key={id}><dt>{prompt}</dt><dd>{label}</dd></div>)}
        </dl> : <p className="planning-interview-progress">No answers selected.</p>}
        <div className="planning-interview-field">
          <label id={`${inputID}-label`} htmlFor={inputID} onClick={() => { if (!disabled) feedbackEditor.current?.focus(); }}>{feedbackLabel} (optional)</label>
          <MessageEditor controlsTarget={editorControls} ref={feedbackEditor} id={inputID} aria-labelledby={`${inputID}-label`}
            value={feedback} disabled={disabled} onChange={setFeedback} />
        </div>
        <p className="planning-interview-progress">Sending shares your answers without approving the work.</p>
      </div>
      <div className="planning-interview-actions planning-interview-nav planning-interview-send">
        <Button disabled={disabled} onClick={() => go(reviewingEarly ? step : step - 1)}>Back</Button>
        <Button type="primary" disabled={disabled} onClick={() => {
          if (!feedbackEditor.current?.composing()) submit(feedbackEditor.current?.getMarkdown() ?? feedback);
        }}>Send my answers</Button>
        <MessageEditorFooterTools controlsRef={setEditorControls} />
      </div>
    </>}
  </div>;
}
