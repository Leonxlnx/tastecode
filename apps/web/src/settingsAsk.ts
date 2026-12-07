/**
 * Opens Settings at a section from anywhere (the model picker's Connect a provider), without
 * passing a callback down through the chat box: the shell (NewDesign.tsx) answers.
 */
import type { SettingsSection } from './Settings'

const asks = new EventTarget()

export function askSettings(section: SettingsSection) {
  asks.dispatchEvent(new CustomEvent<SettingsSection>('open', { detail: section }))
}

/** Hears the asks; returns the way to stop. */
export function onSettingsAsk(answer: (section: SettingsSection) => void) {
  const hear = (event: Event) => answer((event as CustomEvent<SettingsSection>).detail)
  asks.addEventListener('open', hear)
  return () => asks.removeEventListener('open', hear)
}
