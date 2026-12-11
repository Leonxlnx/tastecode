import type { SettingsSection } from './Settings'

const asks = new EventTarget()

export function askSettings(section: SettingsSection) {
  asks.dispatchEvent(new CustomEvent<SettingsSection>('open', { detail: section }))
}

export function onSettingsAsk(answer: (section: SettingsSection) => void) {
  const hear = (event: Event) => answer((event as CustomEvent<SettingsSection>).detail)
  asks.addEventListener('open', hear)
  return () => asks.removeEventListener('open', hear)
}
