import { useGroundCues } from './cues'

/**
 * The wallpaper's link to the chat list, on its own: a change of the list re-renders only this
 * (it draws nothing), never the wallpaper around it.
 */
export function GroundCues({ on }: { on: boolean }) {
  useGroundCues(on)
  return null
}
