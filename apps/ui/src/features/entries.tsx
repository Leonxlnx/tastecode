/**
 * Where Settings › Usage is reached from, besides Settings' own list: a row in the profile
 * menu's usage card, and search's actions. Kept here so each of his files gains one line that
 * calls in. Each way in shows only when there's something behind it: usage with TasteCode's
 * server.
 */
import type { ReactNode } from 'react'
import type { PaletteItem } from '../Palette'
import { askSettings } from '../settingsAsk'
import { UsageNavIcon, usageAvailable } from '../settings/Usage'

/** The profile menu's own way of making a row (`ProfileMenu.tsx`'s `row`). */
type Row = (key: string, content: ReactNode) => ReactNode

const USAGE_ROW = 'usage-history'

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
 * Does what a profile menu row added here does: the usage page. Says whether it was one of
 * these, so the menu's own action for the row doesn't run too.
 */
export function profilePick(row: string | null): boolean {
  if (row === USAGE_ROW && usageAvailable) {
    askSettings('usage')
    return true
  }
  return false
}

/** Search's actions: the usage page. */
export function paletteActions(): Omit<PaletteItem, 'group'>[] {
  return usageAvailable
    ? [{ id: 'usage', label: 'Usage', icon: <UsageNavIcon />, run: () => askSettings('usage') }]
    : []
}
