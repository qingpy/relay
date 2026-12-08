import { memo, useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import type { PluggableList } from 'unified';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import 'katex/dist/katex.min.css';
// Installs a global copy handler: selecting rendered math copies its LaTeX source.
import 'katex/dist/contrib/copy-tex.mjs';
import { CodeBlock } from './CodeBlock';
import {
  GFM_STRIKE,
  protectCodePipes,
  remarkEmphasis,
  remarkHtmlBr,
  remarkMathChat,
  remarkRestorePipes,
} from '@/lib/markdown';

const components: Components = {
  a: ({ node: _node, ...props }) => (
    <a {...props} target="_blank" rel="noopener noreferrer" />
  ),
  pre: CodeBlock,
};

const remarkPlugins: PluggableList = [
  remarkMathChat,
  [remarkGfm, GFM_STRIKE],
  remarkEmphasis,
  remarkBreaks,
  remarkRestorePipes,
  remarkHtmlBr,
];

const rehypePlugins: PluggableList = [
  [rehypeKatex, { throwOnError: false, strict: false }],
  [rehypeHighlight, { detect: true, ignoreMissing: true }],
];

export const Markdown = memo(function Markdown({
  children,
}: {
  children: string;
}) {
  const text = useMemo(() => protectCodePipes(children), [children]);

  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
