/** A note in an answer (`> [!WARNING]`, note.ts): a quote that says what it is, with its sign
    and name over its words. Styles: chat.css. */
import type { ReactNode } from 'react'
import { InfoIcon, WarningIcon } from '../icons'
import type { NoteKind } from './note'

const NAMES: Record<NoteKind, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
}

export function MarkdownNote({ kind, children }: { kind: NoteKind; children: ReactNode }) {
  const grave = kind === 'warning' || kind === 'caution'
  return (
    <div className="yl-md__note" data-kind={kind} role="note" aria-label={NAMES[kind]}>
      <p className="yl-md__note-name">
        {grave ? <WarningIcon size={13} /> : <InfoIcon size={13} />}
        {NAMES[kind]}
      </p>
      {children}
    </div>
  )
}
