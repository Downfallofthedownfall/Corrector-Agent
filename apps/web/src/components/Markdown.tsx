// Must be the CSS of the KaTeX build that rehype-katex renders with (0.16.x): 0.19 renamed
// .accent/.overlay to .katex-accent/.katex-overlay, so \vec lost its positioning and fell
// onto the baseline. apps/web/test/deps.test.ts keeps the two versions equal.
import 'katex/dist/katex.min.css'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { rehypeDropComments } from '../lib/markdown.ts'

/** Markdown with $…$ / $$…$$ math (KaTeX), as GitHub renders it (HTML comments hidden). */
export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={`md ${className ?? ''}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeDropComments, [rehypeKatex, { throwOnError: false }]]}>
        {children}
      </ReactMarkdown>
    </div>
  )
}
