/**
 * Where a pressed note leads when it is not about a chat: Settings, at the page it is about. A
 * note's tag is the chat's id, or `at:` and one of these; it is all the system keeps of it, also
 * over a restart of the app.
 */
import type { SettingsSection } from '../../Settings'
import { askSettings } from '../../settingsAsk'

const PLACES = [
  'accounts',
  'agents',
  'phone',
  'general',
] as const satisfies readonly SettingsSection[]
type Place = (typeof PLACES)[number]

/** The page of everything that waits for you. */
export const WAITING_TAG = 'at:waiting'

/** A side chat's note says that it is one: it opens beside the chat, not in its place. */
const SIDE = 'side:'
export const sideTag = (chat: string) => `${SIDE}${chat}`
export const sideOf = (tag: string): string | undefined =>
  tag.startsWith(SIDE) ? tag.slice(SIDE.length) : undefined

/** `what` keeps two notes of one place apart. */
export const placeTag = (place: Place, what = '') => `at:${place}${what && `:${what}`}`

/** Opens it; false where the tag is a chat's. */
export function openPlace(tag: string): boolean {
  if (!tag.startsWith('at:')) return false
  const place = PLACES.find((one) => one === tag.split(':')[1])
  if (place) askSettings(place)
  return true
}
