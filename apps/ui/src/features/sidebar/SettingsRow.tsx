/**
 * Settings, one row at the sidebar's foot (after Sable's foot): it was reached only through the
 * profile menu, Ctrl+, and the palette, so it read as hidden. The designer's own nav row and gear;
 * nothing above it moves. The key shows beside it under the pointer.
 */
import { SettingsIcon } from '../../icons'
import '../../styles/features/sidebar.css'

const MAC = navigator.userAgent.includes('Mac')

export function SettingsRow({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <div className="yl-foot">
      <button
        className="nd-nav__item yl-foot__settings"
        data-on={open || undefined}
        aria-pressed={open}
        aria-keyshortcuts={MAC ? 'Meta+,' : 'Control+,'}
        onClick={onToggle}
      >
        <span className="nd-nav__content">
          <SettingsIcon />
          <span className="nd-nav__label">Settings</span>
        </span>
        <span className="yl-foot__keys" aria-hidden>
          {MAC ? '⌘,' : 'Ctrl ,'}
        </span>
      </button>
    </div>
  )
}
