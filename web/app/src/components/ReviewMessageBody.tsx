import type { ComponentProps, ReactNode } from 'react';
import type { ReviewV2Request } from '@colony2/shared';
import type { ReaderDocument } from './ReviewDocuments';
import { referenceIdentity } from './historicalDocuments';
import { senderCell } from './conversationPresentation';
import SafeMessageMarkdown from './SafeMessageMarkdown';

function lastAgentTurn(request: ReviewV2Request) {
  const lastTurn = request.conversation[request.conversation.length - 1];
  return lastTurn?.role === 'agent' ? lastTurn : undefined;
}

export function withAnswerAttachments(request: ReviewV2Request, documents: Record<string, ReaderDocument>): Record<string, ReaderDocument> {
  const attachments = lastAgentTurn(request)?.attachments;
  if (!attachments?.length) return documents;
  const catalog = { ...documents };
  const listed = new Set(Object.values(documents).map(document => referenceIdentity({ kind: 'stored', stored: document.stored })));
  for (const [index, attachment] of attachments.entries()) {
    const identity = referenceIdentity({ kind: 'stored', stored: attachment.stored });
    if (listed.has(identity)) continue;
    listed.add(identity);
    let id = `answer-attachment:${index + 1}`;
    while (Object.prototype.hasOwnProperty.call(catalog, id)) id = `#${id}`;
    catalog[id] = { ...attachment, hideIdentifier: true };
  }
  return catalog;
}

export default function ReviewMessageBody({ request, hasDocument, children, documentLinks }: {
  request: ReviewV2Request;
  hasDocument: boolean;
  children?: ReactNode;
  documentLinks?: ComponentProps<typeof SafeMessageMarkdown>['documentLinks'];
}) {
  const answer = lastAgentTurn(request);
  const answerSender = senderCell(answer);
  const hasPrompt = !!request.question.trim();
  const answerText = answer?.text.trim();
  const showAnswerSender = !!answerSender && (!!answerText || !!answer?.attachments.length);
  const repeatedAnswer = answerText && (request.question.trim() === answerText || request.question.trimStart().startsWith(`${answerText}\n\n`));
  if (!answerText && !showAnswerSender && !hasPrompt && !children) return null;

  return <>
    <section aria-label="Review message" className="review-message-body">
      {showAnswerSender && <p><strong>Reply from {answerSender}</strong></p>}
      {answerText && !repeatedAnswer && <p className="review-message-answer">{answer?.text}</p>}
      {hasPrompt && <SafeMessageMarkdown documentLinks={documentLinks}>{request.question}</SafeMessageMarkdown>}
      {children}
    </section>
    {hasDocument && <hr className="review-message-divider" />}
  </>;
}
