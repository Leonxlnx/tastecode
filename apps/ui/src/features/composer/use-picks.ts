/**
 * The picks in a chat box (pick-chip.tsx) beside its typing: those a draft or a message handed
 * back to it names are drawn once what they are is known, and what is copied or cut from the
 * box has the words its chips stand for.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { wordsOfBox } from '../drafts/kept'
import { selectionIn } from '../../message'
import { isInserting } from './insert'
import { drawPicks, putInWhole } from './pick-chip'
import { picksIn, usePicks } from './picks'
import { askResources } from './resources'
import { tokensIn } from './tokens'

/** `agent`, `account`, `cwd`: whose names the box's are, as for `$` (ResourceMenu.tsx). `drawn`:
    the box changed without anything typed. */
export function useBoxPicks({
  field,
  box: key,
  cwd,
  agent,
  account,
  drawn,
}: {
  field: RefObject<HTMLDivElement | null>
  /** Which box it is; another one may come up with words of its own. */
  box: string
  cwd: string | null
  agent: string
  account: string
  drawn: () => void
}) {
  const known = usePicks()
  const tell = useRef(drawn)
  useEffect(() => {
    tell.current = drawn
  })
  useLayoutEffect(() => {
    const box = field.current
    if (!box || isInserting(box)) return
    const before = box.querySelectorAll('.yl-inline').length
    drawPicks(box)
    if (box.querySelectorAll('.yl-inline').length !== before) tell.current()
  }, [field, key, known])

  // A draft from before a restart, or words pasted in, may name something nobody has listed since.
  useEffect(() => {
    const box = field.current
    if (!box) return
    const ask = () => {
      const words = wordsOfBox(box)
      if (tokensIn(words).length === picksIn(words).length) return
      askResources('skills', cwd ?? '', agent, account)
      if (cwd) askResources('servers', cwd, agent, account)
    }
    const onInput = (e: Event) => {
      if (putInWhole(e)) ask()
    }
    ask()
    box.addEventListener('input', onInput)
    return () => box.removeEventListener('input', onInput)
  }, [field, key, cwd, agent, account])

  useEffect(() => {
    const box = field.current
    if (!box) return
    const onCopy = (e: ClipboardEvent) => {
      const range = selectionIn(box)
      if (!range || range.collapsed || !e.clipboardData) return
      const held = document.createElement('div')
      held.append(range.cloneContents())
      if (!held.querySelector('.yl-inline[data-words]')) return
      e.preventDefault()
      e.clipboardData.setData('text/plain', wordsOfBox(held))
      if (e.type === 'cut') document.execCommand('delete')
    }
    box.addEventListener('copy', onCopy)
    box.addEventListener('cut', onCopy)
    return () => {
      box.removeEventListener('copy', onCopy)
      box.removeEventListener('cut', onCopy)
    }
  }, [field])
}
