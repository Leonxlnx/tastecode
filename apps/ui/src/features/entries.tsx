/**
 * Where Settings › Usage and the feedback sheet are reached from, besides Settings' own list:
 * a row in the profile menu's usage card, the profile menu's Help › Send feedback, and
 * search's actions. Kept here so each of his files gains one line that calls in. Each way in
 * shows only when there's something behind it: usage with TasteCode's server, feedback when
 * this build can send it.
 */
import type { ReactNode } from 'react'
import { HELP_LINKS } from '../help'
import { ChatIcon } from '../icons'
import type { PaletteItem } from '../Palette'
import { askSettings } from '../settingsAsk'
import { UsageNavIcon, usageAvailable } from '../settings/Usage'
import { canSendFeedback, openFeedback } from './feedback/feedback'

/** The profile menu's own way of making a row (`ProfileMenu.tsx`'s `row`). */
type Row = (key: string, content: ReactNode) => ReactNode

const USAGE_ROW = 'usage-history'
/** Help's Send feedback row (the menu keys Help's rows `help-<n>`, in help.ts' order). Taken
    over here when this build can send feedback; otherwise it keeps its link. */
const FEEDBACK_ROW = `help-${HELP_LINKS.findIndex((link) => link.label === 'Send feedback')}`

/** The rows added to the profile menu's usage card: the usage page. */
export function profileRows(row: Row): ReactNode {
  if (!usageAvailable) return null
  return row(
    USAGE_ROW,
    <>
      <span className="yl-dd__icon">
        <UsageNavIcon />
      </span>
      <span className="yl-dd__label">Usage history</span>
    </>,
  )
}

/**
 * Does what a profile menu row added or taken over here does: the usage page, or the
 * feedback sheet for Help's Send feedback (its second row). Says whether it was one of
 * these, so the menu's own action for the row doesn't run too.
 */
export function profilePick(row: string | null): boolean {
  if (row === USAGE_ROW && usageAvailable) {
    askSettings('usage')
    return true
  }
  return row === FEEDBACK_ROW && openFeedback('account_menu')
}

/** Search's actions: the usage page, and Send feedback… when this build can send it. */
export function paletteActions(): Omit<PaletteItem, 'group'>[] {
  return [
    ...(usageAvailable
      ? [{ id: 'usage', label: 'Usage', icon: <UsageNavIcon />, run: () => askSettings('usage') }]
      : []),
    ...(canSendFeedback()
      ? [
          {
            id: 'feedback',
            label: 'Send feedback…',
            icon: <ChatIcon />,
            run: () => void openFeedback('command_palette'),
          },
        ]
      : []),
  ]
}
