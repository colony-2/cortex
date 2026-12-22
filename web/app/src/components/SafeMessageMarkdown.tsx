import { useRef, useState } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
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

const components: Components = {
  table: MarkdownTable,
  a: ({ children, href }) => /^(https?:|mailto:)/i.test(href || '')
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children} (link unavailable)</span>,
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

export default function SafeMessageMarkdown({ children, copyable = false }: {children: string; copyable?: boolean}) {
  return <div className="review-v2-question-markdown">
    <Markdown skipHtml remarkPlugins={remarkPlugins} components={copyable ? copyableComponents : components}>{children}</Markdown>
  </div>;
}
