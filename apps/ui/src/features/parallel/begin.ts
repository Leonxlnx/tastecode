import { insertInField } from '../composer/insert'

const COMMAND = '/parallel 3 '

/**
 * Puts `/parallel 3` in the chat box on screen, before what is typed there: that becomes the
 * prompt. Nothing is sent. False without a chat box to write in.
 */
export function beginRuns(): boolean {
  const field = [...document.querySelectorAll<HTMLElement>('.yl-chat__field')].find(
    (one) => !one.closest('[inert], [hidden]'),
  )
  if (!field) return false
  if (/^\s*\/parallel\b/i.test(field.textContent ?? '')) field.focus()
  else insertInField(field, COMMAND, 'prepend')
  return true
}
