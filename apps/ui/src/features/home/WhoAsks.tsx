/**
 * Says which model is asked, and changes it: the model's name where the chat box has it, with the
 * app's own model menu behind it. What is chosen here stays this page's own (who.ts).
 */
import { useRef, useState } from 'react'
import { useAgents } from '../../agents'
import { ModelPicker } from '../../ModelPicker'
import { ChevronIcon } from '../../pages/NavIcons'
import { ProviderLogo } from '../../ProviderLogo'
import { pickModel, useWhoIsAsked } from './who'

export function WhoAsks({
  onPicked,
}: {
  /** The caret goes back to what is written. */ onPicked: () => void
}) {
  const who = useWhoIsAsked()
  const { complete } = useAgents()
  const button = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  // Nothing to choose from yet while the agents are looked for.
  const name = who?.name || (complete ? 'Choose model' : '')
  return (
    <>
      <button
        ref={button}
        type="button"
        className="f-who"
        aria-label={`Model: ${name || 'none chosen'}`}
        title={who ? `${who.name}, ${who.provider.name}` : undefined}
        aria-haspopup="dialog"
        aria-expanded={!!menu}
        onClick={(e) => {
          const fromKeys = e.detail === 0
          setMenu((was) => (was ? null : { fromKeys }))
        }}
      >
        {who && <ProviderLogo src={who.provider.logo} />}
        <span>{name}</span>
        <ChevronIcon size={12} />
      </button>
      <ModelPicker
        open={!!menu}
        fromKeys={menu?.fromKeys ?? false}
        anchor={button}
        value={who?.id ?? ''}
        onSelect={pickModel}
        onClose={(returnFocus, picked) => {
          setMenu(null)
          if (picked) onPicked()
          else if (returnFocus) button.current?.focus({ preventScroll: true })
        }}
      />
    </>
  )
}
