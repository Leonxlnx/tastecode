/**
 * What goes into the next commit, in Changes (panel/Changes.tsx): a box before each file, ticked
 * until you leave the file out, and one for all that is listed. What is left out is kept with the
 * folder's commit message (foot.ts). Styles: styles/features/commit.css.
 */
import { CheckIcon } from '../../pages/NavIcons'

export type Mark = 'all' | 'some' | 'none'

export function Pick({
  mark,
  label,
  onPick,
}: {
  mark: Mark
  label: string
  /** Ticked now, or not. */
  onPick: (on: boolean) => void
}) {
  return (
    <button
      type="button"
      className="f-pick"
      role="checkbox"
      aria-checked={mark === 'some' ? 'mixed' : mark === 'all'}
      aria-label={label}
      title={label}
      onClick={() => onPick(mark !== 'all')}
    >
      <span className="f-pick__box" data-mark={mark}>
        {mark === 'all' && <CheckIcon size={10} />}
        {mark === 'some' && <span className="f-pick__dash" />}
      </span>
    </button>
  )
}
