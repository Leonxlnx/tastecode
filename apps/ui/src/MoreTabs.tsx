import { useRef, useState, type ReactNode } from 'react'
import { ChoiceMenu } from './ChoiceMenu'
import { ChevronIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { Tip } from './Tip'

export function MoreTabs({
  tabs,
  onPick,
}: {
  tabs: { id: string; label: string; icon: ReactNode }[]
  onPick: (id: string) => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const [count, setCount] = useState(tabs.length)
  const [last, setLast] = useState(tabs.length)
  if (tabs.length && tabs.length !== count) setCount(tabs.length)
  if (tabs.length !== last) setLast(tabs.length)
  const some = tabs.length > 0
  const dir = tabs.length >= last ? 1 : -1
  const label = `${count} more ${count === 1 ? 'tab' : 'tabs'}`
  return (
    <>
      <button
        ref={button}
        className="nd-top__icon yl-ptabs__more"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={(some && !!menu) || undefined}
        data-some={some || undefined}
        inert={!some}
        onClick={(e) => setMenu(menu ? null : { fromKeys: e.detail === 0 })}
      >
        <SwapText text={String(count)} dir={dir} />
        <ChevronIcon size={12} />
        {!menu && <Tip label={label} />}
      </button>
      <ChoiceMenu
        open={some && !!menu}
        fromKeys={menu?.fromKeys ?? false}
        anchor={button}
        label={label}
        width={232}
        iconMid={14}
        choices={tabs.map((tab) => ({ id: tab.id, label: tab.label, icon: tab.icon }))}
        value=""
        onPick={onPick}
        onClose={(returnFocus) => {
          setMenu(null)
          if (returnFocus) button.current?.focus({ preventScroll: true })
        }}
      />
    </>
  )
}
