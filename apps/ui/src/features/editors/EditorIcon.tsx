/** A code editor: its own mark, by the id the desktop host lists it under
    (apps/desktop/src/host/editors.ts), its first letter where there is no mark of it to be had, or
    whichever one: the sheet of the file icons with the two brackets of code in it. */
import { useId } from 'react'
import { letterOf, markOf } from '../../brands'
import { ProviderLogo } from '../../ProviderLogo'

/** The ids that aren't the name of their mark. */
const MARKS: Record<string, string> = { 'vscode-insiders': 'vscode', 'android-studio': 'android' }

export function EditorIcon({
  size = 16,
  editor,
}: {
  size?: number
  editor?: { id: string; name: string }
}) {
  const cut = useId()
  if (editor)
    return <ProviderLogo src={markOf(MARKS[editor.id] ?? editor.id) ?? letterOf(editor.name)} />
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <defs>
        <mask id={cut} maskUnits="userSpaceOnUse" x="0" y="0" width="16" height="16">
          <rect width="16" height="16" fill="#fff" />
          <path
            d="M6.2 5.4 3.9 8l2.3 2.6M9.8 5.4 12.1 8l-2.3 2.6"
            fill="none"
            stroke="#000"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </mask>
      </defs>
      <rect mask={`url(#${cut})`} x="1.5" y="1.5" width="13" height="13" rx="3.6" />
    </svg>
  )
}
