import type { ChatItem } from '@yolren/contracts'

/** What the agent wants to be allowed while it changes a file you asked about: all of it, over
    the row's Deny and Allow (CodeEditor.tsx), as the chat's own ask shows it. */
export function AskedStep({ step }: { step: Extract<ChatItem, { kind: 'tool' }> }) {
  const said =
    step.tool === 'run'
      ? (step.full ?? step.detail)
      : [step.detail, step.full].filter(Boolean).join('\n')
  return said ? <p className="yl-ask__what">{said}</p> : null
}
