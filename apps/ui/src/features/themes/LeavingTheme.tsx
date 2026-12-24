import { bringThemeBack, useLeavingTheme } from './index'
import '../../styles/features/themes.css'

/** A theme was deleted, wherever that was done: for a moment it can come back. */
export function LeavingTheme() {
  const theme = useLeavingTheme()
  if (!theme) return null
  return (
    <div key={theme.id} className="yl-leaving" role="status">
      <span>{`“${theme.name}” deleted`}</span>
      <button type="button" onClick={() => void bringThemeBack()}>
        Undo
      </button>
    </div>
  )
}
