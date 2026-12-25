/**
 * Settings, one row at the sidebar's foot (after Sable's foot): it was reached only through the
 * profile menu, Ctrl+, and the palette, so it read as hidden. The designer's own nav row and gear,
 * with the nav rows' size, colour and hover; nothing above it moves. The key shows beside it
 * under the pointer. TasteCode's update, while there's news, is the row over it (UpdateRow.tsx).
 */
import { SettingsIcon } from '../../icons'
import { useKeys } from '../shortcuts/keys'
import { UpdateRow } from './UpdateRow'
import '../../styles/features/sidebar.css'

const MAC = navigator.userAgent.includes('Mac')

export function SettingsRow({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const keys = useKeys()
  return (
    <div className="yl-foot">
      <UpdateRow />
      <button
        className="nd-nav__item yl-foot__settings"
        data-on={open || undefined}
        aria-pressed={open}
        aria-keyshortcuts={keys.aria('settings', MAC ? 'Meta+,' : 'Control+,')}
        onClick={onToggle}
      >
        <span className="nd-nav__content">
          <SettingsIcon />
          <span className="nd-nav__label">Settings</span>
        </span>
        <span className="yl-foot__keys" aria-hidden>
          {keys('settings', MAC ? '⌘,' : 'Ctrl ,')}
        </span>
      </button>
    </div>
  )
}
