import { memo, type ComponentProps } from 'react'
import { RichMarkdown } from './RichMarkdown.js'
import { createMathPlugin } from '@streamdown/math'
import 'katex/dist/katex.min.css'
import { shikiPlugin } from './highlighter.js'

// Single dollars stay text ("$5 and $10"); the delimiter normalizer rewrites formulas.
export const mathPlugins = {
  code: shikiPlugin,
  math: createMathPlugin({ singleDollarTextMath: false, errorColor: 'var(--text-3)' }),
}

export const CompletedMarkdown = memo(function CompletedMarkdown(
  props: ComponentProps<typeof RichMarkdown>,
) {
  return <RichMarkdown {...props} plugins={mathPlugins} />
})
