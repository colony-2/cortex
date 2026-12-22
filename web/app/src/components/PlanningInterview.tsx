import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, Input } from 'antd';
import { PracticeBoard, type PracticeBoardProps } from '@askme/practice-board';
import '@askme/practice-board/style.css';
import { useReviewDraft } from '../hooks/useReviewDraft';
import type { PlanningQuestion } from '../utils/planningInterview';

type Props = {
  draftIdentity: string;
  questions: PlanningQuestion[];
  step: number;
  setStep: (step: number) => void;
  drafts: Record<string, unknown>;
  updateDraft: (answers: Record<string, string>) => void;
  feedbackLabel: string;
  feedback: string;
  setFeedback: (value: string) => void;
  submit: () => void;
  focusOnMount: boolean;
  branching: boolean;
};

type Intent = Pick<Parameters<PracticeBoardProps['onSelect']>[0], 'questionId' | 'presentationKey'>;

function Question({ question, draftIdentity, step, total, go, drafts, updateDraft, branching }:
  Pick<Props, 'step' | 'draftIdentity' | 'drafts' | 'updateDraft' | 'branching'> & {
    question: PlanningQuestion;
    total: number;
    go: (step: number) => void;
  }) {
  const { id, prompt, choices, other, otherLabel, skipLabel } = question;
  const presentationKey = useId();
  const inputID = useId();
  const field = useRef<HTMLLabelElement>(null);
  const focusField = useRef(false);
  const live = useRef(false);
  const selected = typeof drafts[id] === 'string' ? drafts[id] : null;
  const text = typeof drafts[other.id] === 'string' ? drafts[other.id] as string : '';
  const [savedOther, setSavedOther] = useReviewDraft(branching ? undefined : draftIdentity, `planning-other:${id}`, false);
  const [localOther, setLocalOther] = useState(false);
  const [pendingOther, setPendingOther] = branching ? [localOther, setLocalOther] : [savedOther, setSavedOther];
  const editingOther = pendingOther || selected === 'other';
  const current = useRef({ id, presentationKey, choices });
  useLayoutEffect(() => { current.current = { id, presentationKey, choices }; }, [id, presentationKey, choices]);
  useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (!editingOther || !focusField.current) return;
    focusField.current = false;
    field.current?.querySelector('textarea')?.focus();
  }, [editingOther]);

  const matches = (intent: Intent) => live.current && intent.questionId === current.current.id &&
    intent.presentationKey === current.current.presentationKey;
  const move = (next: number, answers?: Record<string, string>) => {
    if (!live.current) return;
    live.current = false;
    if (answers) {
      setPendingOther(false);
      updateDraft(answers);
    }
    go(next);
  };
  const confirmOther = () => move(step + 1, { [id]: 'other', [other.id]: text });

  return <>
    <p className="planning-interview-progress">Question {step + 1}{!branching && ` of ${total}`}</p>
    <PracticeBoard questionId={id} prompt={prompt} choices={choices} presentationKey={presentationKey}
      disabled={false} selectedOptionId={editingOther ? 'other' : selected}
      onSelect={intent => {
        if (matches(intent) && current.current.choices.some(choice => choice?.id === intent.optionId)) {
          move(step + 1, { [id]: intent.optionId });
        }
      }}
      lowerAction={{ id: 'other', label: otherLabel, onActivate: intent => {
        if (!matches(intent) || intent.actionId !== 'other') return;
        if (editingOther) field.current?.querySelector('textarea')?.focus();
        else {
          focusField.current = true;
          setPendingOther(true);
        }
      } }} />
    {editingOther && <div className="planning-interview-actions planning-interview-other">
      <label ref={field} className="planning-interview-field" htmlFor={inputID}>
        {other.label} (optional)
        <Input.TextArea id={inputID} rows={2} value={text}
          onChange={event => { if (live.current) updateDraft({ [other.id]: event.target.value }); }}
          onKeyDown={event => {
            if (!window.matchMedia('(min-width: 768px)').matches || event.defaultPrevented || event.key !== 'Enter' ||
                event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat ||
                event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
            event.preventDefault();
            event.stopPropagation();
            confirmOther();
          }} />
      </label>
      <Button onClick={confirmOther}>Use Other</Button>
    </div>}
    <div className="planning-interview-actions planning-interview-nav">
      <Button disabled={step === 0} onClick={() => move(step - 1)}>Back</Button>
      <Button aria-pressed={!editingOther && selected === 'skip'} onClick={() => move(step + 1, { [id]: 'skip' })}>{skipLabel}</Button>
      <Button type="primary" disabled={!selected && !editingOther}
        onClick={() => editingOther ? confirmOther() : move(step + 1)}>Next</Button>
    </div>
  </>;
}

export default function PlanningInterview({ draftIdentity, questions, step, setStep, drafts, updateDraft, feedbackLabel,
  feedback, setFeedback, submit, focusOnMount, branching }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(focusOnMount);
  const inputID = useId();
  const question = questions[step];
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      moveFocus.current = false;
      const heading = root.current?.querySelector('h2');
      if (!heading) return;
      heading.tabIndex = -1;
      heading.focus();
    });
    return () => { cancelled = true; };
  }, [step]);
  const go = (next: number) => {
    moveFocus.current = true;
    setStep(next);
  };
  const answer = (id: string) => typeof drafts[id] === 'string' ? drafts[id] as string : '';
  return <div className="planning-interview" ref={root}>
    {question ? <Question key={JSON.stringify([draftIdentity, step, question.id])} question={question}
      draftIdentity={draftIdentity} step={step} total={questions.length} go={go} drafts={drafts} updateDraft={updateDraft} branching={branching} /> : <>
      <h2 tabIndex={-1}>Review your answers</h2>
      <dl className="planning-interview-summary">
        {questions.map(({ id, prompt, choices, other, skipLabel, otherLabel }) => {
          const selected = answer(id);
          const choice = choices.find(option => option?.id === selected)?.label;
          return <div key={id}><dt>{prompt}</dt>
            <dd>{choice ?? (selected === 'other' ? answer(other.id) || otherLabel : skipLabel)}</dd></div>;
        })}
      </dl>
      <label className="planning-interview-field" htmlFor={inputID}>{feedbackLabel} (optional)
        <Input.TextArea id={inputID} rows={3} value={feedback} onChange={event => setFeedback(event.target.value)} />
      </label>
      <p className="planning-interview-progress">Sending shares your answers without approving the work.</p>
      <div className="planning-interview-actions planning-interview-nav">
        <Button onClick={() => go(step - 1)}>Back</Button>
        <Button type="primary" onClick={submit}>Send my answers</Button>
      </div>
    </>}
  </div>;
}
