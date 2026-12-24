import type { ComponentProps, ReactNode } from 'react';
import { storedDocumentURL, type ReviewV2Request } from '@colony2/shared';
import SafeMessageMarkdown from './SafeMessageMarkdown';

export default function ReviewMessageBody({ request, tenant, hasDocument, children, documentLinks }: {
  request: ReviewV2Request;
  tenant: string;
  hasDocument: boolean;
  children?: ReactNode;
  documentLinks?: ComponentProps<typeof SafeMessageMarkdown>['documentLinks'];
}) {
  const lastTurn = request.conversation[request.conversation.length - 1];
  const answer = lastTurn?.role === 'agent' ? lastTurn : undefined;
  const files = new Map<string,string>();
  for (const { name, stored } of answer?.attachments ?? []) {
    const url = storedDocumentURL(tenant, stored.key);
    if (!files.has(url)) files.set(url, (name || stored.key.name).split('/').pop()!);
  }
  const hasPrompt = !!request.question.trim();
  if (!answer?.text.trim() && !files.size && !hasPrompt && !children) return null;

  return <>
    <section aria-label="Review message" className="review-message-body">
      {answer?.text.trim() && <p className="review-message-answer">{answer.text}</p>}
      {Array.from(files, ([url, name]) =>
        <p key={url}><a href={url} download>
          Download {name}
        </a></p>
      )}
      {hasPrompt && <SafeMessageMarkdown documentLinks={documentLinks}>{request.question}</SafeMessageMarkdown>}
      {children}
    </section>
    {hasDocument && <hr className="review-message-divider" />}
  </>;
}
