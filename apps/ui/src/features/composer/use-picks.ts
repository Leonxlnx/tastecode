/**
 * The picks in a chat box (pick-chip.tsx) beside its typing: those a draft or a message handed
 * back to it names are drawn once what they are is known, and what is copied or cut from the
 * box has the words its chips stand for.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { wordsOfBox } from '../drafts/kept'
import { selectionIn } from '../../message'
import { isInserting } from './insert'
import { afterHistory, drawPicks, dropPicks, putInWhole } from './pick-chip'
import { isRead, picksIn, usePicks } from './picks'
import { askResources } from './resources'
import { tokensIn } from './tokens'

const chipsOf = (box: HTMLElement) =>
  [...box.querySelectorAll<HTMLElement>('.yl-inline')].map((chip) => chip.dataset['id']).join()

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
  /** Whether something was typed in the box, which Undo takes back. */
  const typed = useRef(false)
  useLayoutEffect(() => {
    const box = field.current
    typed.current = false
    if (!box) return
    const onInput = () => void (typed.current = true)
    box.addEventListener('input', onInput)
    return () => box.removeEventListener('input', onInput)
  }, [field, key])
  useLayoutEffect(() => {
    const box = field.current
    if (!box || isInserting(box)) return
    const whose = { cwd, agent, account }
    const draw = () => {
      const before = chipsOf(box)
      dropPicks(box, whose)
      drawPicks(box, false, whose)
      if (chipsOf(box) !== before) tell.current()
    }
    if (!typed.current || document.activeElement === box) {
      draw()
      return
    }
    // The browser changes only a box being written in as a step Undo knows; behind its back, Undo
    // would put words in wrong places. So that waits for the box, and for the click into it.
    let wait: ReturnType<typeof setTimeout> | undefined
    const onFocus = () => void (wait = setTimeout(draw))
    box.addEventListener('focus', onFocus, { once: true })
    return () => {
      box.removeEventListener('focus', onFocus)
      clearTimeout(wait)
    }
  }, [field, key, known, cwd, agent, account])

  // Undo and Redo (afterHistory) say what they did to the chips only by those there before.
  useEffect(() => {
    const box = field.current
    if (!box) return
    let before: Element[] = []
    const isStep = (type: string) => type === 'historyUndo' || type === 'historyRedo'
    const onBefore = ({ inputType }: InputEvent) => {
      if (isStep(inputType)) before = [...box.querySelectorAll('.yl-inline')]
    }
    const onInput = (e: Event) => {
      const { inputType } = e as InputEvent
      if (isStep(inputType)) afterHistory(box, inputType, before)
      before = []
    }
    box.addEventListener('beforeinput', onBefore)
    box.addEventListener('input', onInput)
    return () => {
      box.removeEventListener('beforeinput', onBefore)
      box.removeEventListener('input', onInput)
    }
  }, [field])

  // A draft from before a restart, or words pasted in, may name something nobody has listed
  // since. So may a chip drawn by what its name is elsewhere.
  useEffect(() => {
    const box = field.current
    if (!box) return
    const whose = { cwd, agent, account }
    const ask = () => {
      const words = wordsOfBox(box)
      const names = tokensIn(words)
      if (
        names.length === picksIn(words, whose).length &&
        names.every(({ token }) => isRead(token, whose))
      )
        return
      askResources('skills', cwd ?? '', agent, account)
      if (cwd) askResources('servers', cwd, agent, account)
    }
    const onInput = (e: Event) => {
      if (putInWhole(e) || guessed()) ask()
    }
    const guessed = () =>
      [...box.querySelectorAll<HTMLElement>('.yl-inline[data-kind="pick"]')].some(
        (chip) => !isRead(chip.dataset['words'] ?? '', whose),
      )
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
