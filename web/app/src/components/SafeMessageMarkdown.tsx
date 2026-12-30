import { createContext, useContext, useRef, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Link, type To } from 'react-router-dom';
import { copyText } from '../utils/copyText';
import MarkdownTable from './review/MarkdownTable';
import './reviewV2.css';

type Node = { type: string; value?: string; children?: Node[] };
function proseBreaks() {
  return (tree: Node) => {
    const visit = (node: Node, prose = false) => {
      if (!node.children || node.type === 'table') return;
      const inside = prose || node.type === 'paragraph' || node.type === 'heading';
      node.children = node.children.flatMap(child => {
        if (inside && child.type === 'text' && child.value?.includes('\n')) {
          return child.value.split('\n').flatMap((value, index) => index ? [{ type: 'break' }, { type: 'text', value }] : [{ type: 'text', value }]);
        }
        visit(child, inside);
        return [child];
      });
    };
    visit(tree);
  };
}

type DocumentLinks = {
  to: (id: string) => To | undefined;
  state?: unknown;
  onActivate?: (id: string, trigger: HTMLAnchorElement) => void;
};
const DocumentLinkContext = createContext<DocumentLinks | undefined>(undefined);

function documentId(href: string | undefined) {
  if (!href || href.startsWith('/') || /[:?#\\\s\x00-\x1f\x7f]/.test(href)) return undefined;
  try {
    const id = decodeURIComponent(href);
    if (!id.trim() || /^(?:\/|[a-z][a-z\d+.-]*:)/i.test(id.trimStart()) || /[\\\x00-\x1f\x7f]/.test(id)) return undefined;
    return id;
  } catch {
    return undefined;
  }
}

const MessageLink: NonNullable<Components['a']> = ({ children, href }) => {
  const documents = useContext(DocumentLinkContext);
  if (href && /^(https?:|mailto:)/i.test(href)) {
    return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
  }
  const id = documents && documentId(href);
  const to = id ? documents.to(id) : undefined;
  return to && id ? <Link to={to} state={documents.state} onClick={event => {
    if (!event.defaultPrevented && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      documents.onActivate?.(id, event.currentTarget);
    }
  }}>{children}</Link> : <span>{children} (link unavailable)</span>;
};

const components: Components = {
  table: MarkdownTable,
  a: MessageLink,
  img: ({ alt }) => <span>Image unavailable: {alt || 'unbound image'}</span>,
};
const remarkPlugins = [remarkGfm, proseBreaks];

const CopyablePre: NonNullable<Components['pre']> = ({ children }) => {
  const code = useRef<HTMLPreElement>(null);
  const [notice, setNotice] = useState('');
  async function copy() {
    const text = code.current?.textContent;
    if (!text) return;
    try {
      const result = copyText(text);
      if (result.method === 'modern') await result.completion;
      else if (!result.copied) throw new Error('Copy unavailable');
      setNotice('Copied');
    } catch {
      setNotice('Could not copy; select the code to copy it manually.');
    }
  }
  return <div className="message-code"><pre ref={code} tabIndex={0}>{children}</pre>
    <button type="button" onClick={() => void copy()}>Copy code</button>
    <span role="status">{notice}</span>
  </div>;
};
const copyableComponents = { ...components, pre: CopyablePre };

export default function SafeMessageMarkdown({ children, copyable = false, documentLinks }: {
  children: string; copyable?: boolean; documentLinks?: DocumentLinks;
}) {
  return <div className="review-v2-question-markdown">
    <DocumentLinkContext.Provider value={documentLinks}>
      <Markdown skipHtml remarkPlugins={remarkPlugins} components={copyable ? copyableComponents : components}>{children}</Markdown>
    </DocumentLinkContext.Provider>
  </div>;
}
