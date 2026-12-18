/**
 * Which of the two shells the first start's steps are drawn in, for the owner to compare:
 * `page`, on New chat as the old welcome sheet sat, or `window`, over the whole window on
 * New chat's own backdrop. Set when the interface is built (`VITE_ONBOARD_SHELL`); a value
 * kept on this computer (`yolren.onboard.shell`) wins, for pictures of both from one build.
 */
export type OnboardShell = 'page' | 'window'

const isShell = (value: unknown): value is OnboardShell => value === 'page' || value === 'window'

export function onboardShell(): OnboardShell {
  try {
    const kept = localStorage.getItem('yolren.onboard.shell')
    if (isShell(kept)) return kept
  } catch {
    // Not readable: the built one.
  }
  const built: unknown = import.meta.env.VITE_ONBOARD_SHELL
  return isShell(built) ? built : 'window'
}
