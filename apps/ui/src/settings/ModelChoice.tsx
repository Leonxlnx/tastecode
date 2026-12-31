/** The model among a form's choices (settings/Form.tsx): its agent's logo and its name, and the model
    picker of the chat box when it is pressed. */
import { useRef, useState } from 'react'
import { ModelPicker } from '../ModelPicker'
import { modelById } from '../models'
import { ProviderLogo } from '../ProviderLogo'
import { whenCut } from './cut'
import { Arrows } from './parts'

export function ModelChoice({
  value,
  name,
  onSelect,
}: {
  /** The picker's key of the model that is chosen. */
  value: string
  /** What it is called, with its agent. */
  name: string
  onSelect: (id: string) => void
}) {
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  // One the picker doesn't list goes by its own words, without a logo that would be another agent's.
  const entry = modelById(value)
  const listed = value !== '' && entry.id === value && entry.name !== ''
  return (
    <>
      <button
        ref={button}
        type="button"
        className="yl-set__btn yl-set__pick"
        aria-label={`Model: ${name}`}
        aria-haspopup="listbox"
        aria-expanded={!!menu}
        data-missing={value === '' || undefined}
        {...whenCut(name)}
        onClick={(event) => setMenu(menu ? null : { fromKeys: event.detail === 0 })}
      >
        {listed && <ProviderLogo src={entry.provider.logo} />}
        <span>{listed ? entry.name : name}</span>
        <Arrows />
      </button>
      <ModelPicker
        open={!!menu}
        fromKeys={menu?.fromKeys ?? false}
        anchor={button}
        value={value}
        onSelect={(id) => {
          onSelect(id)
          setMenu(null)
        }}
        onClose={(returnFocus) => {
          setMenu(null)
          if (returnFocus) button.current?.focus({ preventScroll: true })
        }}
      />
    </>
  )
}
