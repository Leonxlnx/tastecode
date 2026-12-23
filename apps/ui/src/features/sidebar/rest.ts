/**
 * The pointer or the focus resting on a chat's row (ChatList.tsx) reads that chat ahead, so the
 * click finds it here (chat/store.ts, `readAhead`). Rows passed on the way elsewhere read
 * nothing. One timer for the whole list: one row is rested on at a time.
 */
import { readAhead } from '../../chat/store'

export const REST_MS = 70
let timer: ReturnType<typeof setTimeout> | undefined

export function restOn(chat: string) {
  clearTimeout(timer)
  timer = setTimeout(() => readAhead(chat), REST_MS)
}
export function restOff() {
  clearTimeout(timer)
}
