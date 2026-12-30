import type { ChatItem } from '@yolren/contracts'
import { CommandText } from '../chat/CommandText'

/** What the agent wants to be allowed while it changes a file you asked about: all of it, over
    the row's Deny and Allow (CodeEditor.tsx), as the chat's own ask shows it. */
export function AskedStep({ step }: { step: Extract<ChatItem, { kind: 'tool' }> }) {
  const said =
    step.tool === 'run'
      ? (step.full ?? step.detail)
      : [step.detail, step.full].filter(Boolean).join('\n')
  if (!said) return null
  return <p className="yl-ask__what">{step.tool === 'run' ? <CommandText text={said} /> : said}</p>
}
