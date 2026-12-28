/** Settings › Appearance: the colour of the model picker and what belongs to it (tint.ts). */
import type { KeyboardEvent } from 'react'
import { SettingRow } from '../../settings/parts'
import { DropIcon } from '../../settings/RowIcons'
import { setTint, TINTS, useTint, wornBy } from './tint'
import '../../styles/features/models.css'

export function TintChoice() {
  const tint = useTint()
  const at = TINTS.findIndex((one) => one.id === tint)
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const next = (at + step + TINTS.length) % TINTS.length
    setTint(TINTS[next]!.id)
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
  }
  return (
    <SettingRow
      icon={<DropIcon />}
      label="Color"
      info="Send, the model picker and the effort slider"
    >
      <div className="f-tints" role="radiogroup" aria-label="Color" onKeyDown={onKeyDown}>
        {TINTS.map((one) => (
          <button
            key={one.id}
            type="button"
            role="radio"
            className="f-tints__one"
            data-tint={one.id === 'each' ? undefined : wornBy(undefined, one.id)}
            data-each={one.id === 'each' || undefined}
            aria-checked={one.id === tint}
            aria-label={one.label}
            title={one.label}
            tabIndex={one.id === tint ? 0 : -1}
            onClick={() => setTint(one.id)}
          />
        ))}
      </div>
    </SettingRow>
  )
}
