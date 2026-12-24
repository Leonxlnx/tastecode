/**
 * The Copy button of a block in an answer: a code block's (CodeBlock.tsx) and a table's
 * (MarkdownTable.tsx). Styles: styles/features/code.css.
 */
import { useEffect, useState } from 'react'
import { copyText } from '../clipboard'
import { DuplicateIcon } from '../icons'
import { CheckIcon } from '../pages/NavIcons'

/** `text`: read when it's pressed. `label`: what it says to a screen reader. */
export function CopyPill({ text, label }: { text: () => string; label: string }) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(timer)
  }, [copied])

  return (
    <button
      className="f-code-pill"
      data-copy=""
      data-copied={copied || undefined}
      aria-label={copied ? 'Copied' : label}
      onClick={() => {
        // "Copied" only once the clipboard has it: a write can be refused (the window
        // not focused), and then the button stays as it was.
        void copyText(text()).then(
          () => setCopied(true),
          () => {},
        )
      }}
    >
      <span className="f-code-icon" key={`icon-${copied}`} aria-hidden>
        {copied ? <CheckIcon size={12} /> : <DuplicateIcon size={12} />}
      </span>
      <span className="f-code-word" key={`word-${copied}`}>
        {copied ? 'Copied' : 'Copy'}
      </span>
    </button>
  )
}
