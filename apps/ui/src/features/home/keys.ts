/**
 * The arrow keys on New chat's chats. Up from the empty chat box comes here (bar.ts, enterHome);
 * here Up and Down walk, Down from the nearest one and Escape go back to the box, and a letter goes
 * to the box to be typed there. Enter and Space press the button, as everywhere.
 */
import type { KeyboardEvent } from 'react'
import { typesCharacter } from '../../engine/lib/shortcut-keys'
import { backToBox } from './bar'

/** `up`: which way the list runs in the document as it goes up the page, away from the box. */
export function onListKey(e: KeyboardEvent<HTMLElement>, up: 1 | -1) {
  const button = (e.target as HTMLElement).closest<HTMLElement>('[data-home-item]')
  if (!button || e.nativeEvent.isComposing) return
  if (e.altKey || e.ctrlKey || e.metaKey) {
    if (typesCharacter(e, /Mac/.test(navigator.userAgent))) backToBox(button)
    return
  }
  // What has gone out at the page's top is not there to go to (Bands.tsx).
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-home-item]')].filter(
    (one) => !one.hasAttribute('data-cut'),
  )
  if (up === -1) items.reverse()
  const go = (at: number) => {
    e.preventDefault()
    if (at < 0) return backToBox(button)
    items[Math.min(at, items.length - 1)]?.focus({ preventScroll: true })
  }
  const at = items.indexOf(button)
  if (e.key === 'ArrowUp') go(at + 1)
  else if (e.key === 'ArrowDown') go(at - 1)
  else if (e.key === 'Home') go(items.length - 1)
  else if (e.key === 'End') go(0)
  else if (e.key === 'Escape') {
    e.stopPropagation()
    go(-1)
  } else if (e.key.length === 1 && e.key !== ' ') backToBox(button)
}
