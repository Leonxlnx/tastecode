import type { SettingsSection } from './Settings'

const asks = new EventTarget()
/** The page was asked for to add something to its list. */
let adding = false

/** `add`: to add to that page's list, whose form opens with it (`takeAdd`). */
export function askSettings(section: SettingsSection, add = false) {
  adding = add
  asks.dispatchEvent(new CustomEvent<SettingsSection>('open', { detail: section }))
}

/** Whether the page was asked for to add to its list; once. */
export function takeAdd() {
  const asked = adding
  adding = false
  return asked
}

export function onSettingsAsk(answer: (section: SettingsSection) => void) {
  const hear = (event: Event) => answer((event as CustomEvent<SettingsSection>).detail)
  asks.addEventListener('open', hear)
  return () => asks.removeEventListener('open', hear)
}
